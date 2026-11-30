import { allocate, type BudgetRule } from '../../../../shared/budget';
import type { Member } from './types';
export { allocate, type BudgetRule };
export const buckets = {
  'gemini-5h': 'Gemini · 5 小时',
  'gemini-weekly': 'Gemini · 每周',
  '3p-5h': '第三方 · 5 小时',
  '3p-weekly': '第三方 · 每周',
} as const;
export type Bucket = keyof typeof buckets;
export type Row = {
  bucket: Bucket;
  member_id: string;
  revision: number | null;
  share_bp: number;
  cap: number | null;
  used: number;
  held: number;
  reset_at_ms: number | null;
  remaining_ppm: number | null;
  observed_at_ms: number | null;
  source_device: string | null;
};
export type Revision = {
  revision: number;
  actor_name: string;
  bucket: Bucket;
  rule: BudgetRule;
  shares: Record<string, number>;
  created_ms: number;
  starts_ms: number;
};
export type DeviceState = {
  id: string;
  member_id: string;
  device_label: string;
  last_heartbeat_at_ms: number | null;
  last_hook_at_ms?: number | null;
  hook_report_ms: number | null;
  hook_state: 'configured' | 'disabled' | 'missing' | 'unknown' | null;
};
export type BudgetView = {
  now: number;
  members: Pick<Member, 'id' | 'display_name' | 'role'>[];
  rows: Row[];
  revisions: Revision[];
  devices: DeviceState[];
  capacities: Record<Bucket, number>;
  heartbeat_seconds: number;
  offline_seconds: number;
};

// Demo data uses the same allocation arithmetic and revision timeline as the live form.
export function demoBudgets(members: Member[]): BudgetView {
  const now = Date.now(),
    people = members.filter((m) => m.status === 'active');
  const capacities = {
    'gemini-5h': 200000000,
    'gemini-weekly': 800000000,
    '3p-5h': 50000000,
    '3p-weekly': 100000000,
  };
  const view: BudgetView = {
    now,
    members: people,
    rows: [],
    revisions: [],
    devices: [],
    capacities,
    heartbeat_seconds: 60,
    offline_seconds: 180,
  };
  for (const [i, bucket] of (Object.keys(buckets) as Bucket[]).entries()) {
    const rule: BudgetRule = {
      mode: 'equal',
      allocation: people.map((m) => ({ id: m.id, value: 1 })),
      reserve_bp: 1000,
      warn_bp: 8000,
      action: 'warn',
      capacity_micro: capacities[bucket],
      hold_micro: capacities[bucket] / 100,
    };
    const shares = allocate(rule)!;
    view.revisions.push({
      revision: i + 1,
      bucket,
      actor_name: people[0]?.display_name ?? '管理员',
      rule,
      shares,
      created_ms: now - 86400000,
      starts_ms: now - 86400000,
    });
    people.forEach((m, j) =>
      view.rows.push({
        bucket,
        member_id: m.id,
        revision: i + 1,
        share_bp: shares[m.id],
        cap: Math.floor((capacities[bucket] * shares[m.id]) / 10000),
        used: Math.round(capacities[bucket] * (0.04 + j * 0.006)),
        held: j === 0 ? rule.hold_micro : 0,
        reset_at_ms: now + (bucket.endsWith('5h') ? 7200000 : 4 * 86400000),
        remaining_ppm: 630000,
        observed_at_ms: now - 30000,
        source_device: 'demo-0',
      }),
    );
  }
  view.devices = people.map((m, j) => ({
    id: 'demo-' + j,
    member_id: m.id,
    device_label: 'Windows PC',
    hook_state: j === 1 ? 'disabled' : 'configured',
    hook_report_ms: now - 30000,
    last_heartbeat_at_ms: now - 30000,
  }));
  return view;
}
export function hookLabel(d: DeviceState, now: number, ttl: number) {
  if (!d.last_heartbeat_at_ms || now - d.last_heartbeat_at_ms >= ttl * 1000)
    return '心跳超时 · 原因未知';
  if (!d.hook_report_ms || now - d.hook_report_ms >= ttl * 1000) return '在线 · 无钩子状态';
  return {
    configured: '在线 · 已配置钩子',
    disabled: '在线 · 钩子已停用',
    missing: '在线 · 未安装钩子',
    unknown: '在线 · 配置无法确认',
  }[d.hook_state ?? 'unknown'];
}
