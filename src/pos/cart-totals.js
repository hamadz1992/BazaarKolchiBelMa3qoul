// Pure money calculations for the POS cart. No React and no I/O, so they can be tested directly.
// Behavior is identical to the calculations previously inline in POSView.jsx.

export function computeCartTotals({ cart, discountValue, paidValue }) {
  const total = cart.reduce((s, i) => s + Number(i.price) * i.quantity, 0);
  const discount = Math.max(0, Math.min(Number(discountValue) || 0, total));
  const netTotal = Math.max(0, total - discount);
  const paid = Math.max(0, Number(paidValue) || 0);
  const changeAmount = Math.max(0, paid - netTotal);
  const debtAmount = Math.max(0, netTotal - paid);
  return { total, discount, netTotal, paid, changeAmount, debtAmount };
}
