import test from "node:test";
import assert from "node:assert/strict";
import { MANAGER_AGENTS, validateManagerReport } from "../manager-office.mjs";

test("defines exactly the four requested agents and their scopes", () => {
  assert.deepEqual(Object.keys(MANAGER_AGENTS), ["bazaar_sync", "store_dev_sync", "security", "issue_detection"]);
  assert.match(MANAGER_AGENTS.bazaar_sync.scope, /بزار كل شيء بالمعقول/);
  assert.match(MANAGER_AGENTS.store_dev_sync.scope, /بزار كل شيء بالمعقول/);
});

test("validates scoped reports and stable duplicate fingerprints", () => {
  const input = {agentId:"bazaar_sync",source:"بزار كل شيء بالمعقول",title:"توقف الرفع",details:"لم يصل رفع جديد",suggestion:"فحص الاتصال",severity:"critical",category:"sync"};
  const first = validateManagerReport(input);
  const second = validateManagerReport(input);
  assert.equal(first.ok, true);
  assert.equal(first.value.fingerprint, second.value.fingerprint);
  assert.equal(validateManagerReport({...input,source:"متجر آخر"}).ok, false);
  assert.equal(validateManagerReport({...input,agentId:"unknown"}).ok, false);
  assert.equal(validateManagerReport({...input,severity:"urgent"}).ok, false);
});
