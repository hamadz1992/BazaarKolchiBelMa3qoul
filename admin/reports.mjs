// Rule-based store summaries computed from the cloud snapshot. Read-only, aggregates only (no customer names).
const num = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const list = value => Array.isArray(value) ? value : [];
const money = value => Math.round(value * 100) / 100;
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Algiers", year: "numeric", month: "2-digit", day: "2-digit" });
const dayOf = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? dayFormat.format(date) : null; };

export function summarizeSnapshot({ sales, returns, debtors } = {}, now = new Date()) {
  const today = dayOf(now);
  const weekStart = dayOf(new Date(new Date(now).getTime() - 6 * 86400000));
  const month = today.slice(0, 7);
  const totals = { today: 0, week: 0, month: 0 };
  const add = (value, amount) => {
    const day = dayOf(value);
    if (!day || day > today) return;
    if (day === today) totals.today += amount;
    if (day >= weekStart) totals.week += amount;
    if (day.startsWith(month)) totals.month += amount;
  };
  for (const sale of list(sales)) if (sale.status !== "cancelled") add(sale.created_at, num(sale.total));
  // A return reduces the period in which it happened.
  const cancelled = new Set(list(sales).filter(sale => sale.status === "cancelled").map(sale => sale.id));
  for (const item of list(returns)) if (!cancelled.has(item.sale_id)) add(item.created_at, -num(item.total));
  const owing = list(debtors).map(row => num(row.balance)).filter(balance => balance > 0);
  return {
    today: money(totals.today), week: money(totals.week), month: money(totals.month),
    debtTotal: money(owing.reduce((sum, balance) => sum + balance, 0)), debtors: owing.length
  };
}
