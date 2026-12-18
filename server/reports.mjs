import { query } from './db.mjs';

function saleWhere(from, to, args = []) {
  let where = "WHERE s.status <> 'cancelled'";
  if (from) { args.push(from); where += ` AND s.created_at >= $${args.length}`; }
  if (to) { args.push(to); where += ` AND s.created_at < $${args.length}`; }
  return where;
}

export async function dashboard(from, to) {
  const args = [];
  const where = saleWhere(from, to, args);
  const sales = (await query(`
    SELECT COUNT(*)::int count,
      COALESCE(SUM(s.subtotal),0) gross_total,
      COALESCE(SUM(COALESCE((SELECT SUM(r.total) FROM returns r WHERE r.sale_id=s.id),0)),0) returned_total,
      COALESCE(SUM(s.total-COALESCE((SELECT SUM(r.total) FROM returns r WHERE r.sale_id=s.id),0)),0) total,
      COALESCE(SUM(s.subtotal-s.discount-COALESCE((SELECT SUM(r.total) FROM returns r WHERE r.sale_id=s.id),0)),0) net
    FROM sales s ${where}
  `, args)).rows[0];
  const items = (await query(`
    SELECT
      COALESCE(SUM(CASE WHEN si.item_type='product' THEN
        si.quantity-COALESCE((SELECT SUM(ri.quantity) FROM return_items ri WHERE ri.sale_item_id=si.id),0)
      ELSE 0 END),0) quantity,
      COALESCE(SUM(
        si.line_total * CASE WHEN s.subtotal > 0 THEN s.total / s.subtotal ELSE 1 END
        - CASE WHEN si.item_type='product' THEN COALESCE((
          SELECT SUM(COALESCE(ri.refund_total,
            ri.line_total * CASE WHEN s.subtotal > 0 THEN s.total / s.subtotal ELSE 1 END))
          FROM return_items ri WHERE ri.sale_item_id=si.id
        ),0) ELSE 0 END
      ),0) revenue,
      COALESCE(SUM(CASE WHEN si.item_type='product' THEN
        si.purchase_price*(si.quantity-COALESCE((SELECT SUM(ri.quantity) FROM return_items ri WHERE ri.sale_item_id=si.id),0))
      ELSE 0 END),0) cost
    FROM sale_items si JOIN sales s ON s.id=si.sale_id ${where} AND si.item_type IN ('product','direct_amount')
  `, args)).rows[0];

  const customersCount = Number((await query(`SELECT COUNT(*)::int count FROM customers WHERE active=true AND is_default=false`)).rows[0].count || 0);
  const low = (await query(`SELECT COUNT(*)::int count FROM products WHERE active=true AND current_stock>0 AND current_stock<=minimum_stock`)).rows[0].count;
  const out = (await query(`SELECT COUNT(*)::int count FROM products WHERE active=true AND current_stock<=0`)).rows[0].count;
  const inv = (await query(`SELECT COALESCE(SUM(current_stock*purchase_price),0) inventory_value FROM products WHERE active=true`)).rows[0];

  const expensesArgs = [];
  let expensesWhere = "WHERE e.status='active'";
  if (from) { expensesArgs.push(from); expensesWhere += ` AND e.created_at >= $${expensesArgs.length}`; }
  if (to) { expensesArgs.push(to); expensesWhere += ` AND e.created_at < $${expensesArgs.length}`; }
  const expenses = (await query(`SELECT COALESCE(SUM(e.amount),0) total FROM expenses e ${expensesWhere}`, expensesArgs)).rows[0];

  const debts = (await query(`SELECT COALESCE(SUM(balance),0) total FROM (
    SELECT c.id,
      GREATEST(
      COALESCE(SUM(CASE WHEN s.status <> 'cancelled' THEN GREATEST(
        s.total-s.paid-COALESCE((SELECT SUM(CASE WHEN r.refund_method IS NULL THEN r.total ELSE COALESCE(r.debt_reduction,0) END) FROM returns r WHERE r.sale_id=s.id),0),0
      ) ELSE 0 END),0)
      - COALESCE((SELECT SUM(cp.amount) FROM customer_payments cp WHERE cp.customer_id=c.id),0),
      0
    ) AS balance
    FROM customers c
    LEFT JOIN sales s ON s.customer_id=c.id
    WHERE c.active=true AND c.is_default=false
    GROUP BY c.id
  ) x WHERE balance > 0`)).rows[0];

  const dailyArgs = [];
  let dailyWhere = "WHERE s.status <> 'cancelled'";
  if (from) { dailyArgs.push(from); dailyWhere += ` AND s.created_at >= $${dailyArgs.length}`; }
  if (to) { dailyArgs.push(to); dailyWhere += ` AND s.created_at < $${dailyArgs.length}`; }
  const daily = (await query(`
    SELECT DATE(s.created_at) AS sale_day, COALESCE(SUM(s.total-COALESCE((SELECT SUM(r.total) FROM returns r WHERE r.sale_id=s.id),0)),0) AS total
    FROM sales s ${dailyWhere}
    GROUP BY 1
    ORDER BY 1 ASC
  `, dailyArgs)).rows;

  const operations = (await query(`
    SELECT s.id, s.invoice_number, s.total, s.created_at
    FROM sales s
    WHERE s.status <> 'cancelled'
    ORDER BY s.created_at DESC
    LIMIT 5
  `)).rows.map(r => ({ id:r.id, invoice:r.invoice_number, amount:Number(r.total||0), createdAt:r.created_at }));

  const paymentArgs = [];
  let paymentWhere = "WHERE s.status <> 'cancelled'";
  if (from) { paymentArgs.push(from); paymentWhere += ` AND s.created_at >= $${paymentArgs.length}`; }
  if (to) { paymentArgs.push(to); paymentWhere += ` AND s.created_at < $${paymentArgs.length}`; }
  const paymentBreakdown = (await query(`
    SELECT LOWER(COALESCE(p.method,'cash')) AS method, COALESCE(SUM(p.amount),0) AS amount
    FROM payments p JOIN sales s ON s.id=p.sale_id
    ${paymentWhere}
    GROUP BY LOWER(COALESCE(p.method,'cash'))
  `, paymentArgs)).rows;
  const totalPaid = paymentBreakdown.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  return {
    sales,
    items,
    grossSales: Number(sales.gross_total || 0),
    returnedSales: Number(sales.returned_total || 0),
    netSales: Number(sales.total || 0),
    grossProfit: Number(items.revenue) - Number(items.cost),
    profit: Number(items.revenue) - Number(items.cost),
    netProfit: Number(items.revenue) - Number(items.cost) - Number(expenses.total || 0),
    low: Number(low),
    out: Number(out),
    inventoryValue: Number(inv.inventory_value || 0),
    expenses: Number(expenses.total || 0),
    debt: Number(debts.total || 0),
    customersCount,
    totalPaid,
    paymentBreakdown: paymentBreakdown.map(x => ({ method: x.method, amount: Number(x.amount || 0) })),
    daily,
    operations
  };
}

export async function topProducts(limit=10, from, to) {
  const args = [limit];
  let where = "WHERE s.status <> 'cancelled' AND si.item_type='product'";
  if (from) { args.push(from); where += ` AND s.created_at >= $${args.length}`; }
  if (to) { args.push(to); where += ` AND s.created_at < $${args.length}`; }
  const r = await query(`
    SELECT si.product_id, si.product_name,
      SUM(si.quantity-COALESCE((SELECT SUM(ri.quantity) FROM return_items ri WHERE ri.sale_item_id=si.id),0)) quantity,
      SUM(
        si.line_total * CASE WHEN s.subtotal > 0 THEN s.total / s.subtotal ELSE 1 END
        - COALESCE((
          SELECT SUM(COALESCE(ri.refund_total,
            ri.line_total * CASE WHEN s.subtotal > 0 THEN s.total / s.subtotal ELSE 1 END))
          FROM return_items ri WHERE ri.sale_item_id=si.id
        ),0)
      ) revenue
    FROM sale_items si
    JOIN sales s ON s.id=si.sale_id
    ${where}
    GROUP BY si.product_id, si.product_name
    ORDER BY quantity DESC
    LIMIT $1
  `, args);
  return r.rows;
}

export async function dailySales(from, to) {
  const args = [];
  const where = saleWhere(from, to, args);
  const r = await query(`
    SELECT DATE(s.created_at) AS sale_day,
      COUNT(*)::int AS count,
      COALESCE(SUM(s.total-COALESCE((SELECT SUM(r.total) FROM returns r WHERE r.sale_id=s.id),0)),0) AS total,
      COALESCE(SUM(s.paid),0) AS paid,
      COALESCE(SUM(GREATEST(s.total-s.paid-COALESCE((SELECT SUM(CASE WHEN r.refund_method IS NULL THEN r.total ELSE COALESCE(r.debt_reduction,0) END) FROM returns r WHERE r.sale_id=s.id),0),0)),0) AS debt,
      COALESCE(SUM((SELECT COALESCE(SUM(si.purchase_price*(si.quantity-COALESCE((SELECT SUM(ri.quantity) FROM return_items ri WHERE ri.sale_item_id=si.id),0))),0) FROM sale_items si WHERE si.sale_id=s.id AND si.item_type='product')),0) AS cost
    FROM sales s
    ${where}
    GROUP BY DATE(s.created_at)
    ORDER BY DATE(s.created_at) DESC
  `, args);
  return r.rows;
}

export async function expenseSummary(from, to) {
  const args = [];
  let where = "WHERE e.status='active'";
  if (from) { args.push(from); where += ` AND e.created_at >= $${args.length}`; }
  if (to) { args.push(to); where += ` AND e.created_at < $${args.length}`; }
  const r = await query(`
    SELECT COALESCE(NULLIF(TRIM(e.category),''),'غير مصنف') category,
      COUNT(*)::int count,
      COALESCE(SUM(e.amount),0) amount
    FROM expenses e ${where}
    GROUP BY COALESCE(NULLIF(TRIM(e.category),''),'غير مصنف')
    ORDER BY amount DESC
  `, args);
  return r.rows;
}

export async function debtorSummary(limit=10) {
  const r = await query(`
    SELECT c.id, c.name,
      GREATEST(
      COALESCE(SUM(CASE WHEN s.status <> 'cancelled' THEN GREATEST(
        s.total-s.paid-COALESCE((SELECT SUM(CASE WHEN r.refund_method IS NULL THEN r.total ELSE COALESCE(r.debt_reduction,0) END) FROM returns r WHERE r.sale_id=s.id),0),0
      ) ELSE 0 END),0)
      - COALESCE((SELECT SUM(cp.amount) FROM customer_payments cp WHERE cp.customer_id=c.id),0),
      0
    ) AS balance
    FROM customers c
    LEFT JOIN sales s ON s.customer_id=c.id
    WHERE c.active=true AND c.is_default=false
    GROUP BY c.id, c.name
    HAVING (
      COALESCE(SUM(CASE WHEN s.status <> 'cancelled' THEN GREATEST(s.total-s.paid-COALESCE((SELECT SUM(CASE WHEN r.refund_method IS NULL THEN r.total ELSE COALESCE(r.debt_reduction,0) END) FROM returns r WHERE r.sale_id=s.id),0),0) ELSE 0 END),0)
      - COALESCE((SELECT SUM(cp.amount) FROM customer_payments cp WHERE cp.customer_id=c.id),0)
    ) > 0
    ORDER BY balance DESC
    LIMIT $1
  `, [limit]);
  return r.rows;
}


export async function stagnantProducts({days,limit=50}={}) {
  const settingsRow=(await query(`
    SELECT
      stagnant_days,
      stagnant_min_profit_percent,
      stagnant_discount_first,
      stagnant_discount_second,
      stagnant_discount_third
    FROM store_settings
    WHERE id=1
  `)).rows[0]||{};

  const configuredDays=Number(settingsRow.stagnant_days||30);
  const safeDays=Math.min(
    Math.max(Number(days)||configuredDays,30),
    3650
  );

  const minProfitPercent=Math.min(
    Math.max(Number(settingsRow.stagnant_min_profit_percent??5),0),
    100
  );

  const discountFirst=Math.min(
    Math.max(Number(settingsRow.stagnant_discount_first??10),0),
    100
  );

  const discountSecond=Math.min(
    Math.max(Number(settingsRow.stagnant_discount_second??15),0),
    100
  );

  const discountThird=Math.min(
    Math.max(Number(settingsRow.stagnant_discount_third??20),0),
    100
  );

  const safeLimit=Math.min(
    Math.max(Number(limit)||50,1),
    200
  );

  const r=await query(`
    SELECT
      p.id,
      p.name,
      p.barcode,
      p.unit_id,
      u.name AS unit,
      p.current_stock,
      p.minimum_stock,
      p.purchase_price,
      p.sale_price,
      ls.last_sold_at,

      COALESCE(ls.sold_quantity,0) AS sold_quantity_since_last_return_check,

      CASE
        WHEN ls.last_sold_at IS NULL THEN NULL
        ELSE (CURRENT_DATE - ls.last_sold_at::date)
      END AS days_since_sale,

      CASE
        WHEN ls.last_sold_at IS NULL THEN ${discountThird}
        WHEN CURRENT_DATE - ls.last_sold_at::date >= ($1::int * 4)
          THEN ${discountThird}
        WHEN CURRENT_DATE - ls.last_sold_at::date >= ($1::int * 2)
          THEN ${discountSecond}
        ELSE ${discountFirst}
      END AS suggested_discount_percent

    FROM products p

    LEFT JOIN units u
      ON u.id=p.unit_id

    JOIN LATERAL (
      SELECT
        s.created_at AS last_sold_at,

        COALESCE(
          SUM(
            GREATEST(
              si.quantity -
              COALESCE((
                SELECT SUM(ri.quantity)
                FROM return_items ri
                WHERE ri.sale_item_id=si.id
              ),0),
              0
            )
          ),
          0
        ) AS sold_quantity

      FROM sales s

      JOIN sale_items si
        ON si.sale_id=s.id
       AND si.product_id=p.id
       AND si.item_type='product'

      WHERE s.status <> 'cancelled'

      GROUP BY s.id,s.created_at

      HAVING COALESCE(
        SUM(
          GREATEST(
            si.quantity -
            COALESCE((
              SELECT SUM(ri.quantity)
              FROM return_items ri
              WHERE ri.sale_item_id=si.id
            ),0),
            0
          )
        ),
        0
      ) > 0

      ORDER BY s.created_at DESC

      LIMIT 1
    ) ls ON true

    WHERE p.active=true
      AND p.current_stock > 0
      AND ls.last_sold_at IS NOT NULL
      AND CURRENT_DATE - ls.last_sold_at::date >= $1::int

    ORDER BY
      ls.last_sold_at ASC,
      p.name ASC

    LIMIT $2
  `,[safeDays,safeLimit]);

  return r.rows.map(x=>{
    const purchase=Number(x.purchase_price||0);
    const sale=Number(x.sale_price||0);

    const configuredPct=Number(
      x.suggested_discount_percent||discountFirst
    );

    const floor=purchase>0
      ? Number((purchase*(1+minProfitPercent/100)).toFixed(2))
      : 0;

    const calculatedSuggested=sale>0
      ? Number((sale*(1-configuredPct/100)).toFixed(2))
      : 0;

    const suggested=
      purchase>0
        ? Math.max(floor,calculatedSuggested)
        : Math.max(0,calculatedSuggested);

    const effectivePct=sale>0
      ? Number(
          Math.max(
            0,
            ((1-suggested/sale)*100)
          ).toFixed(1)
        )
      : 0;

    return {
      ...x,

      current_stock:Number(x.current_stock||0),
      minimum_stock:Number(x.minimum_stock||0),

      purchase_price:purchase,
      sale_price:sale,

      days_since_sale:Number(x.days_since_sale||0),

      suggested_discount_percent:effectivePct,

      suggested_sale_price:suggested,

      stock_value:Number(
        (
          Number(x.current_stock||0)*purchase
        ).toFixed(2)
      )
    };
  });
}