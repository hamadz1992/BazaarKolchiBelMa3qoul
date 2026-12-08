import crypto from 'node:crypto';
import { pool } from './db.mjs';

// The snapshot owns the local PostgreSQL read cut. The coordinated worker
// supplies onSnapshotReady and keeps this session lock held while it drains and
// verifies the local outbox against the store-scoped Supabase Relay barrier.
// Without that callback, the returned relaySnapshot remains explicitly incomplete.
const MAX_ROWS_PER_DATASET = 20000;

async function readRows(client, label, sql, params = []) {
  const result = await client.query(sql, [...params, MAX_ROWS_PER_DATASET + 1]);
  if (result.rows.length > MAX_ROWS_PER_DATASET) {
    const error = new Error(`Bootstrap dataset exceeds the safe page limit: ${label}`);
    error.statusCode = 413;
    error.code = 'MOBILE_BOOTSTRAP_TOO_LARGE';
    throw error;
  }
  return result.rows;
}

export async function createMobileBootstrapSnapshot({ can, onSnapshotReady = null, requireBarrier = false, expectedLocalOutboxSequence = null }) {
  const client = await pool.connect();
  const snapshotId = crypto.randomUUID();
  let barrierLockAcquired = false;
  let barrierLockKey = null;
  try {
    // Migration 036 installs BEFORE-row triggers on every currently replicated
    // business table. Acquire the matching session lock before opening the
    // repeatable-read snapshot so prior writers finish and later writers wait.
    const barrierStatus = await client.query(
      "SELECT to_regprocedure('mobile_bootstrap_write_barrier()') IS NOT NULL AS enabled"
    );
    if (requireBarrier && !barrierStatus.rows[0]?.enabled) {
      const error = new Error('The local PostgreSQL bootstrap write barrier migration is not installed.');
      error.statusCode = 503;
      throw error;
    }
    if (requireBarrier) {
      const mappingStatus=await client.query(
        "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='sync_outbox' AND column_name='relay_sequence') AS enabled"
      );
      if(!mappingStatus.rows[0]?.enabled){
        const error=new Error('The local outbox-to-relay sequence mapping migration is not installed.');
        error.statusCode=503;
        throw error;
      }
    }
    if (barrierStatus.rows[0]?.enabled) {
      const preflightIdentity = await client.query(
        'SELECT store_id,last_sequence FROM store_sync_identity WHERE singleton=TRUE LIMIT 1'
      );
      const preflightStoreId = preflightIdentity.rows[0]?.store_id;
      if (!preflightStoreId) {
        const error = new Error('Store sync identity is not configured.');
        error.statusCode = 503;
        throw error;
      }
      barrierLockKey = `bazaar-mobile-bootstrap:${preflightStoreId}`;
      await client.query(
        'SELECT pg_advisory_lock(hashtextextended($1,0))',
        [barrierLockKey]
      );
      barrierLockAcquired = true;
    }

    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const identity = await client.query(
      'SELECT store_id,last_sequence FROM store_sync_identity WHERE singleton=TRUE LIMIT 1'
    );
    const storeId = identity.rows[0]?.store_id;
    if (expectedLocalOutboxSequence !== null &&
        String(identity.rows[0]?.last_sequence || '0') !== String(expectedLocalOutboxSequence)) {
      throw new Error('Local business writes occurred while draining pre-bootstrap relay events; retry the bootstrap cut.');
    }
    if (!storeId) {
      const error = new Error('Store sync identity is not configured.');
      error.statusCode = 503;
      throw error;
    }

    const createdAt = (await client.query('SELECT transaction_timestamp() AS created_at')).rows[0].created_at;
    const localOutbox = await client.query(
      'SELECT COALESCE(MAX(sequence),0)::bigint AS high_water FROM sync_outbox WHERE store_id=$1',
      [storeId]
    );
    const localOutboxHighWater=String(localOutbox.rows[0]?.high_water||'0');
    if (String(identity.rows[0]?.last_sequence||'0')!==localOutboxHighWater) {
      throw new Error('Local outbox sequence is not contiguous with the store identity high-water mark.');
    }

    const [
      products, customers, sales, saleItems, returns, returnItems,
      customerPayments, customerPaymentAllocations, inventoryMovements,
      expenses, categories, units
    ] = await Promise.all([
      can('products.view') ? readRows(client, 'products', `
        SELECT p.id,p.barcode,
          COALESCE((SELECT json_agg(code ORDER BY is_primary DESC,code)
            FROM (SELECT p.barcode AS code,true AS is_primary WHERE p.barcode IS NOT NULL
                  UNION ALL SELECT pb.barcode,false FROM product_barcodes pb WHERE pb.product_id=p.id) bc),'[]'::json) AS barcodes,
          p.name,p.category_id,c.name AS category,p.unit_id,u.name AS unit,
          p.purchase_price,p.sale_price,p.current_stock,p.minimum_stock,p.active,p.created_at,p.updated_at
        FROM products p
        LEFT JOIN categories c ON c.id=p.category_id
        LEFT JOIN units u ON u.id=p.unit_id
        ORDER BY p.id
        LIMIT $1
      `) : [],
      can('customers.view') ? readRows(client, 'customers', `
        SELECT id,name,phone,address,note,is_default,active,created_at,updated_at
        FROM customers ORDER BY id LIMIT $1
      `) : [],
      can('sales.view') ? readRows(client, 'sales', `
        SELECT s.*,
          COALESCE((SELECT MAX(sr.revision_no) FROM sale_revisions sr WHERE sr.sale_id=s.id),0) AS sync_revision_no,
          COALESCE((SELECT json_agg(p ORDER BY p.id) FROM payments p WHERE p.sale_id=s.id),'[]'::json) AS payments
        FROM sales s ORDER BY s.created_at,s.id LIMIT $1
      `) : [],
      can('sales.view') ? readRows(client, 'sale_items', `
        SELECT * FROM sale_items ORDER BY sale_id,id LIMIT $1
      `) : [],
      can('sales.view') ? readRows(client, 'returns', `
        SELECT * FROM returns ORDER BY id LIMIT $1
      `) : [],
      can('sales.view') ? readRows(client, 'return_items', `
        SELECT * FROM return_items ORDER BY return_id,id LIMIT $1
      `) : [],
      can('customers.view') ? readRows(client, 'customer_payments', `
        SELECT * FROM customer_payments ORDER BY created_at,id LIMIT $1
      `) : [],
      can('customers.view') ? readRows(client, 'customer_payment_allocations', `
        SELECT * FROM customer_payment_allocations ORDER BY customer_payment_id,sale_id LIMIT $1
      `) : [],
      can('inventory.view') ? readRows(client, 'inventory_movements', `
        SELECT sm.*,p.name AS product_name,p.barcode
        FROM stock_movements sm JOIN products p ON p.id=sm.product_id
        ORDER BY sm.created_at,sm.id LIMIT $1
      `) : [],
      can('expenses.view') ? readRows(client, 'expenses', `
        SELECT * FROM expenses ORDER BY created_at,id LIMIT $1
      `) : [],
      can('products.view') ? readRows(client, 'categories', `
        SELECT * FROM categories ORDER BY name,id LIMIT $1
      `) : [],
      can('products.view') ? readRows(client, 'units', `
        SELECT * FROM units ORDER BY name,id LIMIT $1
      `) : []
    ]);

    const allocationsByPayment = new Map();
    for (const allocation of customerPaymentAllocations) {
      const key = String(allocation.customer_payment_id);
      if (!allocationsByPayment.has(key)) allocationsByPayment.set(key, []);
      allocationsByPayment.get(key).push({
        saleId: allocation.sale_id,
        sale_id: allocation.sale_id,
        amount: Number(allocation.amount)
      });
    }
    for (const payment of customerPayments) {
      payment.allocations = allocationsByPayment.get(String(payment.id)) || [];
    }

    const itemsBySale = new Map();
    for (const item of saleItems) {
      const key = String(item.sale_id);
      if (!itemsBySale.has(key)) itemsBySale.set(key, []);
      itemsBySale.get(key).push({
        ...item,
        saleItemId: item.id,
        sale_item_id: item.id,
        productId: item.product_id,
        unitPrice: Number(item.unit_price || 0),
        purchasePrice: Number(item.purchase_price || 0),
        lineTotal: Number(item.line_total || 0)
      });
    }
    for (const sale of sales) sale.items = itemsBySale.get(String(sale.id)) || [];

    const itemsByReturn = new Map();
    for (const item of returnItems) {
      const key = String(item.return_id);
      if (!itemsByReturn.has(key)) itemsByReturn.set(key, []);
      itemsByReturn.get(key).push({
        ...item,
        saleItemId: item.sale_item_id,
        productId: item.product_id,
        unitPrice: Number(item.unit_price || 0),
        lineTotal: Number(item.line_total || 0),
        refundTotal: Number(item.refund_total || 0)
      });
    }
    for (const ret of returns) ret.items = itemsByReturn.get(String(ret.id)) || [];

    await client.query('COMMIT');
    let relaySnapshot = {
      version: 1,
      complete: false,
      storeId: String(storeId),
      snapshotId,
      createdAt: new Date(createdAt).toISOString(),
      reason: 'relay-barrier-not-established'
    };
    if (onSnapshotReady) {
      if (!barrierLockAcquired) throw new Error('The local write barrier was not acquired for coordinated bootstrap.');
      const completed = await onSnapshotReady({
        storeId:String(storeId),
        snapshotId,
        createdAt,
        localOutboxHighWater
      });
      if (!completed || completed.complete !== true ||
          String(completed.storeId)!==String(storeId) ||
          String(completed.snapshotId)!==String(snapshotId) ||
          !Number.isSafeInteger(completed.sequence) || completed.sequence<0) {
        throw new Error('Relay did not confirm a complete bootstrap boundary.');
      }
      relaySnapshot = completed;
    }
    return {
      snapshotId,
      serverTime: new Date(createdAt).toISOString(),
      since: null,
      products, customers, sales, saleItems, returns, returnItems,
      customerPayments, customerPaymentAllocations, inventoryMovements,
      expenses, categories, units,
      localOutboxHighWater,
      relaySnapshot,
      fullSyncRequired: false
    };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally {
    if (barrierLockAcquired && barrierLockKey) {
      try {
        await client.query(
          'SELECT pg_advisory_unlock(hashtextextended($1,0))',
          [barrierLockKey]
        );
      } catch (unlockError) {
        // A pooled session must never retain a session-level advisory lock.
        // Destroy the connection if PostgreSQL cannot confirm the unlock.
        client.release(true);
        throw unlockError;
      }
    }
    client.release();
  }
}
