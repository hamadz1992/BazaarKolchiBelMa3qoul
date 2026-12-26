import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeSnapshot } from "../reports.mjs";

test("periods use Algiers days, skip cancelled sales and subtract returns", () => {
  const summary = summarizeSnapshot({
    sales: [
      { id: "a", status: "completed", total: "100", created_at: "2026-12-25T23:30:00Z" }, // 26th in Algiers
      { id: "b", status: "cancelled", total: "999", created_at: "2026-12-26T10:00:00Z" },
      { id: "c", status: "completed", total: "50", created_at: "2026-12-22T10:00:00Z" },
      { id: "d", status: "completed", total: "20", created_at: "2026-12-02T10:00:00Z" },
      { id: "e", status: "completed", total: "7", created_at: "2026-11-02T10:00:00Z" }
    ],
    returns: [{ sale_id: "a", total: "10", created_at: "2026-12-26T09:00:00Z" }],
    debtors: [{ balance: 30 }, { balance: 0 }, { balance: "5.5" }]
  }, new Date("2026-12-26T12:00:00Z"));
  assert.deepEqual(summary, { today: 90, week: 140, month: 160, debtTotal: 35.5, debtors: 2 });
});
