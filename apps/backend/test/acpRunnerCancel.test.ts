import { afterEach, describe, expect, it } from "vitest";
import type { AgentRunnerEvent } from "../src/runner/AgentRunner";
import { AcpRunner } from "../src/runner/acp/AcpRunner";
import { agentFor, assistantText, collect, serviceConfig, stream, waitForCanonical } from "./support/acpRunnerFixtures";

const runners: AcpRunner[] = [];
function track(runner: AcpRunner): AcpRunner {
  runners.push(runner);
  return runner;
}

afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.dispose();
});

const failureOf = (events: AgentRunnerEvent[]): string | undefined =>
  events.find((event): event is AgentRunnerEvent & { type: "run_failed" } => event.type === "run_failed")?.error;

describe("AcpRunner cancel", () => {
  it("settles a cancelled turn through the protocol", async () => {
    const { adapter, workspace } = agentFor("never_answers");
    const runner = track(new AcpRunner(serviceConfig(), adapter));
    const { events, done } = stream(
      runner.run({ runId: "run-7", sessionId: "session-7", workspacePath: workspace, prompt: "hi" })
    );
    // Cancel once the prompt is in flight. A fixed sleep is not enough: on a Mac
    // that checks each new executable on its first launch, the spawn alone can
    // take longer than 300 ms.
    await waitForCanonical(events, "session_started");
    await runner.cancel("run-7");
    await done;
    expect(failureOf(events)).toMatch(/cancelled/i);
  });

  it("honors a cancel made before the caller reads the run", async () => {
    // The session service awaits a Git snapshot before it reads the first event,
    // and a person's cancel can land in that gap.
    const { adapter, workspace } = agentFor("basic");
    const runner = track(new AcpRunner(serviceConfig(), adapter));
    const run = runner.run({ runId: "run-unread", sessionId: "session-unread", workspacePath: workspace, prompt: "hi" });
    const cancelled = runner.cancel("run-unread");
    const events = await collect(run);
    await cancelled;

    expect(failureOf(events)).toMatch(/cancelled/i);
    expect(assistantText(events)).toBe("");
  });

  it("honors a cancel made while the agent is still starting", async () => {
    // "basic" answers every prompt at once, so a cancel that is dropped shows up
    // as a completed turn rather than as a hang.
    const { adapter, workspace } = agentFor("basic");
    const runner = track(new AcpRunner(serviceConfig(), adapter));
    const { events, done } = stream(
      runner.run({ runId: "run-early", sessionId: "session-early", workspacePath: workspace, prompt: "hi" })
    );
    // The first event is the start audit, yielded before the child is spawned.
    while (events.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    await runner.cancel("run-early");
    await done;

    expect(failureOf(events)).toMatch(/cancelled/i);
    expect(events.some((event) => event.type === "run_succeeded")).toBe(false);
    expect(assistantText(events)).toBe("");

    // The handshake finished, so the child stays for the follow-up turn.
    const followUp = await collect(
      runner.run({ runId: "run-after", sessionId: "session-early", workspacePath: workspace, prompt: "again" })
    );
    expect(assistantText(followUp)).toBe("Hello world");
    expect(followUp.some((event) => event.type === "run_succeeded")).toBe(true);
  });
});
