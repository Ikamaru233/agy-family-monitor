<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { request, ApiError } from '../api/client';
import {
  allocate,
  buckets,
  demoBudgets,
  hookLabel,
  type Bucket,
  type BudgetRule,
  type BudgetView,
} from '../api/budgets';
import type { Member } from '../api/types';
const props = defineProps<{ demo: boolean; admin: boolean; members: Member[] }>();
const view = ref<BudgetView>(),
  bucket = ref<Bucket>('gemini-5h'),
  rule = ref<BudgetRule>();
const base = ref(0),
  when = ref<'now' | 'reset'>('reset'),
  busy = ref(false),
  notice = ref(''),
  error = ref('');
const heartbeat = ref(60),
  offline = ref(180);
const money = (v: number | null | undefined) =>
  v == null ? '—' : '$' + (v / 1e6).toLocaleString('zh-CN', { maximumFractionDigits: 4 });
const time = (ms: number | null | undefined) =>
  ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '等待上报';
const rows = computed(() => view.value?.rows.filter((r) => r.bucket === bucket.value) ?? []);
const history = computed(
  () =>
    view.value?.revisions
      .filter((r) => r.bucket === bucket.value)
      .sort((a, b) => b.revision - a.revision) ?? [],
);
const active = computed(() =>
  history.value.find((v) => v.starts_ms <= (view.value?.now ?? Date.now())),
);
const pending = computed(() =>
  history.value[0] && history.value[0].starts_ms > (view.value?.now ?? Date.now())
    ? history.value[0]
    : null,
);
const clock = computed(() => rows.value[0]),
  validClock = computed(
    () => !!clock.value?.reset_at_ms && clock.value.reset_at_ms > (view.value?.now ?? Date.now()),
  );
const accounting = computed(() => rows.value.reduce((n, r) => n + r.used, 0));
const estimatedGap = computed(() =>
  active.value && validClock.value && clock.value?.remaining_ppm != null
    ? Math.round(active.value.rule.capacity_micro * (1 - clock.value.remaining_ppm / 1000000)) -
      accounting.value
    : null,
);
const draftShares = computed(() =>
  rule.value && rule.value.allocation.length ? allocate(rule.value) : null,
);
const assigned = computed(() => Object.values(draftShares.value ?? {}).reduce((a, b) => a + b, 0));
// Match each member to the preview legend. The patterned remainder represents the reserve.
const colors = ['#36694f', '#447b9b', '#986c30', '#766598', '#4f8174', '#a66261'];
const color = (index: number) => colors[index % colors.length];
const name = (id: string) => view.value?.members.find((m) => m.id === id)?.display_name ?? id;
function edit() {
  if (!view.value) return;
  base.value = history.value[0]?.revision ?? 0;
  const latest = pending.value ?? active.value;
  rule.value = latest
    ? JSON.parse(JSON.stringify(latest.rule))
    : {
        mode: 'equal',
        allocation: view.value.members.map((m) => ({ id: m.id, value: 1 })),
        reserve_bp: 0,
        warn_bp: 8000,
        action: 'warn',
        capacity_micro: view.value.capacities[bucket.value],
        hold_micro: Math.round(view.value.capacities[bucket.value] / 100),
      };
  rule.value!.allocation = rule.value!.allocation.filter((a) =>
    view.value!.members.some((m) => m.id === a.id),
  );
  when.value = 'reset';
}
let sequence = 0,
  wake: ReturnType<typeof setInterval> | undefined;
async function refresh(reset = false) {
  const id = ++sequence;
  try {
    const next = props.demo
      ? (view.value ?? demoBudgets(props.members))
      : await request<BudgetView>('/budgets');
    if (id !== sequence) return;
    if (props.demo) next.now = Date.now();
    const initial = !view.value;
    view.value = next;
    if (reset || initial) {
      edit();
      heartbeat.value = next.heartbeat_seconds;
      offline.value = next.offline_seconds;
    }
    error.value = '';
  } catch (e) {
    if (id === sequence) error.value = e instanceof Error ? e.message : '读取预算失败';
  }
}
onMounted(() => {
  void refresh(true);
  wake = setInterval(() => {
    if (!document.hidden && !busy.value) void refresh();
  }, 15000);
});
onBeforeUnmount(() => {
  clearInterval(wake);
  sequence++;
});
watch(bucket, () => {
  notice.value = '';
  error.value = '';
  edit();
});
watch(
  () => props.demo,
  () => {
    view.value = undefined;
    void refresh(true);
  },
);
function selectMember(id: string, enabled: boolean) {
  const r = rule.value;
  if (!r) return;
  const existing = r.allocation.find((a) => a.id === id);
  if (enabled && !existing) r.allocation.push({ id, value: r.mode === 'percent' ? 1000 : 1 });
  if (!enabled) r.allocation = r.allocation.filter((a) => a.id !== id);
}
function changeMode(mode: BudgetRule['mode']) {
  if (!rule.value) return;
  const shares = draftShares.value ?? {};
  rule.value.mode = mode;
  rule.value.allocation.forEach(
    (a) => (a.value = mode === 'percent' ? Math.max(1, shares[a.id] ?? 1) : 1),
  );
}
function numberInput(e: Event) {
  return Number((e.target as HTMLInputElement).value);
}
function editValue(id: string, e: Event) {
  const entry = rule.value?.allocation.find((a) => a.id === id);
  if (entry) entry.value = Math.round(numberInput(e) * (rule.value?.mode === 'percent' ? 100 : 1));
}
async function save() {
  const r = rule.value,
    v = view.value;
  if (!r || !v || !draftShares.value) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    if (props.demo) {
      const rev = Math.max(0, ...v.revisions.map((x) => x.revision)) + 1;
      v.revisions.unshift({
        bucket: bucket.value,
        revision: rev,
        actor_name: '演示管理员',
        created_ms: Date.now(),
        starts_ms: when.value === 'reset' ? clock.value!.reset_at_ms! : Date.now(),
        rule: JSON.parse(JSON.stringify(r)),
        shares: { ...draftShares.value },
      });
      if (when.value === 'now')
        for (const row of rows.value) {
          row.share_bp = draftShares.value[row.member_id] ?? 0;
          row.cap = Math.floor((row.share_bp * r.capacity_micro) / 10000);
          row.revision = rev;
        }
    } else
      await request('/budgets', 'PUT', {
        bucket: bucket.value,
        when: when.value,
        base_revision: base.value,
        rule: r,
      });
    await refresh(true);
    notice.value = props.demo
      ? '演示规则已更新，仅在本页有效。'
      : '规则已保存，可在下方查看生效时间。';
  } catch (e) {
    error.value =
      e instanceof ApiError && e.status === 409
        ? '成员或规则已由其他人修改，请重新载入后再保存。'
        : e instanceof Error
          ? e.message
          : '保存失败';
  } finally {
    busy.value = false;
  }
}
async function savePresence() {
  if (!view.value) return;
  busy.value = true;
  try {
    const settings = { heartbeat_seconds: heartbeat.value, offline_seconds: offline.value };
    if (!props.demo) await request('/budgets/presence', 'PUT', settings);
    Object.assign(view.value, settings);
    notice.value = '心跳设置已保存。';
    error.value = '';
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存失败';
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <section class="budget">
    <p v-if="error" role="alert" class="feedback error">
      {{ error }} <button class="text-button" @click="refresh(true)">重新载入</button>
    </p>
    <p v-if="notice" role="status" class="feedback">{{ notice }}</p>
    <p v-if="!view" role="status">正在读取额度…</p>
    <template v-else>
      <div class="bucket-tabs" aria-label="模型与额度周期">
        <button
          v-for="(label, id) in buckets"
          :key="id"
          :aria-pressed="bucket === id"
          @click="bucket = id"
        >
          {{ label }}
        </button>
      </div>
      <div class="metrics">
        <article>
          <small>Google 最近上报剩余</small
          ><strong>{{
            validClock && clock?.remaining_ppm != null
              ? (clock.remaining_ppm / 10000).toFixed(1) + '%'
              : '待采集'
          }}</strong
          ><span
            >{{
              clock?.source_device
                ? name(view.devices.find((d) => d.id === clock?.source_device)?.member_id ?? '') +
                  ' · '
                : ''
            }}{{ time(clock?.observed_at_ms) }}</span
          >
        </article>
        <article>
          <small>本周期成员已计价用量</small
          ><strong>{{ validClock ? money(accounting) : '—' }}</strong
          ><span>按模型参考价折算</span>
        </article>
        <article>
          <small>下次官方重置</small
          ><strong class="reset">{{ validClock ? time(clock?.reset_at_ms) : '待采集' }}</strong
          ><span>{{
            active ? (active.rule.action === 'block' ? '超额时拦截' : '超额时提醒') : '尚未配置预算'
          }}</span>
        </article>
      </div>
      <div class="panel box">
        <h2>成员额度</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>成员</th>
                <th>份额</th>
                <th>成员预算</th>
                <th>已计价</th>
                <th>调用预留</th>
                <th>可用估算</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rows" :key="r.member_id">
                <td>{{ name(r.member_id) }}</td>
                <td>{{ active ? (r.share_bp / 100).toFixed(2) + '%' : '—' }}</td>
                <td>{{ money(r.cap) }}</td>
                <td>{{ validClock ? money(r.used) : '—' }}</td>
                <td>{{ validClock ? money(r.held) : '—' }}</td>
                <td>
                  {{ validClock && r.cap != null ? money(r.cap - r.used - r.held) : '—' }}
                  <progress
                    v-if="validClock && r.cap && active"
                    :class="{ near: (r.used + r.held) * 10000 >= r.cap * active.rule.warn_bp }"
                    :max="r.cap"
                    :value="Math.min(r.cap, r.used + r.held)"
                    :aria-label="name(r.member_id) + ' 已用和预留占比'"
                  ></progress>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="estimatedGap != null" class="detail">
          官方读数折算消耗与已计价合计相差
          {{ money(estimatedGap) }}。价格、采样时差和未上报用量都会影响差值，差值保留在家庭层面。
        </p>
      </div>
      <form v-if="admin && rule" class="panel box" @submit.prevent="save">
        <div class="title">
          <h2>编辑份额</h2>
          <span>{{ rule.allocation.length }} 人参与</span>
        </div>
        <p v-if="pending">已排期规则将在 {{ time(pending.starts_ms) }} 生效。</p>
        <fieldset :disabled="busy">
          <div class="fields">
            <label
              >分配方式<select
                :value="rule.mode"
                @change="
                  changeMode(($event.target as HTMLSelectElement).value as BudgetRule['mode'])
                "
              >
                <option value="equal">人数均分</option>
                <option value="weight">按权重</option>
                <option value="percent">指定百分比</option>
              </select></label
            >
            <label
              >公共预留至少（%）<input
                type="number"
                min="0"
                max="100"
                step=".01"
                required
                :value="rule.reserve_bp / 100"
                @input="rule.reserve_bp = Math.round(numberInput($event) * 100)"
            /></label>
          </div>
          <div v-if="draftShares" class="allocation-bar" aria-hidden="true">
            <span
              v-for="(m, i) in view.members"
              :key="m.id"
              :style="{ width: (draftShares[m.id] ?? 0) / 100 + '%', background: color(i) }"
            ></span>
          </div>
          <div class="alloc" v-for="(m, i) in view.members" :key="m.id">
            <label
              ><input
                type="checkbox"
                :checked="rule.allocation.some((a) => a.id === m.id)"
                @change="selectMember(m.id, ($event.target as HTMLInputElement).checked)"
              />{{ m.display_name }}<small v-if="m.role === 'admin'">车主</small></label
            >
            <input
              v-if="rule.mode !== 'equal' && rule.allocation.some((a) => a.id === m.id)"
              type="number"
              required
              :aria-label="m.display_name + (rule.mode === 'percent' ? ' 百分比' : ' 权重')"
              :min="rule.mode === 'percent' ? 0.01 : 1"
              :max="rule.mode === 'percent' ? 100 : 10000"
              :step="rule.mode === 'percent' ? 0.01 : 1"
              :value="
                (rule.allocation.find((a) => a.id === m.id)?.value ?? 0) /
                (rule.mode === 'percent' ? 100 : 1)
              "
              @input="editValue(m.id, $event)"
            />
            <span class="share"
              ><i :style="{ background: color(i) }" aria-hidden="true"></i
              >{{ ((draftShares?.[m.id] ?? 0) / 100).toFixed(2) }}%</span
            >
          </div>
          <p class="detail">
            {{
              draftShares
                ? '可分配给成员 ' +
                  (assigned / 100).toFixed(2) +
                  '%，公共预留 ' +
                  ((10000 - assigned) / 100).toFixed(2) +
                  '%。'
                : '请至少选择一名成员，并核对份额与预留总计。'
            }}
          </p>
          <div class="fields">
            <label
              >整池估值（美元等效）<input
                type="number"
                min=".01"
                max="10000"
                step=".000001"
                required
                :value="rule.capacity_micro / 1e6"
                @input="rule.capacity_micro = Math.round(numberInput($event) * 1e6)"
            /></label>
            <label
              >每次调用预留（美元等效）<input
                type="number"
                min=".000001"
                :max="rule.capacity_micro / 1e6"
                step=".000001"
                required
                :value="rule.hold_micro / 1e6"
                @input="rule.hold_micro = Math.round(numberInput($event) * 1e6)"
            /></label>
            <label
              >提醒线（成员预算 %）<input
                type="number"
                min=".01"
                max="100"
                step=".01"
                required
                :value="rule.warn_bp / 100"
                @input="rule.warn_bp = Math.round(numberInput($event) * 100)"
            /></label>
            <label
              >超过成员预算<select v-model="rule.action">
                <option value="warn">仅提醒</option>
                <option value="block">拦截下一次调用</option>
              </select></label
            >
            <label
              >生效时间<select v-model="when">
                <option value="reset">下次官方重置</option>
                <option value="now">立即生效，保留本期已用量</option>
              </select></label
            >
          </div>
          <p class="detail" v-if="when === 'reset' && !validClock">
            等待设备上报本周期重置时间后即可排期。
          </p>
          <button
            class="button primary"
            :disabled="!draftShares || busy || (when === 'reset' && !validClock)"
          >
            保存此周期规则
          </button>
        </fieldset>
      </form>
      <div class="panel box">
        <h2>设备与钩子</h2>
        <div class="device" v-for="d in view.devices" :key="d.id">
          <div>
            <b>{{ name(d.member_id) }}</b> · {{ d.device_label
            }}<small
              >最近心跳 {{ time(d.last_heartbeat_at_ms) }} · 最近调用前检查
              {{ time(d.last_hook_at_ms) }}</small
            >
          </div>
          <span>{{ hookLabel(d, view.now, view.offline_seconds) }}</span>
        </div>
        <p v-if="!view.devices">尚无已绑定设备。</p>
        <form v-if="admin" class="presence" @submit.prevent="savePresence">
          <label
            >心跳间隔（秒）<input
              type="number"
              v-model.number="heartbeat"
              min="15"
              max="300"
              required /></label
          ><label
            >超时判定（秒）<input
              type="number"
              v-model.number="offline"
              :min="Math.max(45, heartbeat * 2)"
              max="1800"
              required /></label
          ><button class="button" :disabled="busy">保存心跳</button>
        </form>
      </div>
      <div class="panel box">
        <h2>规则记录</h2>
        <p v-if="!history.length">此周期还没有分配规则。</p>
        <details v-for="h in history" :key="h.revision">
          <summary>
            {{
              h.revision === active?.revision
                ? '当前'
                : h.revision === pending?.revision
                  ? '待生效'
                  : '历史'
            }}
            · {{ time(h.created_ms) }} · {{ h.actor_name }}
          </summary>
          <p>
            生效时间 {{ time(h.starts_ms) }} ·
            {{ h.rule.action === 'block' ? '超额拦截' : '仅提醒' }} · 提醒线
            {{ h.rule.warn_bp / 100 }}% · 整池 {{ money(h.rule.capacity_micro) }} · 单次预留
            {{ money(h.rule.hold_micro) }}
          </p>
          <p>
            {{
              Object.entries(h.shares)
                .map(([id, bp]) => name(id) + ' ' + (bp / 100).toFixed(2) + '%')
                .join('，')
            }}
          </p>
        </details>
      </div>
    </template>
  </section>
</template>
<style scoped>
.allocation-bar {
  display: flex;
  height: 14px;
  overflow: hidden;
  border-radius: 8px;
  background: repeating-linear-gradient(130deg, #e0e4de 0 4px, #f4f5f2 4px 8px);
  margin: 10px 0 15px;
}
.allocation-bar span {
  transition: width 0.2s ease;
}
.share i {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 6px;
  border-radius: 50%;
}
progress {
  display: block;
  width: 70px;
  height: 5px;
  accent-color: var(--green);
  margin: 4px 0;
}
progress.near {
  accent-color: #a26722;
}
.budget {
  display: grid;
  gap: 18px;
}
.bucket-tabs,
.fields,
.presence {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.bucket-tabs button {
  background: #fff;
  color: var(--green);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 9px 14px;
}
.bucket-tabs button[aria-pressed='true'] {
  background: var(--green);
  color: #fff;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.metrics article,
.box {
  padding: 20px;
  background: white;
  border: 1px solid var(--line);
  border-radius: 14px;
}
.metrics article,
.budget label {
  display: grid;
  gap: 7px;
}
.metrics strong {
  font-size: 29px;
}
.metrics .reset {
  font-size: 18px;
}
.metrics span,
.detail,
.device small,
.title span {
  font-size: 13px;
  color: #56685d;
}
.budget h2 {
  margin: 0 0 14px;
  font-size: 18px;
}
.box fieldset {
  border: 0;
  padding: 0;
  margin: 0;
}
.budget label {
  font-size: 14px;
}
.fields {
  margin: 12px 0 18px;
}
.fields label {
  flex: 1 1 180px;
}
.budget input:not([type='checkbox']),
.budget select {
  padding: 8px;
  border-radius: 6px;
  border: 1px solid #bdc9be;
  background: #fff;
  min-width: 0;
  color: inherit;
}
.budget .alloc,
.device,
.title {
  display: flex;
  align-items: center;
  gap: 12px;
  justify-content: space-between;
}
.alloc,
.device,
details {
  border-top: 1px solid var(--line);
  padding: 10px 0;
}
.alloc label {
  display: flex;
  align-items: center;
  flex: 1;
}
.alloc input[type='number'] {
  width: 80px;
}
.share {
  min-width: 62px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.device small {
  display: block;
  margin-top: 4px;
}
.presence {
  align-items: end;
  margin-top: 16px;
}
.presence input {
  width: 120px;
}
.budget summary {
  cursor: pointer;
}
.feedback {
  padding: 10px 14px;
  background: #edf6ef;
  margin: 0;
}
.feedback.error {
  background: #fff1e9;
}
.table-wrap {
  overflow: auto;
}
.budget table {
  width: 100%;
  white-space: nowrap;
  text-align: left;
  border-collapse: collapse;
}
.budget td,
.budget th {
  padding: 10px 7px;
  border-bottom: 1px solid var(--line);
}
.budget th {
  font-size: 13px;
}
.detail {
  line-height: 1.6;
}
@media (max-width: 750px) {
  .metrics {
    grid-template-columns: 1fr;
  }
  .metrics article {
    padding: 14px;
  }
  .box {
    padding: 14px;
  }
  .device {
    align-items: start;
    flex-wrap: wrap;
  }
  .bucket-tabs {
    gap: 6px;
  }
}
</style>
