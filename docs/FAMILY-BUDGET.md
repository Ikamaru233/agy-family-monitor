# 家庭额度与云服务器部署

本分支把车主设定的份额落实到已接入的 Antigravity 客户端。成员继续登录各自的 Google 账号。Windows 采集器向你的服务器提交脱敏用量和心跳，官方 PreInvocation 钩子在每次模型调用前申请预算。模型请求、对话、工作区路径和 Google 登录凭据留在原来的链路上。

## 在 VPS 上启动

以下示例使用 Linux、Docker 和已有的 HTTPS 域名。将 `quota.example.com` 换成车主自己的域名。SQLite 数据存储在 `agy-family-data` 命名卷，容器升级后继续挂载该卷。部署到已有数据库前先备份数据库。

```sh
git clone --branch feature/configurable-family-budgets https://github.com/Ikamaru233/agy-family-monitor.git
cd agy-family-monitor
docker build -t agy-family-budget:0.5.0 .
docker volume create agy-family-data
docker run --rm -v agy-family-data:/app/data agy-family-budget:0.5.0 --login owner@example.com
docker run -d --name agy-family-budget --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v agy-family-data:/app/data \
  -e PUBLIC_ORIGIN=https://quota.example.com agy-family-budget:0.5.0
```

第一次 `--login` 创建车主账号并输出一次随机网页密码，请保存到密码管理器。打开自己的 HTTPS 网站，以这个邮箱和密码登录。已有账号再次执行相同命令会轮换密码。创建成员后，在服务器执行 `docker exec agy-family-budget node apps/worker/dist/vps.mjs --login member@example.com` 为该成员生成个人网页密码。首次初始化结束后，命令只接受已在面板创建的有效成员。

例如使用 Caddy，将以下站点加入你已有的反向代理配置，再按原部署流程加载。公网只需开放现有 HTTPS 入口。

```caddy
quota.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

直接运行源码也支持 Node.js 24。从仓库根目录执行 `npm ci`、`npm run build -w @agy/web` 和 `npm run build:vps`。运行 `npm run start:vps -- --login owner@example.com` 初始化，再用 `npm run start:vps` 启动。默认监听 `127.0.0.1:8787`，数据库默认 `data/family.db`，可通过 `DB_PATH` 指定。使用反向代理时设置 `PUBLIC_ORIGIN` 为对外 HTTPS 站点。VPS 版提供站内预警，原项目的邮件发送依赖 Cloudflare 邮件绑定。

## 给成员装客户端

1. 在“设置 → 家庭成员”添加参与者。在“设备绑定”给每台设备分别生成一次性绑定码。车主自己的电脑也按相同方式绑定。
2. 获取**本 fork 的 Windows x64 客户端**。仓库的 Checks 工作流会生成 `family-budget-windows-x64` 构建产物。可用 `./scripts/build-agent.ps1` 自行编译。要把 EXE 随 VPS 镜像提供给成员，将本分支编译的 EXE 放进 `apps/web/public/downloads/AgyFamilyMonitor.exe` 后再构建镜像。
3. 成员安装 PowerShell 7，登录支持调用钩子的 Antigravity 版本，把 EXE 放在固定目录，然后在 PowerShell 中执行下列命令。绑定码按程序提示输入。`--install` 会安装并启动采集器。

```powershell
.\AgyFamilyMonitor.exe --enroll --server https://quota.example.com
.\AgyFamilyMonitor.exe --install
.\AgyFamilyMonitor.exe --enable-budget
.\AgyFamilyMonitor.exe --check-quota
```

4. 重新打开 Antigravity 会话，在 CLI 的 `/hooks` 或应用的 Hooks 设置中确认 `agy-family-budget` 已启用。首次部署先使用“仅提醒”，在面板核对设备心跳、最近调用前检查、官方重置时间与已计价用量，再切换到拦截。
5. `--disable-budget` 显式停用本钩子。采集器运行时会在下一次心跳报告全局文件中的配置。整台设备关机、退出采集器或断网会显示“心跳超时 · 原因未知”。更高层级的配置、其他客户端以及绕过钩子的调用只能结合最近实际检查和用量记录人工核实。成员退出家庭组由车主在 Google 侧管理。

## 额度怎么分

![两人按 1 比 2 分配并预留 10% 的实际管理界面，使用虚构成员](assets/family-budgets.png)

进入“额度分配”，分别选择 Gemini 或第三方模型的 **5 小时**或**每周**周期。勾选 1–6 名参与者，可以包含或排除车主。可选人数均分、按权重、指定百分比。整池的未分配份额留作公共预留，车主可以通过编辑规则重新分给成员。在启用拦截的周期，份额为零的成员也会被拦截。

例如三位成员权重设为 3、2、1，公共预留设为 10%，预览会得到 45%、30%、15%。一次调用需要同时满足该模型组已生效的两条周期规则。默认在下一次**对应周期**的官方重置时间生效，也可以立即保存。本周期已有用量和预留随记录保留。规则记录显示操作者、生效时间和当时的分配详情。

整池估值、单次预留使用“美元等效”作计量单位。开始调用时，服务器在一笔 SQLite 写入中检查该成员所有设备的用量和预留。相同调用的重试可复用准入结果。官方 PostInvocation 只表示调用结束，在采集器上传可匹配的已计价记录后，服务器才释放相应预留。匹配不足的预留会保守地占用所落入的周期，等待结算或该周期结束。单次实际消耗可能高于预留，超额部分会影响后续准入。已启用的调用前钩子遇到服务不可达时暂停本次调用并显示原因。

“Google 最近上报剩余”来自官方 CLI 的 `/usage`，显示采样设备、时间和重置点。成员消耗根据已计价用量估算。Google One 说明可共享符合条件的 AI credits，各产品的共享规则可能不同。请用自己的套餐和账号核对相同时间的读数。此面板使用最新设备快照作为该周期的参考，差额留在家庭层面。云服务器可执行成员约定的预算，Google 执行其套餐额度和 credits 扣费。[Google One AI credits](https://support.google.com/googleone/answer/16287445) · [Antigravity Hooks](https://antigravity.google/docs/hooks)

## 本地检查

运行 `npm run build:demo` 可生成 `artifacts/family-budget-demo.html`，双击即可离线体验同一套分配界面。

```sh
npm test
npm run typecheck
npm run build -w @agy/web
npm run test:vps
```

`test:vps` 启动临时 SQLite 服务并验证登录、来源校验、设备绑定、额度预留和重启。Windows 客户端检查使用 `cargo fmt --check`、`cargo test --workspace --locked` 和 `cargo clippy --workspace --all-targets --all-features --locked -- -D warnings`。在已启动的网站打开 `/?demo=1#budgets` 可使用虚构家庭体验分配表单。
