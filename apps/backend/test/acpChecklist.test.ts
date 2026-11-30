import { afterEach, describe, expect, it } from "vitest";
import { AcpRunner } from "../src/runner/acp/AcpRunner";
import { agentFor, collect, serviceConfig } from "./support/acpRunnerFixtures";

const runners: AcpRunner[] = [];

afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.dispose();
});

describe("ACP turn checklist", () => {
  it("maps plan entry statuses onto the three checklist statuses", async () => {
    const { adapter, workspace } = agentFor("basic", ["clear_plan"]);
    const runner = new AcpRunner(serviceConfig(), adapter);
    runners.push(runner);
    const events = await collect(
      runner.run({ runId: "run-1", sessionId: "session-1", workspacePath: workspace, prompt: "hi" })
    );

    const checklists = events.filter(
      (event) => event.type === "agent_activity" && event.activity.canonical?.kind === "plan_updated"
    );
    expect(checklists).toHaveLength(2);
    expect(checklists[1]).toMatchObject({ activity: { canonical: { kind: "plan_updated", steps: [] } } });
    expect(checklists[0]).toMatchObject({
      activity: {
        title: "Checklist updated",
        canonical: {
          steps: [
            { step: "Step one", status: "completed" },
            { step: "Step two", status: "in_progress" },
            { step: "Step three", status: "pending" }
          ]
        }
      }
    });
  });
});
