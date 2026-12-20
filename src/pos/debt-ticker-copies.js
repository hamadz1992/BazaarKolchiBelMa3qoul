// How many times the debtor list must be repeated so one copy is wider than the visible bar.
// Each item is assumed to need at least 150px. Pure function so it can be tested.
export function buildTickerCopies(customers, width) {
  if (!customers || customers.length === 0) return [];
  const needed = Math.max(8, Math.ceil((width || 1600) / 150) + 1);
  const repeat = Math.ceil(needed / customers.length);
  return Array.from({ length: repeat }, () => customers).flat();
}
