import { query } from './db.mjs';

const money = value => Number(Number(value || 0).toFixed(2));

function dateOnly(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(`${String(value).slice(0,10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

function addDays(dateString, days) {
  if (!dateString) return '';
  const [y,m,d] = dateString.split('-').map(Number);
  const date = new Date(Date.UTC(y,m-1,d + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth()+1).padStart(2,'0')}-${String(date.getUTCDate()).padStart(2,'0')}`;
}

function dayDifference(from, to) {
  if (!from || !to) return null;
  const [fy,fm,fd] = from.split('-').map(Number);
  const [ty,tm,td] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty,tm-1,td)-Date.UTC(fy,fm-1,fd))/86400000);
}

export async function getZakatOverview() {
  const settings = (await query(`
    SELECT zakat_nisab,zakat_rate,zakat_hawl_days,zakat_start_date
    FROM store_settings WHERE id=1
  `)).rows[0] || {};

  const stockRow = (await query(`
    SELECT COALESCE(
  SUM(
    GREATEST(COALESCE(current_stock,0),0)
    * GREATEST(COALESCE(sale_price,0),0)
  ),
  0
) AS value
FROM products
WHERE active = true
  `)).rows[0] || {};

  const customerRow = (await query(`
    WITH per_sale AS (
      SELECT s.customer_id,
        GREATEST(s.total-s.paid-COALESCE((SELECT SUM(r.total) FROM returns r WHERE r.sale_id=s.id),0),0) AS outstanding
      FROM sales s
      WHERE s.status <> 'cancelled' AND s.customer_id IS NOT NULL
    ), customer_balances AS (
      SELECT c.id,
        GREATEST(
          COALESCE((SELECT SUM(ps.outstanding) FROM per_sale ps WHERE ps.customer_id=c.id),0)
          - COALESCE((SELECT SUM(cp.amount) FROM customer_payments cp WHERE cp.customer_id=c.id),0),
          0
        ) AS balance
      FROM customers c
      WHERE c.is_default=false
    )
    SELECT COALESCE(SUM(balance),0) AS value FROM customer_balances
  `)).rows[0] || {};

  const supplierRow = (await query(`
    SELECT COALESCE(SUM(balance),0) AS value
    FROM (
      SELECT s.id,GREATEST(
        COALESCE((SELECT SUM(d.amount) FROM supplier_debts d WHERE d.supplier_id=s.id AND d.status='active'),0)
        - COALESCE((SELECT SUM(p.amount) FROM supplier_payments p WHERE p.supplier_id=s.id AND p.status='active'),0),
        0
      ) AS balance
      FROM suppliers s
    ) balances
  `)).rows[0] || {};

  const stockValue = money(stockRow.value);
  const customerReceivables = money(customerRow.value);
  const supplierPayables = money(supplierRow.value);
  const netBase = money(Math.max(0, stockValue + customerReceivables - supplierPayables));
  const nisab = Number(settings.zakat_nisab ?? 1800000);
  const rate = Number(settings.zakat_rate ?? 2.5);
  const hawlDays = Number(settings.zakat_hawl_days ?? 354);
  const startDate = dateOnly(settings.zakat_start_date);
  const today = dateOnly(new Date());
  const dueDate = startDate ? addDays(startDate, hawlDays) : '';
  const daysRemaining = dueDate ? dayDifference(today, dueDate) : null;
  const hawlComplete = Boolean(dueDate && daysRemaining <= 0);
  const nisabReached = netBase >= nisab;
  const canCalculate = hawlComplete && nisabReached;
  const status = !startDate ? 'not_started'
    : daysRemaining > 30 ? 'counting'
    : daysRemaining > 0 ? 'approaching'
    : canCalculate ? 'eligible'
    : 'below_nisab';

  return {
    settings: { nisab, rate, hawlDays, startDate },
    valuation: { stockValue, customerReceivables, supplierPayables, netBase },
    schedule: { today, dueDate, daysRemaining, hawlComplete, nisabReached, status },
    calculation: {
      canCalculate,
      zakatAmount: canCalculate ? money(netBase * rate / 100) : null
    },
    reminderDays: 30
  };
}
