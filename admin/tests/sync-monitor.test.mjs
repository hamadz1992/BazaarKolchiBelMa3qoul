import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySyncTask,
  validateSyncTaskInput,
  sanitizeSyncSnapshots,
  extractOpenAIResponseText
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
