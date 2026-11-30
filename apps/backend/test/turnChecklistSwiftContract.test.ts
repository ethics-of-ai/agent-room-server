import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { agentTurnChecklistSchema } from "../src/domain/turnChecklist";

/**
 * The shared Swift checklist DTOs decode the checklist read. This keeps the
 * Swift decode fixture valid against the schema the backend stores and serves,
 * and the Swift status spellings equal to the backend's three.
 */
const sharedClient = resolve(__dirname, "../../shared/AgentRoomClient");

describe("shared Swift turn checklist contract", () => {
  it("decodes a fixture the backend would store and serve", async () => {
    const source = await readFile(resolve(sharedClient, "Tests/AgentRoomClientTests/TurnChecklistContractTests.swift"), "utf8");
    const block = /BEGIN CHECKLIST READ FIXTURE[\s\S]*?"""\n\s*(\{.*\})\n\s*"""[\s\S]*?END CHECKLIST READ FIXTURE/.exec(source);
    expect(block).not.toBeNull();
    const response = JSON.parse(block![1]) as { checklists: Array<Record<string, unknown>> };
    const [first, second] = response.checklists.map(({ turnId, ...checklist }) => {
      expect(typeof turnId).toBe("string");
      return agentTurnChecklistSchema.parse(checklist);
    });
    // The Swift suite asserts the same UTF-16 count for this emoji string.
    expect(first?.items[0]?.text.length).toBe(20);
    expect(first?.truncated).toBe(true);
    expect(second?.explanation).toBeNull();
  });

  it("names the backend's three statuses in Swift", async () => {
    const source = await readFile(
      resolve(sharedClient, "Sources/AgentRoomClient/Contracts/TurnChecklist/TurnChecklistItemStatus.swift"),
      "utf8"
    );
    const spellings = [...source.matchAll(/case "([a-z_]+)": self = \./g)].map((match) => match[1]);
    expect(spellings).toEqual([...agentTurnChecklistSchema.shape.items.element.shape.status.options]);
  });
});
