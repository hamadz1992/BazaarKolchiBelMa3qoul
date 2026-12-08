import { query, withTransaction } from './db.mjs';
import { createLocalSyncContext } from './sync-identity.mjs';
import { enqueueLocalSyncEventTx } from './sync-outbox-events.mjs';

async function enqueueCatalogEvent(client, context, kind, row, eventType) {
  return enqueueLocalSyncEventTx(client, context, {
    entityType: kind,
    entityId: row.id,
    eventType,
    payload: kind === 'category' ? { category: row } : { unit: row }
  });
}

export async function listCategories() {
  return (await query(`SELECT id,name,active FROM categories WHERE active=true ORDER BY name`)).rows;
}

export async function createCategory(name) {
  const context = await createLocalSyncContext();
  return withTransaction(async client => {
    const row = (await client.query(
      `INSERT INTO categories(name,active) VALUES($1,true) RETURNING id,name,active`,
      [String(name || '').trim()]
    )).rows[0];
    await enqueueCatalogEvent(client, context, 'category', row, 'category.created');
    return row;
  });
}

export async function updateCategory(id, name) {
  const context = await createLocalSyncContext();
  return withTransaction(async client => {
    const row = (await client.query(
      `UPDATE categories SET name=$1 WHERE id=$2 RETURNING id,name,active`,
      [String(name || '').trim(), id]
    )).rows[0];
    if (row) await enqueueCatalogEvent(client, context, 'category', row, 'category.updated');
    return row;
  });
}

export async function deleteCategory(id) {
  const context = await createLocalSyncContext();
  return withTransaction(async client => {
    const row = (await client.query(
      `UPDATE categories SET active=false WHERE id=$1 RETURNING id,name,active`, [id]
    )).rows[0];
    if (row) await enqueueCatalogEvent(client, context, 'category', row, 'category.deactivated');
    return row ? { id: row.id } : null;
  });
}

export async function listUnits() {
  return (await query(`SELECT id,name,symbol,active FROM units WHERE active=true ORDER BY name`)).rows;
}

export async function createUnit(name, symbol) {
  const context = await createLocalSyncContext();
  return withTransaction(async client => {
    const row = (await client.query(
      `INSERT INTO units(name,symbol,active) VALUES($1,$2,true) RETURNING id,name,symbol,active`,
      [String(name || '').trim(), symbol || null]
    )).rows[0];
    await enqueueCatalogEvent(client, context, 'unit', row, 'unit.created');
    return row;
  });
}

export async function updateUnit(id, name, symbol) {
  const context = await createLocalSyncContext();
  return withTransaction(async client => {
    const row = (await client.query(
      `UPDATE units SET name=$1,symbol=$2 WHERE id=$3 RETURNING id,name,symbol,active`,
      [String(name || '').trim(), symbol || null, id]
    )).rows[0];
    if (row) await enqueueCatalogEvent(client, context, 'unit', row, 'unit.updated');
    return row;
  });
}

export async function deleteUnit(id) {
  const context = await createLocalSyncContext();
  return withTransaction(async client => {
    const row = (await client.query(
      `UPDATE units SET active=false WHERE id=$1 RETURNING id,name,symbol,active`, [id]
    )).rows[0];
    if (row) await enqueueCatalogEvent(client, context, 'unit', row, 'unit.deactivated');
    return row ? { id: row.id } : null;
  });
}
