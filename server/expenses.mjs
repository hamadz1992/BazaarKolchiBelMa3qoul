import { query, withTransaction, withOptionalTransaction } from './db.mjs';
import { logAuditTx } from './audit.mjs';
export async function listExpenses(from=null,to=null){const args=[];let where="WHERE status='active'";if(from){args.push(from);where+=` AND created_at >= $${args.length}`;}if(to){args.push(to);where+=` AND created_at < $${args.length}`;}const r=await query(`SELECT * FROM expenses ${where} ORDER BY created_at DESC`,args);return r.rows;}

export async function createExpense(data, userId, client = null, syncContext = null) {
  const work = async c => {
    const value = Number(data.amount || 0);

    if (!Number.isFinite(value) || value <= 0) {
      throw Object.assign(new Error('مبلغ المصروف غير صالح.'), { statusCode: 400 });
    }

    const r = await c.query(
      `INSERT INTO expenses(amount, category, note, user_id)
       VALUES($1, $2, $3, $4) RETURNING *`,
      [value, data.category || 'عام', data.note || null, userId]
    );

    const expense = r.rows[0];

    if (syncContext && syncContext.suppressOutbox !== true) {
      const deviceId = String(syncContext.deviceId || '').trim();
      const operationId = String(syncContext.operationId || '').trim();

      if (!deviceId || !operationId) {
        throw new Error('Invalid local sync context for expense.');
      }

      await c.query(
        `SELECT * FROM enqueue_sync_outbox(
          $1, $2, 'expense', $3, 'expense.created',
          $4::jsonb, $5, NULL
        )`,
        [
          deviceId,
          operationId,
          String(expense.id),
          JSON.stringify({ expense }),
          syncContext.userId || userId || null
        ]
      );
    }

    return expense;
  };

  return withOptionalTransaction(client, work);
}

export async function deleteExpense(id, userId, syncContext = null) {
  return withTransaction(async c => {
    const r = await c.query(
      `SELECT * FROM expenses WHERE id = $1 FOR UPDATE`,
      [id]
    );

    const existing = r.rows[0];

    if (!existing) {
      const e = new Error('المصروف غير موجود.');
      e.statusCode = 404;
      throw e;
    }

    if (existing.status === 'cancelled') {
      return { ok: true, alreadyCancelled: true };
    }

    const updated = (await c.query(
      `UPDATE expenses
       SET status = 'cancelled',
           cancelled_at = now(),
           updated_at = now(),
           cancelled_by = $2,
           cancel_reason = $3
       WHERE id = $1
       RETURNING *`,
      [id, userId, 'إلغاء مصروف']
    )).rows[0];

    await logAuditTx(c, {
      userId,
      action: 'EXPENSE_CANCELLED',
      entityType: 'expense',
      entityId: id,
      payload: {
        amount: existing.amount,
        category: existing.category,
        reason: 'إلغاء مصروف'
      }
    });

    if (syncContext && syncContext.suppressOutbox !== true) {
      const deviceId = String(syncContext.deviceId || '').trim();
      const operationId = String(syncContext.operationId || '').trim();

      if (!deviceId || !operationId) {
        throw new Error('Invalid local sync context for expense cancellation.');
      }

      await c.query(
        `SELECT * FROM enqueue_sync_outbox(
          $1, $2, 'expense', $3, 'expense.cancelled',
          $4::jsonb, $5, NULL
        )`,
        [
          deviceId,
          operationId,
          String(id),
          JSON.stringify({ expense: updated }),
          syncContext.userId || userId || null
        ]
      );
    }

    return { ok: true };
  });
}
