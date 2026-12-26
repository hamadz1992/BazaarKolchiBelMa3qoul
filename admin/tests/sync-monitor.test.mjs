import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySyncTask,
  validateSyncTaskInput,
  sanitizeSyncSnapshots,
  extractOpenAIResponseText,
  analyzeSyncSnapshot
} from "../sync-monitor.mjs";

test("classifies analysis tasks for automatic completion", () => {
  assert.equal(classifySyncTask("حلّل تأخر المزامنة بين المتاجر"), "analysis");
  assert.equal(classifySyncTask("أعد إرسال الأحداث المتوقفة"), "sensitive_action");
  assert.equal(classifySyncTask("restart the sync worker"), "sensitive_action");
  assert.equal(classifySyncTask("مزامنة الآن"), "sensitive_action");
});

test("validates that only Sync Monitor tasks are accepted", () => {
  assert.equal(validateSyncTaskInput({agentId:"sync",taskText:"حلل الاتصالات",priority:"operational"}).ok, true);
  assert.equal(validateSyncTaskInput({agentId:"cfo",taskText:"حلل",priority:"both"}).ok, false);
  assert.equal(validateSyncTaskInput({agentId:"sync",taskText:"",priority:"both"}).ok, false);
  assert.equal(validateSyncTaskInput({agentId:"sync",taskText:"حلل",priority:"urgent"}).ok, false);
});

test("sanitizes snapshots and excludes device/entity identifiers", () => {
  const safe = sanitizeSyncSnapshots(
    [{display_name:"Store A",status:"active",devicesCount:2,activeDevicesCount:1,installation_id:"secret-installation",metrics:{snapshotVersion:4}}],
    {devices:[{storeName:"Store A",deviceId:"private-device",platform:"windows",status:"active"}],
      recentSyncEvents:[{storeName:"Store A",eventType:"upsert",entityId:"private-entity",receivedAt:"2026-01-01T00:00:00Z"}]}
  );
  assert.equal(safe.stores[0].name, "Store A");
  assert.equal("installation_id" in safe.stores[0], false);
  assert.equal("deviceId" in safe.devices[0], false);
  assert.equal("entityId" in safe.recentSyncEvents[0], false);
});

test("extracts OpenAI Responses API text output", () => {
  assert.equal(extractOpenAIResponseText({output_text:"  تقرير جاهز  "}), "تقرير جاهز");
  assert.equal(extractOpenAIResponseText({output:[{content:[{type:"output_text",text:"جزء أول"}]}]}), "جزء أول");
  assert.equal(extractOpenAIResponseText({output:[]}), "");
});

test("analyzes sync snapshots locally without a paid model", () => {
  const report = analyzeSyncSnapshot(
    {task_text:"افحص اتصال المتجر"},
    {generatedAt:"2026-12-26T10:00:00.000Z",stores:[
      {name:"بزار كل شيء بالمعقول",status:"active",snapshot:{updatedAt:"2026-12-25T00:00:00.000Z"}},
      {name:"متجر غير نشط",status:"paused",snapshot:{updatedAt:"2026-12-26T09:00:00.000Z"}}
    ],devices:[],recentSyncEvents:[]},
    "2026-12-26T12:00:00.000Z"
  );
  assert.match(report,/تقرير محلي مجاني/);
  assert.match(report,/بزار كل شيء بالمعقول/);
  assert.match(report,/متجر غير نشط/);
  assert.match(report,/لا يمكن استنتاج حالة جهاز غير متصل/);
});
