import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentRoomEventType } from "../src/events/eventTypes";
import { TURN_SUGGESTION_SCHEMA_VERSION, turnSuggestionInputSchema, turnSuggestionSchema } from "../src/suggestions/turnSuggestionModel";

/**
 * The shared Swift suggestion DTOs decode the suggestion read. This keeps the
 * Swift decode fixture valid against the schema the backend serves, and the
 * Swift event type equal to the backend's.
 */
const sharedClient = resolve(__dirname, "../../shared/AgentRoomClient");

describe("shared Swift turn suggestion contract", () => {
  it("decodes a fixture the backend would serve", async () => {
    const source = await readFile(resolve(sharedClient, "Tests/AgentRoomClientTests/TurnSuggestionContractTests.swift"), "utf8");
    const block = /BEGIN SUGGESTION READ FIXTURE[\s\S]*?"""\n\s*(\{.*\})\n\s*"""[\s\S]*?END SUGGESTION READ FIXTURE/.exec(source);
    expect(block).not.toBeNull();
    // The Swift literal is a plain multi-line string, so `\\n` there is the JSON escape `\n`.
    const response = JSON.parse(block![1].replaceAll("\\\\", "\\")) as { schemaVersion: number; suggestion: Record<string, unknown> };
    expect(response.schemaVersion).toBe(TURN_SUGGESTION_SCHEMA_VERSION);
    const suggestion = turnSuggestionSchema.parse(response.suggestion);
    // The model-authored part passes the same rules a producer's payload does.
    const { question, options, draft } = suggestion;
    expect(turnSuggestionInputSchema.parse({ question, options, draft })).toEqual({ question, options, draft });
    // The Swift suite asserts the same UTF-16 count for this emoji label.
    expect(options?.[0]?.label.length).toBe(12);
    expect(options?.[0]?.message).toContain("\n");
  });

  it("names the backend's event type in Swift", async () => {
    const source = await readFile(
      resolve(sharedClient, "Sources/AgentRoomClient/Contracts/TurnSuggestion/AgentSuggestionChangedEvent.swift"),
      "utf8"
    );
    const eventType: AgentRoomEventType = "agent_suggestion_changed";
    expect(/static let eventType = "([a-z_]+)"/.exec(source)?.[1]).toBe(eventType);
  });
});
