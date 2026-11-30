import { query } from './db.mjs';

// Rebuild quantity at the requested end-of-day by reversing all later stock movements.
// Product prices are current prices because the database does not version price changes.
export async function getStocktake(asOf) {
  const date = new Date(asOf);
  if (Number.isNaN(date.getTime())) {
    const error = new Error('تاريخ الجرد غير صحيح.');
    error.statusCode = 400;
    throw error;
  }
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  const result = await query(`
    SELECT p.id, p.name, COALESCE(u.symbol,u.name,'') AS unit,
           p.purchase_price, p.sale_price,
           GREATEST(0, p.current_stock - COALESCE(later.quantity,0)) AS stock,
           p.created_at
    FROM products p
    LEFT JOIN units u ON u.id=p.unit_id
    LEFT JOIN LATERAL (
      SELECT SUM(sm.quantity) AS quantity
      FROM stock_movements sm
      WHERE sm.product_id=p.id AND sm.created_at > $1
    ) later ON TRUE
    WHERE p.active=TRUE AND p.created_at <= $1
    ORDER BY p.name ASC
  `, [end.toISOString()]);
  return result.rows
    .map(row => ({
      id: row.id,
      name: row.name,
      unit: row.unit || '',
      quantity: Number(row.stock || 0),
      purchasePrice: Number(row.purchase_price || 0),
      salePrice: Number(row.sale_price || 0),
    }))
    .filter(row => row.quantity > 0);
}
