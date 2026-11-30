import { Hono } from 'hono';
import { z } from 'zod';
import { allocate } from '../../../shared/budget';
import { bucketIds, defaultMonitorConfig, type BucketId } from './monitor-config';
import type { AppEnv } from './types';

const unit = 10000;
const basisPoints = z.int().min(0).max(unit);
const ruleSchema = z.strictObject({
  mode: z.enum(['equal', 'weight', 'percent']),
  allocation: z
    .array(z.strictObject({ id: z.string().min(1).max(100), value: z.int().positive().max(unit) }))
    .min(1)
    .max(6),
  reserve_bp: basisPoints,
  warn_bp: basisPoints.min(1),
  action: z.enum(['warn', 'block']),
  capacity_micro: z.int().min(10000).max(10000000000),
  hold_micro: z.int().positive().max(10000000000),
});
type Revision = {
  revision: number;
  bucket: BucketId;
  starts_ms: number;
  created_ms: number;
  actor: string;
  rule: string;
  shares: string;
};
const schedule = z.strictObject({
  bucket: z.enum(bucketIds),
  when: z.enum(['now', 'reset']),
  base_revision: z.int().nonnegative(),
  rule: ruleSchema,
});

const windows = `buckets(bucket,family,period) AS (VALUES
  ('gemini-5h','gemini',18000000),('gemini-weekly','gemini',604800000),
  ('3p-5h','3p',18000000),('3p-weekly','3p',604800000))`;
// Keep the actual observation time and device. An expired snapshot cannot start another official window.
const clocks = `clocks AS (SELECT b.*,q.reset_at_ms,q.remaining_ppm,q.observed_at_ms,q.device_id AS source_device
 FROM buckets b LEFT JOIN device_quota q ON q.bucket_id=b.bucket AND q.device_id=(
  SELECT s.device_id FROM device_quota s JOIN devices d ON d.id=s.device_id JOIN members m ON m.id=d.member_id
  WHERE s.bucket_id=b.bucket AND d.revoked_at_ms IS NULL AND m.status='active' AND s.observed_at_ms<=?1+60000
  ORDER BY s.observed_at_ms DESC,s.device_id LIMIT 1))`;
const groupExpr = `CASE WHEN lower(e.model_id) LIKE 'gemini%' THEN 'gemini'
 WHEN lower(e.model_id) LIKE 'claude%' OR lower(e.model_id) LIKE 'gpt%' OR lower(e.model_id) LIKE 'o3%' THEN '3p' END`;
// Both the visual balances and admission use this accounting query. Boundaries are half-open.
const balances = `WITH ${windows}, ${clocks}, policy AS (
 SELECT c.*,m.id AS member_id,r.rule,r.revision,COALESCE(s.value,0) AS share_bp
 FROM clocks c CROSS JOIN members m LEFT JOIN budget_rules r ON r.revision=(
  SELECT max(v.revision) FROM budget_rules v WHERE v.bucket=c.bucket AND v.starts_ms<=?1)
 LEFT JOIN json_each(r.shares) s ON s.key=m.id
 WHERE m.status='active' AND (?2 IS NULL OR m.id=?2) AND (?3 IS NULL OR c.family=?3)
), totals AS (SELECT p.*,
 CAST(share_bp*json_extract(rule,'$.capacity_micro')/10000 AS INTEGER) AS cap,
 json_extract(rule,'$.hold_micro') AS charge, json_extract(rule,'$.warn_bp') AS warn_bp,
 json_extract(rule,'$.action') AS action,
 COALESCE((SELECT sum(e.cost_micro_usd) FROM usage_events e WHERE e.member_id=p.member_id AND ${groupExpr}=p.family
 AND p.reset_at_ms>?1 AND e.occurred_at_ms>=p.reset_at_ms-p.period AND e.occurred_at_ms<=?1),0) AS used,
 COALESCE((SELECT sum(CASE WHEN p.period=18000000 THEN h.short_hold ELSE h.week_hold END)
 FROM budget_calls h WHERE h.member_id=p.member_id AND h.family=p.family AND h.settled=0
 AND p.reset_at_ms>?1 AND h.created_ms>=p.reset_at_ms-p.period AND h.created_ms<p.reset_at_ms),0) AS held
 FROM policy p), decisions AS (SELECT *,
 (reset_at_ms IS NULL OR reset_at_ms<=?1 OR used+held+charge>cap) AS exceeds,
 (reset_at_ms IS NULL OR reset_at_ms<=?1 OR (used+held+charge)*10000>=cap*warn_bp) AS warns FROM totals)`;

export const budgetDashboard = new Hono<AppEnv>();
budgetDashboard.get('/', async (c) => {
  const db = c.env.DB,
    now = Date.now();
  const [members, rows, history, devices, settings] = await db.batch<Record<string, unknown>>([
    db.prepare(
      "SELECT id,display_name,role FROM members WHERE status='active' ORDER BY created_at_ms,id",
    ),
    db
      .prepare(
        balances +
          ' SELECT bucket,member_id,revision,reset_at_ms,remaining_ppm,observed_at_ms,source_device,share_bp,cap,used,held FROM decisions ORDER BY bucket,member_id',
      )
      .bind(now, null, null),
    db
      .prepare(
        `SELECT * FROM (SELECT v.*,m.display_name AS actor_name,row_number() OVER(PARTITION BY bucket ORDER BY revision DESC) AS recent FROM budget_rules v JOIN members m ON m.id=v.actor)
     WHERE recent<=12 OR revision IN (SELECT max(revision) FROM budget_rules WHERE starts_ms<=? GROUP BY bucket) ORDER BY revision DESC`,
      )
      .bind(now),
    db.prepare(
      "SELECT d.id,d.member_id,d.device_label,d.hook_state,d.hook_report_ms,d.last_heartbeat_at_ms,d.last_hook_at_ms FROM devices d JOIN members m ON m.id=d.member_id WHERE d.revoked_at_ms IS NULL AND m.status='active' ORDER BY d.member_id,d.device_label",
    ),
    db.prepare("SELECT value FROM settings WHERE key='budget_presence'"),
  ]);
  return c.json({
    now,
    members: members.results,
    rows: rows.results,
    revisions: history.results.map((raw) => {
      const r = raw as unknown as Revision;
      return { ...raw, rule: JSON.parse(r.rule), shares: JSON.parse(r.shares) };
    }),
    devices: devices.results,
    capacities: defaultMonitorConfig.capacities,
    ...parsePresence(settings.results[0]?.value),
  });
});
budgetDashboard.put('/', async (c) => {
  const { bucket, when, base_revision, rule } = schedule.parse(await c.req.json());
  const shares = allocate(rule);
  if (!shares) return c.json({ error: 'invalid_allocation' }, 400);
  const db = c.env.DB,
    now = Date.now();
  const clock = await db
    .prepare('WITH ' + windows + ', ' + clocks + ' SELECT reset_at_ms FROM clocks WHERE bucket=?2')
    .bind(now, bucket)
    .first<{ reset_at_ms: number | null }>();
  if (when === 'reset' && (!clock?.reset_at_ms || clock.reset_at_ms <= now))
    return c.json({ error: 'missing_official_reset' }, 422);
  // Compare the revision and validate all participants inside the write to avoid lost edits.
  const result = await db
    .prepare(
      `INSERT INTO budget_rules(bucket,created_ms,starts_ms,actor,rule,shares)
  SELECT ?1,?2,?3,?4,?5,?6 WHERE (SELECT COALESCE(max(revision),0) FROM budget_rules WHERE bucket=?1)=?7
  AND NOT EXISTS(SELECT 1 FROM json_each(?6) p WHERE NOT EXISTS(SELECT 1 FROM members WHERE id=p.key AND status='active'))`,
    )
    .bind(
      bucket,
      now,
      when === 'reset' ? clock!.reset_at_ms : now,
      c.get('member').id,
      JSON.stringify(rule),
      JSON.stringify(shares),
      base_revision,
    )
    .run();
  if (result.meta.changes !== 1) return c.json({ error: 'revision_or_members_changed' }, 409);
  return c.json({ saved: true });
});
const presence = z
  .strictObject({
    heartbeat_seconds: z.int().min(15).max(300),
    offline_seconds: z.int().min(45).max(1800),
  })
  .refine((p) => p.offline_seconds >= p.heartbeat_seconds * 2);
function parsePresence(value: unknown) {
  return typeof value === 'string'
    ? presence.parse(JSON.parse(value))
    : { heartbeat_seconds: 60, offline_seconds: 180 };
}
export async function budgetPresence(db: D1Database) {
  return parsePresence(
    await db.prepare("SELECT value FROM settings WHERE key='budget_presence'").first('value'),
  );
}
budgetDashboard.put('/presence', async (c) => {
  const p = presence.parse(await c.req.json());
  await c.env.DB.prepare(
    "INSERT INTO settings VALUES('budget_presence',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  )
    .bind(JSON.stringify(p))
    .run();
  return c.json(p);
});

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const invocation = z.strictObject({
  request_key: digest,
  session_key: digest,
  first_step: z.int().nonnegative(),
  family: z.enum(['gemini', '3p', 'unknown']),
});
export const budgetAgent = new Hono<AppEnv>();
budgetAgent.post('/check', async (c) => {
  const body = invocation.parse(await c.req.json());
  const db = c.env.DB,
    device = c.get('device'),
    now = Date.now();
  // A received pre-hook proves execution even when a rule rejects the request.
  await db
    .prepare('UPDATE devices SET last_hook_at_ms=max(COALESCE(last_hook_at_ms,0),?) WHERE id=?')
    .bind(now, device.id)
    .run();
  if (body.family === 'unknown') {
    const row = await db
      .prepare(balances + " SELECT count(*) AS n FROM decisions WHERE action='block'")
      .bind(now, device.member_id, null)
      .first<{ n: number }>();
    return c.json({ allow: !row?.n, warning: true, message: '未识别模型分组，请在家庭面板核对。' });
  }
  // SQLite serializes this single conditional write across tabs, devices and both windows.
  const [, receipt] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        balances +
          ` INSERT INTO budget_calls(device_id,request_key,member_id,family,session_key,first_step,created_ms,short_hold,week_hold,warning)
    SELECT ?4,?5,?2,?3,?6,?7,?1,
    COALESCE(max(CASE WHEN period=18000000 THEN charge END),0),COALESCE(max(CASE WHEN period=604800000 THEN charge END),0),
    COALESCE(max(CASE WHEN rule IS NOT NULL THEN warns END),0) FROM decisions
    HAVING COALESCE(max(CASE WHEN action='block' THEN exceeds END),0)=0
    ON CONFLICT(device_id,request_key) DO NOTHING`,
      )
      .bind(
        now,
        device.member_id,
        body.family,
        device.id,
        body.request_key,
        body.session_key,
        body.first_step,
      ),
    db
      .prepare(
        'SELECT warning,family,session_key,first_step FROM budget_calls WHERE device_id=? AND request_key=?',
      )
      .bind(device.id, body.request_key),
  ]);
  const found = receipt.results[0];
  if (
    found &&
    (found.family !== body.family ||
      found.session_key !== body.session_key ||
      found.first_step !== body.first_step)
  )
    return c.json({ error: 'conflicting_invocation' }, 409);
  const warning = !!found?.warning;
  return c.json({
    allow: !!found,
    warning,
    message: !found
      ? '家庭成员预算不足，或仍在等待 Google 提供本周期的重置时间。'
      : warning
        ? '家庭预算已达到提醒线，或正在等待本周期额度。'
        : '',
  });
});
budgetAgent.post('/finish', async (c) => {
  const { request_key } = z.strictObject({ request_key: digest }).parse(await c.req.json());
  const id = c.get('device').id;
  await c.env.DB.prepare(
    'UPDATE budget_calls SET finished_ms=COALESCE(finished_ms,?) WHERE device_id=? AND request_key=?',
  )
    .bind(Date.now(), id, request_key)
    .run();
  return c.json({ success: true });
});
// A post-hook alone is not billing evidence. A priced step must match a finished call, device,
// session, group and step range. Ambiguous overlapping calls retain their estimates until reset.
export async function reconcileReservations(db: D1Database, device: string) {
  await db
    .prepare(
      `UPDATE budget_calls AS h SET settled=1 WHERE h.device_id=? AND h.settled=0 AND h.finished_ms IS NOT NULL
    AND EXISTS(SELECT 1 FROM usage_events e WHERE e.device_id=h.device_id AND e.session_key=h.session_key
    AND e.pricing_status='priced' AND ${groupExpr}=h.family AND e.step_index>=h.first_step
    AND e.occurred_at_ms BETWEEN h.created_ms-1000 AND h.finished_ms+1000
    AND NOT EXISTS(SELECT 1 FROM budget_calls x WHERE x.device_id=h.device_id AND x.session_key=h.session_key
      AND x.request_key<>h.request_key AND x.first_step<=e.step_index
      AND e.occurred_at_ms BETWEEN x.created_ms-1000 AND COALESCE(x.finished_ms,9223372036854770000)+1000
      AND (x.first_step>=h.first_step OR x.finished_ms IS NULL)))`,
    )
    .bind(device)
    .run();
}
