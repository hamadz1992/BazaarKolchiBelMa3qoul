import test from "node:test";
import assert from "node:assert/strict";
import { normalizeOfficeTaskInput, extractOpenAiResponseText } from "./server.mjs";

test("sync agent analysis tasks default to automatic completion class", () => {
  const task = normalizeOfficeTaskInput({ instruction: "راجع آخر أحداث المزامنة" });
  assert.equal(task.agent_id, "sync");
  assert.equal(task.task_type, "analysis");
  assert.equal(task.priority, "both");
});

test("sync agent sensitive tasks are explicitly approval-gated", () => {
  const task = normalizeOfficeTaskInput({
    instruction: "اقترح إعادة مزامنة الجهاز بعد التشخيص",
    taskType: "sensitive",
    priority: "operational"
  });
  assert.equal(task.task_type, "sensitive");
  assert.equal(task.priority, "operational");
});

test("sync agent rejects unknown task classifications", () => {
  assert.throws(
    () => normalizeOfficeTaskInput({ instruction: "اختبار تصنيف غير صالح", taskType: "execute" }),
    /invalid_task_type/
  );
});

test("OpenAI Responses API output text is extracted from output content", () => {
  assert.equal(extractOpenAiResponseText({
    output: [{ content: [{ type: "output_text", text: "تقرير المزامنة" }] }]
  }), "تقرير المزامنة");
  assert.equal(extractOpenAiResponseText({ output_text: "نتيجة جاهزة" }), "نتيجة جاهزة");
});
