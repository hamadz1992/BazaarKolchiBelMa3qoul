import { withTransaction } from './db.mjs';
import { createProduct, updateProduct, deleteProduct } from './products.mjs';
import { createCustomer, updateCustomer, addCustomerPayment } from './customers.mjs';
import { createSale } from './sales.mjs';
import { createReturn } from './returns.mjs';
import { adjustStock } from './inventory.mjs';
import { createExpense, deleteExpense } from './expenses.mjs';
import { toggleFavorite } from './favorites.mjs';

export const SHORTAGE_NOTE = 'تسوية عجز بسبب بيعة من الهاتف';

export function isValidZakatDateOnly(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value + 'T00:00:00Z')) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0,10) === value;
}

// A synced sale already happened in the shop, so the recorded stock is what is
// wrong. Top it up (same transaction, visible in stock movements) before the
// sale is saved. Sales made on the PC never pass through here.
async function coverPhoneSaleShortage(items, userId, client, { allowInactiveProducts = false } = {}) {
  const wanted = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.itemType === 'direct_amount' || item?.isDirectAmount === true) continue;
    const productId = item?.productId || item?.id;
    const quantity = Number(item?.quantity);
    if (!productId || !Number.isFinite(quantity) || quantity <= 0) continue;
    wanted.set(productId, (wanted.get(productId) || 0) + quantity);
  }
  for (const [productId, quantity] of wanted) {
    const row = (await client.query(
      `SELECT GREATEST($2::numeric - current_stock, 0) AS shortage FROM products WHERE id=$1 ${allowInactiveProducts ? '' : 'AND active=true'} FOR UPDATE`,
      [productId, Number(quantity.toFixed(6))]
    )).rows[0];
    if (Number(row?.shortage) > 0) {
      await adjustStock(productId, row.shortage, 'ADJUSTMENT_IN', SHORTAGE_NOTE, userId, client);
    }
  }
}

export const SYNC_PERMISSIONS = {
  product: 'products.create',
  product_update: 'products.update',
  product_delete: 'products.delete',
  sale: 'sales.create',
  customer: 'customers.create',
  customer_update: 'customers.update',
  customer_payment: 'customers.payment',
  return: 'sales.return',
  inventory_adjustment: 'inventory.adjust',
  expense: 'expenses.create',
  expense_delete: 'expenses.delete',
  favorite: 'products.view',
  supplier: 'expenses.create',
  supplier_debt: 'expenses.create',
  supplier_payment: 'expenses.create',
  settings_update: 'settings.manage',
};

export const SUPPORTED_SYNC_TYPES = Object.keys(SYNC_PERMISSIONS);

export async function applySyncOperation({ deviceId, operationId, entityType, payload, userId }) {
  if (!deviceId) throw Object.assign(new Error('deviceId مفقود.'), { statusCode: 400 });
  if (!operationId) throw Object.assign(new Error('operationId مفقود.'), { statusCode: 400 });
  if (!entityType) throw Object.assign(new Error('entityType مفقود.'), { statusCode: 400 });
  if (!SUPPORTED_SYNC_TYPES.includes(entityType)) throw Object.assign(new Error('نوع مزامنة غير مدعوم.'), { statusCode: 400 });

  return withTransaction(async client => {
    // Serialize this exact operation key in PostgreSQL. The advisory lock is
    // transaction-scoped, so concurrent retries cannot both pass the lookup.
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, [`${deviceId}:${operationId}`]);

    const existing = await client.query(
      `SELECT status,entity_id,result FROM sync_events WHERE device_id=$1 AND operation_id=$2 FOR UPDATE`,
      [deviceId, operationId]
    );
    if (existing.rows[0]) {
      const row = existing.rows[0];
      return {
        ok: true,
        data: {
          applied: false,
          duplicate: true,
          entityId: row.entity_id || null,
          entity: row.result || null,
        },
      };
    }

    // This row is intentionally uncommitted until the business operation and
    // its result have both succeeded. A failed transaction removes it too.
    await client.query(
      `INSERT INTO sync_events(device_id,operation_id,entity_type,payload,status,user_id) VALUES($1,$2,$3,$4,'processing',$5)`,
      [deviceId, operationId, entityType, JSON.stringify(payload || {}), userId]
    );

    let data = payload || {};
    if (entityType === 'product') {
      // A relay create may arrive after the same product ID was already
      // materialized locally (for example by an earlier snapshot). Treat the
      // stable entity ID as an upsert key instead of failing on products_pkey.
      const existingProduct = payload?.id
        ? await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE', [payload.id])
        : { rows: [] };
      data = existingProduct.rows[0]
        ? await updateProduct(payload.id, payload || {}, userId, client)
        : await createProduct(payload || {}, userId, client);
    }
    else if (entityType === 'customer') data = await createCustomer(payload || {}, client);
    else if (entityType === 'product_update') data = await updateProduct(payload.id, payload, userId, client);
    else if (entityType === 'product_delete') {
      const existingProduct = await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE', [payload.id]);
      data = existingProduct.rows[0]
        ? await deleteProduct(payload.id, userId, client)
        : { ok: true, deleted: 'already_absent' };
    }
    else if (entityType === 'customer_update') data = await updateCustomer(payload.id, payload, userId, client);
    else if (entityType === 'sale') {
      const { invoiceNumber: _ignoredInvoiceNumber, ...salePayload } = payload || {};
      await coverPhoneSaleShortage(salePayload.items, userId, client, { allowInactiveProducts: true });
      data = await createSale({ ...salePayload, userId }, client, { allowInactiveProducts: true });
    } else if (entityType === 'customer_payment') {
      data = await addCustomerPayment(payload.customerId, payload.amount, payload.note, userId, client, payload.paymentId || null);
    } else if (entityType === 'return') {
      data = await createReturn(payload.saleId, payload.items, payload.reason, userId, client, payload.returnId || null, payload.refundMethod);
    } else if (entityType === 'inventory_adjustment') {
      data = await adjustStock(payload.productId, payload.quantity, payload.type, payload.note, userId, client);
    } else if (entityType === 'expense') {
      data = await createExpense(payload || {}, userId, client, { id: payload?.expenseId, createdAt: payload?.createdAt });
    } else if (entityType === 'expense_delete') {
      data = await deleteExpense(payload?.id, userId, client);
    } else if (entityType === 'supplier') {
      const result = await client.query(
        `INSERT INTO suppliers(id,name,phone,active,created_by)
         VALUES(COALESCE($1::uuid,gen_random_uuid()),$2,$3,true,$4)
         ON CONFLICT(id) DO NOTHING RETURNING *`,
        [payload.id || null, String(payload.name || '').trim(), payload.phone || null, userId]
      );
      data = result.rows[0] || (await client.query('SELECT * FROM suppliers WHERE id=$1',[payload.id])).rows[0];
    } else if (entityType === 'supplier_debt') {
      const supplier = (await client.query('SELECT id FROM suppliers WHERE id=$1 AND active=true FOR UPDATE',[payload.supplierId])).rows[0];
      if (!supplier) throw Object.assign(new Error('المورد غير موجود.'),{statusCode:404});
      const result = await client.query(
        `INSERT INTO supplier_debts(id,supplier_id,amount,note,user_id)
         VALUES(COALESCE($1::uuid,gen_random_uuid()),$2,$3,$4,$5)
         ON CONFLICT(id) DO NOTHING RETURNING *`,
        [payload.id || null,payload.supplierId,Number(payload.amount),payload.note || null,userId]
      );
      data = result.rows[0] || (await client.query('SELECT * FROM supplier_debts WHERE id=$1',[payload.id])).rows[0];
    } else if (entityType === 'supplier_payment') {
      const supplier = (await client.query('SELECT id FROM suppliers WHERE id=$1 AND active=true FOR UPDATE',[payload.supplierId])).rows[0];
      if (!supplier) throw Object.assign(new Error('المورد غير موجود.'),{statusCode:404});
      const amount = Number(payload.amount);
      const balance = (await client.query(`
        SELECT COALESCE((SELECT SUM(amount) FROM supplier_debts WHERE supplier_id=$1 AND status='active'),0)
             - COALESCE((SELECT SUM(amount) FROM supplier_payments WHERE supplier_id=$1 AND status='active'),0) AS balance
      `,[payload.supplierId])).rows[0]?.balance;
      if (amount > Number(balance || 0) + 0.0001) throw Object.assign(new Error('قيمة التسديد أكبر من الدين المتبقي.'),{statusCode:400});
      const result = await client.query(
        `INSERT INTO supplier_payments(id,supplier_id,amount,note,user_id)
         VALUES(COALESCE($1::uuid,gen_random_uuid()),$2,$3,$4,$5)
         ON CONFLICT(id) DO NOTHING RETURNING *`,
        [payload.id || null,payload.supplierId,amount,payload.note || null,userId]
      );
      data = result.rows[0] || (await client.query('SELECT * FROM supplier_payments WHERE id=$1',[payload.id])).rows[0];
    } else if (entityType === 'settings_update') {
      if (payload.section === 'store') {
        const store = payload.store || {};
        const result = await client.query(
          `UPDATE store_settings
           SET store_name=$1, phone=$2, address=$3, currency=$4, invoice_footer=$5, updated_at=now()
           WHERE id=1 RETURNING *`,
          [store.shopName, store.phone, store.address, store.currency, store.invoiceFooter]
        );
        if (!result.rows[0]) throw Object.assign(new Error('إعدادات المحل غير مهيأة محلياً.'), { statusCode: 503 });
        data = { section: 'store', store: result.rows[0] };
      } else if (payload.section === 'zakat') {
        const zakat = payload.zakat || {};
        const nisab = Number(zakat.nisab), rate = Number(zakat.rate), hawlDays = Number(zakat.hawlDays);
        const startDate = typeof zakat.startDate === 'string' ? zakat.startDate.trim() : '';
        const validDate = !startDate || isValidZakatDateOnly(startDate);
        if (!Number.isFinite(nisab) || nisab <= 0 || nisab > 100000000000 ||
            !Number.isFinite(rate) || rate <= 0 || rate > 10 ||
            !Number.isInteger(hawlDays) || hawlDays < 300 || hawlDays > 400 || !validDate) {
          throw Object.assign(new Error('قيم إعدادات الزكاة غير صالحة.'), { statusCode: 400 });
        }
        const result = await client.query(
          `UPDATE store_settings SET zakat_nisab=$1, zakat_rate=$2, zakat_hawl_days=$3,
             zakat_start_date=$4, updated_at=now() WHERE id=1
           RETURNING zakat_nisab,zakat_rate,zakat_hawl_days,zakat_start_date`,
          [nisab, rate, hawlDays, startDate || null]
        );
        if (!result.rows[0]) throw Object.assign(new Error('إعدادات المحل غير مهيأة محلياً.'), { statusCode: 503 });
        data = { section: 'zakat', zakat: {
          nisab: Number(result.rows[0].zakat_nisab), rate: Number(result.rows[0].zakat_rate),
          hawlDays: Number(result.rows[0].zakat_hawl_days),
          startDate: result.rows[0].zakat_start_date ? String(result.rows[0].zakat_start_date).slice(0,10) : ''
        }};
      } else if (payload.section === 'stagnant') {
        const stagnant = payload.stagnant || {};
        const bounded = (value, min, max) => {
          const number = Number(value);
          if (!Number.isFinite(number) || number < min || number > max) {
            throw Object.assign(new Error('قيم إعدادات المخزون الراكد غير صالحة.'), { statusCode: 400 });
          }
          return number;
        };
        const days = Math.round(bounded(stagnant.days, 30, 3650));
        const minProfitPercent = bounded(stagnant.minProfitPercent, 0, 100);
        const discountFirst = bounded(stagnant.discountFirst, 0, 100);
        const discountSecond = bounded(stagnant.discountSecond, 0, 100);
        const discountThird = bounded(stagnant.discountThird, 0, 100);
        const result = await client.query(
          `UPDATE store_settings
           SET stagnant_days=$1, stagnant_min_profit_percent=$2, stagnant_discount_first=$3,
               stagnant_discount_second=$4, stagnant_discount_third=$5, updated_at=now()
           WHERE id=1 RETURNING *`,
          [days, minProfitPercent, discountFirst, discountSecond, discountThird]
        );
        if (!result.rows[0]) throw Object.assign(new Error('إعدادات المحل غير مهيأة محلياً.'), { statusCode: 503 });
        data = { section: 'stagnant', stagnant: {
          days: Number(result.rows[0].stagnant_days),
          minProfitPercent: Number(result.rows[0].stagnant_min_profit_percent),
          discountFirst: Number(result.rows[0].stagnant_discount_first),
          discountSecond: Number(result.rows[0].stagnant_discount_second),
          discountThird: Number(result.rows[0].stagnant_discount_third)
        }};
      } else {
        throw Object.assign(new Error('قسم إعدادات المزامنة غير مدعوم.'), { statusCode: 400 });
      }
    } else if (entityType === 'favorite') {
      data = await toggleFavorite(userId, payload.productId, client);
    }

    const entityId = data?.id ? String(data.id) : null;
    await client.query(
      `UPDATE sync_events SET status='applied',entity_id=$3,result=$4,applied_at=now() WHERE device_id=$1 AND operation_id=$2`,
      [deviceId, operationId, entityId, JSON.stringify(data ?? null)]
    );

    return { ok: true, data: { applied: true, entity: data, entityId } };
  });
}
