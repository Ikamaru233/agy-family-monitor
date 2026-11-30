import { describe, expect, it } from 'vitest';
import { allocate, hookLabel, type BudgetRule, type DeviceState } from './budgets';
const rule: BudgetRule = {
  mode: 'equal',
  allocation: ['a', 'b', 'c'].map((id) => ({ id, value: 1 })),
  action: 'warn',
  reserve_bp: 0,
  warn_bp: 8000,
  hold_micro: 100,
  capacity_micro: 10000,
};
// Keep rounding and device-state semantics identical to the labels the owner acts on.
describe('budget preview', () => {
  it('assigns the final basis point once, supports arbitrary weights and a manual reserve', () => {
    expect(allocate(rule)).toEqual({ a: 3334, b: 3333, c: 3333 });
    expect(allocate({ ...rule, mode: 'weight', allocation: [{ id: 'a', value: 0 }] })).toBeNull();
    expect(
      allocate({
        ...rule,
        mode: 'weight',
        reserve_bp: 1000,
        allocation: [
          { id: 'b', value: 2 },
          { id: 'c', value: 1 },
        ],
      }),
    ).toEqual({ b: 6000, c: 3000 });
    expect(
      allocate({
        ...rule,
        mode: 'percent',
        allocation: [
          { id: 'b', value: 2700 },
          { id: 'c', value: 4100 },
        ],
      }),
    ).toEqual({ b: 2700, c: 4100 });
    expect(
      allocate({
        ...rule,
        mode: 'percent',
        reserve_bp: 5000,
        allocation: [{ id: 'b', value: 5100 }],
      }),
    ).toBeNull();
  });
  it('distinguishes current local configuration from a stale or legacy report', () => {
    const d: DeviceState = {
      id: 'd',
      member_id: 'm',
      device_label: 'pc',
      last_heartbeat_at_ms: 9000,
      hook_report_ms: 9000,
      hook_state: 'disabled',
    };
    expect(hookLabel(d, 10000, 3)).toContain('已停用');
    expect(hookLabel(d, 12000, 3)).toContain('原因未知');
    expect(hookLabel({ ...d, hook_report_ms: null }, 10000, 3)).toContain('无钩子状态');
  });
});
