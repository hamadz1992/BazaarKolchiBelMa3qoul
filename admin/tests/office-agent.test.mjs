import test from "node:test";
import assert from "node:assert/strict";
import { normalizeOfficeTaskInput, extractOpenAiResponseText, officeTaskCompletionStatus } from "../server.mjs";

test("sync monitor task input is bounded and always assigned to the sync agent", () => {
  assert.deepEqual(normalizeOfficeTaskInput({
    instruction: "حلل تأخر المزامنة في المتاجر",
    priority: "operational",
    agent_id: "security"
  }), {
    agent_id: "sync",
    title: "حلل تأخر المزامنة في المتاجر",
    instruction: "حلل تأخر المزامنة في المتاجر",
    priority: "operational",
    task_type: "analysis"
  });
});

test("sync monitor task validation rejects short, oversized, and invalid priority input", () => {
  assert.throws(() => normalizeOfficeTaskInput({ instruction: "ab" }), /invalid_task_instruction/);
  assert.throws(() => normalizeOfficeTaskInput({ instruction: "x".repeat(8001) }), /invalid_task_instruction/);
  assert.throws(() => normalizeOfficeTaskInput({ instruction: "تحليل المزامنة", priority: "critical" }), /invalid_task_priority/);
});

test("OpenAI Responses output parser supports output_text and nested content", () => {
  assert.equal(extractOpenAiResponseText({ output_text: "  تقرير جاهز  " }), "تقرير جاهز");
  assert.equal(extractOpenAiResponseText({ output: [{ content: [{ type: "output_text", text: "الملخص" }] }] }), "الملخص");
  assert.equal(extractOpenAiResponseText({ output: [] }), "");
});

test("analysis/report tasks complete automatically and sensitive tasks pause for approval", () => {
  assert.equal(officeTaskCompletionStatus("analysis"), "completed");
  assert.equal(officeTaskCompletionStatus("sensitive"), "pending_approval");
  assert.throws(() => officeTaskCompletionStatus("execute"), /invalid_task_type/);
});

test("sync monitor task input accepts only explicit sensitive classification", () => {
  const task = normalizeOfficeTaskInput({
    instruction: "راجع إجراءً حساساً بعد تشخيص المزامنة",
    taskType: "sensitive"
  });
  assert.equal(task.task_type, "sensitive");
});
