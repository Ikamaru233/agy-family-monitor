export type BudgetRule = {
  mode: 'equal' | 'weight' | 'percent';
  allocation: { id: string; value: number }[];
  reserve_bp: number;
  warn_bp: number;
  action: 'warn' | 'block';
  capacity_micro: number;
  hold_micro: number;
};
const unit = 10000;
// Largest remainders distribute the last basis points deterministically, including thirds.
export function allocate(rule: BudgetRule): Record<string, number> | null {
  const { allocation, mode, reserve_bp } = rule;
  if (
    !allocation.length ||
    allocation.some((a) => !Number.isInteger(a.value) || a.value < 1 || a.value > unit) ||
    !Number.isInteger(reserve_bp) ||
    reserve_bp < 0 ||
    reserve_bp > unit ||
    !Number.isSafeInteger(rule.hold_micro) ||
    rule.hold_micro < 1 ||
    !Number.isSafeInteger(rule.capacity_micro) ||
    new Set(allocation.map((a) => a.id)).size !== allocation.length ||
    rule.hold_micro > rule.capacity_micro
  )
    return null;
  const available = unit - reserve_bp;
  const total = allocation.reduce((n, a) => n + (mode === 'equal' ? 1 : a.value), 0);
  if (mode === 'percent')
    return total > available ? null : Object.fromEntries(allocation.map((a) => [a.id, a.value]));
  const rows = allocation
    .map((a) => {
      const numerator = available * (mode === 'equal' ? 1 : a.value);
      return { id: a.id, bp: Math.floor(numerator / total), remainder: numerator % total };
    })
    .sort((a, b) => b.remainder - a.remainder || a.id.localeCompare(b.id));
  const extra = available - rows.reduce((n, a) => n + a.bp, 0);
  return Object.fromEntries(rows.map((a, i) => [a.id, a.bp + Number(i < extra)]));
}
