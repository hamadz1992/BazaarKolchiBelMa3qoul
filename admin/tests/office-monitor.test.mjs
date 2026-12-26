import assert from "node:assert/strict";
import { test } from "node:test";
import "../public/office-monitor.js";

const now = Date.parse("2026-12-26T12:00:00Z");
const hoursAgo = hours => new Date(now - hours * 3600000).toISOString();
const store = (id, hours, status = "active") => ({ store_id: id, display_name: id, status, metrics: { snapshotUpdatedAt: hours === null ? null : hoursAgo(hours) } });
const run = (stores, devices = []) => globalThis.PayZinaMonitor.evaluate(stores, devices, now);

test("fresh and archived stores raise no alert", () => {
  assert.deepEqual(run([store("a", 1), store("b", 500, "archived")]), []);
});

test("upload delay levels, critical first", () => {
  const alerts = run([store("warn", 24), store("crit", 72), store("never", null)]);
  assert.deepEqual(alerts.map(a => [a.store, a.level]), [["crit", "critical"], ["never", "critical"], ["warn", "warn"]]);
});

test("silent linked phone is reported only for its own store", () => {
  const alerts = run([store("a", 1), store("b", 1)], [
    { storeId: "b", status: "approved", lastSeenAt: hoursAgo(100) },
    { storeId: "a", status: "revoked", lastSeenAt: hoursAgo(100) }
  ]);
  assert.deepEqual(alerts.map(a => a.store), ["b"]);
});
