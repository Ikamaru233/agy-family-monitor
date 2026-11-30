<div align="center">

![Agy Family Monitor](docs/assets/hero.svg)

# Agy Family Monitor

**六个人家庭组，一个面板看清楚**

Windows 本地采集 · 家庭组共享仪表盘 · 额度校准 · 异常邮件

**简体中文** · [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-6e8a60?style=flat-square)](LICENSE)
[![Windows x64](https://img.shields.io/badge/Windows-x64-52734d?style=flat-square)](docs/INSTALLATION.md)
[![Version](https://img.shields.io/badge/version-0.5.0-8a9c70?style=flat-square)](CHANGELOG.md)
[![Checks](https://github.com/Ikamaru233/agy-family-monitor/actions/workflows/checks.yml/badge.svg?branch=feature%2Fconfigurable-family-budgets&event=push)](https://github.com/Ikamaru233/agy-family-monitor/actions/workflows/checks.yml)

[家庭额度配置与 VPS 部署](docs/FAMILY-BUDGET.md) · [Windows 构建产物](https://github.com/Ikamaru233/agy-family-monitor/actions/workflows/checks.yml?query=branch%3Afeature%2Fconfigurable-family-budgets) · [监控说明](docs/MONITORING.md) · [上游项目](https://github.com/yatools/agy-family-monitor)

</div>

---

Antigravity 的记录留在各自电脑上，家庭组却需要一份共同的用量视图。
Agy Family Monitor 汇总 1–6 名成员的 Token 与 API 等效费用，结合设备的官方额度快照核对变化。车主可逐周期设定成员份额，在模型调用前提醒或拦截。对话、提示词、Google 凭据和原始会话标识留在本机。

![家庭总览：全部为合成演示数据](docs/assets/dashboard.png)

<p align="center"><sub>家庭总览 · 合成演示数据</sub></p>

## 能做什么

|     | 功能                 | 具体行为                                                            |
| --- | -------------------- | ------------------------------------------------------------------- |
| 🧮  | 四类 Token，分别统计 | Input、Output、Cache Read、Cache Write；reasoning 不重复累加        |
| 👥  | 成员可配置           | 管理员可选择 1–6 名参与者，按人数、权重或指定百分比分配预算          |
| 📊  | 一套额度，四档校准   | Gemini / Claude·第三方，各自 5 小时与周限；相同官方读数只计一次     |
| 🔔  | 持续异常才提醒       | 在线但全组无新用量、官方额度下降与日志缺口，支持补传宽限和邮件重试  |
| 🏷️  | 可追溯的价格         | Argon、Opus 5.5、Sonnet 5.5、Flash 3.8 等；保留来源、版本与生效时间 |
| 🔒  | 最少数据上传         | 设备专属 HMAC、Windows DPAPI、本地持久队列、Access 与服务端权限校验 |

**管理员专属设置，普通成员轻量自助。** 管理员可新增/修改/软停用成员，并为每台设备生成绑定码；普通成员可查看全组数据、只读查看预警规则、直接下载客户端、独立标记预警已读并开关个人通知。
默认每 **5 分钟**采集一次，网站可设 **1–60 分钟**、暂停/恢复，或对全员/单台设备手动采集一次。
暂停保留轻量心跳与离线补传，不触发无新用量异常邮件。详见[成员与采集控制](docs/MEMBERS.md)。

还包括日期/成员/模型/来源筛选、周期预警、Windows 通知、设备撤销、离线补传、
Step 修正和备份恢复。未知价格保留为“待计价”，不会当成免费。

<details>
<summary><strong>查看共享额度监控</strong></summary>

![共享额度监控：合成演示数据](docs/assets/monitoring.png)

全组异常监控使用设置中的预期人数，并要求活动成员均已绑定。预算面板使用各周期配置的参与成员。默认每分钟心跳，官方额度随采集读取（自动查询至少间隔五分钟）；
积累至少六个有效样本后，再判断非零用量的金额缺口。

</details>

<details>
<summary><strong>网站采集控制与只读成员</strong></summary>

以下截图仅含合成演示数据。

![Collection controls](docs/assets/collection-control.png)

![Read-only member view](docs/assets/member-view.png)

</details>

## 快速开始

### 加入已有家庭组

需要 Windows 10/11 x64，以及管理员在网站生成的一次性绑定码。
从本分支的 [Windows 构建产物](https://github.com/Ikamaru233/agy-family-monitor/actions/workflows/checks.yml?query=branch%3Afeature%2Fconfigurable-family-budgets) 下载程序。双击后输入车主的 HTTPS 地址和绑定码，即可启动采集。

交互输入绑定码；15 分钟有效、只能使用一次。凭据由当前 Windows 用户的 DPAPI 保护。
客户端运行无需安装 Node.js、Python、Docker 或 CC Switch。

连接自己的服务器时，第一条改为：

```powershell
.\AgyFamilyMonitor.exe --enroll --server https://agent-monitor.example.com
```

本分支首次绑定会询问车主的 HTTPS 地址。设备绑定后运行 `--install` 和 `--enable-budget`，重启 Antigravity 会话。
可配置成员人数、权重和百分比，查看 5 小时与周额度、设备心跳及钩子状态。操作步骤见[家庭额度指南](docs/FAMILY-BUDGET.md)。

### 启用真实额度校准

在监控设置中把预期人数调到实际家庭人数。至少一台已绑定的电脑安装并登录官方 Antigravity CLI，然后检查额度采样。

```powershell
.\AgyFamilyMonitor.exe --check-quota
```

程序通过官方 CLI 的 `/usage` 查询，只保留四档余额比例和时间，不读取 Google 凭据。
没有额度读数时，Token 统计仍可使用，额度校准会等待数据。
初始整池估值为 Gemini **5H $200 / 周 $800**、Claude·第三方 **5H $50 / 周 $100**；
它们不是每人额度，5H 与周限也不能相加。详见[监控与校准](docs/MONITORING.md)。

## 从源码运行

开发环境：Windows x64、Rust 1.98+ 及 C/C++ 编译工具链、Node.js 24、npm 11。

```powershell
git clone --branch feature/configurable-family-budgets https://github.com/Ikamaru233/agy-family-monitor.git
cd agy-family-monitor
npm ci
Copy-Item apps/worker/wrangler.example.jsonc apps/worker/wrangler.jsonc
./scripts/check.ps1
./scripts/build-agent.ps1
npm run dev:web
```

打开 `http://localhost:5173/?demo=1` 查看六人合成数据，无需云端账号。
真实 API 本地开发另开终端运行 `npm run dev`；部署前配置自己的 D1、域名及 Access。
[部署指南](docs/DEPLOYMENT.md)包含数据库、登录、邮件和备份步骤。
`wrangler.jsonc`、`.local`、备份和真实用户数据不提交到 Git。

<details>
<summary>Windows Rust 下载或中文路径问题</summary>

```powershell
node scripts/fetch-rust.mjs fetch --locked
./scripts/check.ps1 -RegistryFallback
./scripts/build-agent.ps1 -RegistryFallback
```

兼容下载辅助保留 Cargo 校验，不改全局配置；Rust 输出使用临时目录，避开 GNU 链接器的中文路径限制。

</details>

## 它如何工作

![Architecture / 架构](docs/assets/architecture.svg)

| 目录                            | 内容                                                  |
| ------------------------------- | ----------------------------------------------------- |
| `crates/agy-usage-core`         | 独立发现、解析、模型恢复、归一化与脱敏，无 Tauri 依赖 |
| `agent`                         | Windows 采集、队列、上传、额度查询、通知与登录任务    |
| `apps/worker`                   | Hono API、身份校验、D1、计价、校准与邮件队列          |
| `apps/web`                      | Vue 3、TypeScript、ECharts，六个页面                  |
| `fixtures` / `docs` / `scripts` | 合成数据、工程文档、构建与运维工具                    |

## 质量与当前进度

2026-11-07 本机检查：**103 项测试通过**（56 Rust + 41 Worker + 6 Web），Rust 格式与 Clippy、TypeScript 检查、
生产打包和 Windows Release 构建通过。真实 Windows / CC Switch 对账达到 **73 个会话、1,776 个事件全匹配**。
Cloudflare 邮件已完成实际收件验证，本机客户端已完成线上生产绑定与真实脱敏用量上传验证。

两台独立 Windows、六人真实权限与六台设备连续 72 小时运行仍待验收。
官方额度的真实采样和长期校准需在成员安装绑定后完成。
详见[验收记录](docs/ACCEPTANCE.md)，上方 CI 徽章反映 GitHub 的实际运行状态。

## 使用边界

API 等效费用是估算，不是官方账单。在线仅代表客户端连接，不代表模型正在使用。
缺口邮件用于核查采集和估算，不能作为违规证据。
每份会话只由一台设备采集；跨电脑复制的日志无法自动跨设备去重。
该项目提供用量观察，不提供 AI 代理、凭据共享或额度转售功能。

## 文档与贡献

[安装与升级](docs/INSTALLATION.md) · [部署运维](docs/DEPLOYMENT.md) · [监控与价格](docs/MONITORING.md) ·
[API](docs/API.md) · [架构](docs/ARCHITECTURE.md) · [隐私](docs/PRIVACY.md) · [原始规格](SPEC.md)

欢迎通过 [Issues](https://github.com/Ikamaru233/agy-family-monitor) 提交问题，或按 [贡献指南](CONTRIBUTING.md) 发起 PR。
问题报告请使用合成数据；安全问题见 [SECURITY.md](SECURITY.md)。

## 许可与致谢

[MIT License](LICENSE)。部分只读解析行为参考并适配 [CC Switch](https://github.com/farion1231/cc-switch)，
固定上游提交 `51fce968bca807aeee93be9420c651afb582c2c8`，保留 **Copyright © 2025 Jason Young**
及完整 MIT 许可，详见[第三方说明](THIRD_PARTY_NOTICES.md)。

README 的语言切换与快捷导航布局参考 CC Switch，简洁的文档入口参考 [shadcn/ui](https://github.com/shadcn-ui/ui)；
封面、截图与文案为本项目独立制作。
