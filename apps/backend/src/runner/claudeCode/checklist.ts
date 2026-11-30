import type { AgentRunnerEvent, CanonicalPlanStepStatus, RunnerMetadata } from "../AgentRunner";
import { checklistStatus } from "../shared/checklistStatus";
import { CHECKLIST_UPDATED_TITLE, checklistSteps, countedChecklistSteps, type CountedChecklist } from "../shared/checklistSteps";
import { arrayValue, objectValue, stringValue } from "../shared/jsonValues";
import { CLAUDE_CODE_CHECKLIST_TOOL_USE_NAME } from "./agentTools";
import { claudeCodeChecklistEntries } from "./checklistTool";
import { runnerMetadataFromMessage } from "./messageMapper";

interface ClaudeCodeTask {
  subject: string;
  status: CanonicalPlanStepStatus;
}

type PendingTaskCall =
  | { tool: "TaskCreate"; subject: string }
  | { tool: "TaskUpdate"; taskId: string; subject?: string; status?: CanonicalPlanStepStatus | "deleted" };

/**
 * The turn checklist of one Claude Code child.
 *
 * The agent normally writes it with AgentRoom's `update_checklist` tool
 * (`checklistTool.ts`), whose every call carries the whole list, so the call's
 * input maps straight to a canonical `plan_updated`.
 *
 * An operator who sets `CLAUDE_CODE_ENABLE_TODO_TOOLS` also gives the agent the
 * CLI's own task list, written through `TaskCreate` and `TaskUpdate`, and an
 * older CLI may offer `TodoWrite` instead. The mirror keeps all acknowledged
 * tasks and emits their count and a bounded checklist after each change.
 *
 * A create or update applies when its result arrives, since only the result
 * of a `TaskCreate` carries the new id. An update for an id this mirror never
 * saw is ignored. A subagent writes to the same CLI list, but its calls (on
 * messages that carry `parent_tool_use_id`) never reach this mirror, so its
 * tasks do not replace the main agent's checklist.
 *
 * Tasks outlive a turn in the CLI. When a turn ends, finished tasks leave the
 * mirror, so the next turn's checklist carries over only unfinished work.
 */
export class ClaudeCodeChecklist {
  private readonly tasks = new Map<string, ClaudeCodeTask>();
  private readonly pending = new Map<string, PendingTaskCall>();

  observe(message: unknown): AgentRunnerEvent[] {
    const object = objectValue(message);
    if (!object || stringValue(object.parent_tool_use_id)) return [];
    const type = stringValue(object.type);
    const runner = runnerMetadataFromMessage(object);
    if (type !== "assistant" && type !== "user") return [];
    const blocks = arrayValue(objectValue(object.message)?.content).flatMap((block) => {
      const value = objectValue(block);
      return value ? [value] : [];
    });
    if (type === "assistant") return blocks.flatMap((block) => this.toolUse(block, runner));
    return blocks.flatMap((block) => this.toolResult(block, object.tool_use_result, runner));
  }

  private toolUse(block: Record<string, unknown>, runner: RunnerMetadata): AgentRunnerEvent[] {
    if (stringValue(block.type) !== "tool_use") return [];
    const name = stringValue(block.name);
    const id = stringValue(block.id);
    const input = objectValue(block.input) ?? {};
    if (name === CLAUDE_CODE_CHECKLIST_TOOL_USE_NAME) {
      // A call with no `steps` array gets an error from the handler and leaves the checklist alone.
      const entries = claudeCodeChecklistEntries(input);
      return entries ? [checklistEvent(countedChecklistSteps("claudeCode", entries, ["step"]), runner)] : [];
    }
    if (name === "TodoWrite") {
      return [checklistEvent(countedChecklistSteps("claudeCode", arrayValue(input.todos), ["content"]), runner)];
    }
    if (!id) return [];
    if (name === "TaskCreate") {
      const subject = stringValue(input.subject);
      if (subject) this.pending.set(id, { tool: "TaskCreate", subject });
    } else if (name === "TaskUpdate") {
      const taskId = stringValue(input.taskId);
      const rawStatus = stringValue(input.status);
      const subject = stringValue(input.subject);
      if (taskId) {
        this.pending.set(id, {
          tool: "TaskUpdate",
          taskId,
          ...(subject ? { subject } : {}),
          ...(rawStatus ? { status: rawStatus === "deleted" ? "deleted" : checklistStatus("claudeCode", rawStatus) } : {})
        });
      }
    }
    return [];
  }

  private toolResult(block: Record<string, unknown>, structured: unknown, runner: RunnerMetadata): AgentRunnerEvent[] {
    if (stringValue(block.type) !== "tool_result") return [];
    const id = stringValue(block.tool_use_id);
    const call = id ? this.pending.get(id) : undefined;
    if (!id || !call) return [];
    this.pending.delete(id);
    if (block.is_error === true) return [];
    const result = objectValue(structured);
    if (call.tool === "TaskCreate") {
      const taskId = stringValue(objectValue(result?.task)?.id);
      if (!taskId) return [];
      this.tasks.set(taskId, { subject: call.subject, status: "pending" });
    } else {
      const task = this.tasks.get(call.taskId);
      if (!task || result?.success === false) return [];
      if (call.status === "deleted") this.tasks.delete(call.taskId);
      else this.tasks.set(call.taskId, { subject: call.subject ?? task.subject, status: call.status ?? task.status });
    }
    const steps = checklistSteps("claudeCode", this.tasks.values(), ["subject"]);
    return [checklistEvent({ steps, count: this.tasks.size }, runner)];
  }

  /** Clone only acknowledged, unfinished tasks when the replacement child confirms the native id. */
  forResumedChild(): ClaudeCodeChecklist {
    const resumed = new ClaudeCodeChecklist();
    for (const [id, task] of this.tasks) {
      if (task.status !== "completed") resumed.tasks.set(id, task);
    }
    return resumed;
  }

  /** Called by the runner when it settles or interrupts the owning AgentRoom turn. */
  turnEnded(): void {
    this.pending.clear();
    for (const [id, task] of this.tasks) {
      if (task.status === "completed") this.tasks.delete(id);
    }
  }
}

function checklistEvent({ steps, count }: CountedChecklist, runner: RunnerMetadata): AgentRunnerEvent {
  return {
    type: "agent_activity",
    activity: {
      kind: "claude_code_checklist_updated",
      title: CHECKLIST_UPDATED_TITLE,
      content: { count },
      canonical: { kind: "plan_updated", steps },
      runner
    }
  };
}
