import { describe, expect, it } from "vitest";
import { EventBus } from "../src/events/EventBus";
import type { AgentRoomEvent } from "../src/events/eventTypes";
import { TurnSuggestionService } from "../src/suggestions/TurnSuggestionService";
import {
  TURN_SUGGESTION_LIMITS,
  turnSuggestionInputSchema,
  turnSuggestionRefusal,
  turnSuggestionSchema
} from "../src/suggestions/turnSuggestionModel";

const card = { question: "Run the tests?", options: [{ label: "Run them", message: "Run the full test suite." }] };

function refusal(input: unknown): string | undefined {
  const parsed = turnSuggestionInputSchema.safeParse(input);
  return parsed.success ? undefined : turnSuggestionRefusal(parsed.error);
}

function stack(enabled = true) {
  const eventBus = new EventBus();
  const state = { enabled };
  const service = new TurnSuggestionService({ eventBus, enabled: () => state.enabled });
  const events: AgentRoomEvent[] = [];
  eventBus.subscribe((event) => {
    if (event.type === "agent_suggestion_changed") events.push(event);
  });
  return { eventBus, service, events, state };
}

describe("turn suggestion schema", () => {
  it("accepts a card, a draft, and both, and trims every string", () => {
    expect(refusal(card)).toBeUndefined();
    expect(refusal({ draft: "Now update the docs." })).toBeUndefined();
    expect(turnSuggestionInputSchema.parse({
      question: "  Ship it?  ", options: [{ label: " Ship ", message: " Ship it.\nThen tag it. " }], draft: " Next\n"
    })).toEqual({ question: "Ship it?", options: [{ label: "Ship", message: "Ship it.\nThen tag it." }], draft: "Next" });
  });

  it("applies every bound to the trimmed text", () => {
    const { labelChars, draftChars } = TURN_SUGGESTION_LIMITS;
    const option = card.options[0];
    const label = "l".repeat(labelChars);
    expect(turnSuggestionInputSchema.parse({ ...card, options: [{ ...option, label: ` ${label} ` }] }).options?.[0]?.label).toBe(label);
    expect(turnSuggestionInputSchema.parse({ draft: `${"d".repeat(draftChars)}\r\n` }).draft).toHaveLength(draftChars);
    // Whitespace that trimming removes is not a control character in the text.
    expect(turnSuggestionInputSchema.parse({ draft: "Next\t\r\n" })).toEqual({ draft: "Next" });
    expect(turnSuggestionInputSchema.parse({ ...card, options: [{ ...option, message: "\tRun them.\r\n" }] }).options?.[0]?.message).toBe("Run them.");
    expect(refusal({ draft: "Next\tstep" })).toBe("draft contains a control character.");
    expect(refusal({ ...card, options: [{ ...option, label: ` ${label}l ` }] })).toBe(`label is longer than ${labelChars} characters.`);
  });

  it("names the broken bound in one sentence", () => {
    const { questionChars, labelChars, messageChars, draftChars } = TURN_SUGGESTION_LIMITS;
    const option = card.options[0];
    expect(refusal({ ...card, question: "q".repeat(questionChars + 1) })).toBe(`question is longer than ${questionChars} characters.`);
    expect(refusal({ ...card, options: [{ ...option, label: "l".repeat(labelChars + 1) }] })).toBe(`label is longer than ${labelChars} characters.`);
    expect(refusal({ ...card, options: [{ ...option, message: "m".repeat(messageChars + 1) }] })).toBe(`message is longer than ${messageChars} characters.`);
    expect(refusal({ draft: "d".repeat(draftChars + 1) })).toBe(`draft is longer than ${draftChars} characters.`);
    expect(refusal({ draft: "d".repeat(draftChars) })).toBeUndefined();
    expect(refusal({ ...card, options: [option, { ...option, label: "B" }, { ...option, label: "C" }] })).toBe("options has more than 2 entries.");
    expect(refusal({ ...card, options: [] })).toBe("options is empty.");
    expect(refusal({ draft: "   " })).toBe("draft is empty.");
    expect(refusal({ ...card, options: [{ label: "Run" }] })).toBe("message is missing.");
    expect(refusal({ draft: 4 })).toBe("draft has the wrong type.");
    expect(refusal("run the tests")).toBe("the input must be an object with options or draft.");
  });

  it("requires a draft or options, and ties the question to the options", () => {
    expect(refusal({})).toBe("options or draft is required.");
    expect(refusal({ options: card.options })).toBe("question is required with options.");
    expect(refusal({ question: "Ship it?", draft: "Ship it." })).toBe("question needs options.");
  });

  it("refuses two buttons with one label, unknown keys, and control characters", () => {
    const option = card.options[0];
    expect(refusal({ ...card, options: [option, { label: ` ${option.label} `, message: "Something else." }] }))
      .toBe("label is the same on both buttons.");
    expect(refusal({ ...card, autoSend: true })).toBe("autoSend is not a known field.");
    expect(refusal({ ...card, options: [{ ...option, send: "now" }] })).toBe("send is not a known field.");
    expect(refusal({ ...card, question: "Ship\nit?" })).toBe("question contains a line break or a control character.");
    expect(refusal({ ...card, options: [{ ...option, label: "Run\tthem" }] })).toBe("label contains a line break or a control character.");
    expect(refusal({ ...card, options: [{ ...option, message: "Run\u0007them" }] })).toBe("message contains a control character.");
    expect(refusal({ ...card, options: [{ ...option, message: "Run ‮meht" }] })).toBe("message contains a control character.");
    expect(refusal({ draft: "one\r\ntwo" })).toBe("draft contains a control character.");
    expect(refusal({ draft: "one\ntwo" })).toBeUndefined();
  });
});

describe("turn suggestion service", () => {
  it("keeps the last pending call and publishes it when the turn succeeds", () => {
    const { service, events } = stack();
    expect(service.setPending("s1", "t1", { draft: "first" })).toEqual({ kind: "recorded" });
    expect(service.setPending("s1", "t1", card)).toEqual({ kind: "recorded" });
    expect(service.read("s1")).toBeNull();
    expect(events).toHaveLength(0);

    service.settle("s1", "t1", "succeeded");
    const suggestion = service.read("s1");
    expect(suggestion).toMatchObject({ sessionId: "s1", turnId: "t1", source: "agent_tool", ...card });
    expect(suggestion).not.toHaveProperty("draft");
    expect(turnSuggestionSchema.safeParse(suggestion).success).toBe(true);
    expect(events.map((event) => event.payload)).toEqual([{ schemaVersion: 1, sessionId: "s1", suggestionId: suggestion!.id }]);

    // Settling again finds nothing pending.
    service.settle("s1", "t1", "succeeded");
    expect(events).toHaveLength(1);
  });

  it("refuses invalid input without replacing what the turn already holds", () => {
    const { service } = stack();
    service.setPending("s1", "t1", card);
    expect(service.setPending("s1", "t1", { draft: "" })).toEqual({ kind: "refused", reason: "draft is empty." });
    service.settle("s1", "t1", "succeeded");
    expect(service.read("s1")).toMatchObject(card);
  });

  it.each(["failed", "cancelled"] as const)("drops the pending suggestion when the turn is %s", (outcome) => {
    const { service, events } = stack();
    service.setPending("s1", "t1", card);
    service.settle("s1", "t1", outcome);
    expect(service.read("s1")).toBeNull();
    service.settle("s1", "t1", "succeeded");
    expect(service.read("s1")).toBeNull();
    expect(events).toHaveLength(0);
  });

  it("clears when the session's next turn starts, and ignores other sessions", () => {
    const { service, events, eventBus } = stack();
    service.setPending("s1", "t1", card);
    service.settle("s1", "t1", "succeeded");

    eventBus.publish("agent_turn_started", { sessionId: "s2", turnId: "t9" });
    expect(service.read("s1")).not.toBeNull();
    expect(events).toHaveLength(1);

    eventBus.publish("agent_turn_started", { sessionId: "s1", turnId: "t2" });
    expect(service.read("s1")).toBeNull();
    expect(events.at(-1)?.payload).toEqual({ schemaVersion: 1, sessionId: "s1", suggestionId: null });

    // Nothing current: a later start publishes nothing.
    eventBus.publish("agent_turn_started", { sessionId: "s1", turnId: "t3" });
    expect(events).toHaveLength(2);
  });

  it("drops a payload whose turn never settled once the next turn starts", () => {
    const { service, events, eventBus } = stack();
    service.setPending("s1", "t1", card);
    eventBus.publish("agent_turn_started", { sessionId: "s1", turnId: "t2" });
    service.setPending("s1", "t2", { draft: "kept" });
    eventBus.publish("agent_turn_started", { sessionId: "s1", turnId: "t2" });
    service.settle("s1", "t1", "succeeded");
    expect(service.read("s1")).toBeNull();
    service.settle("s1", "t2", "succeeded");
    expect(service.read("s1")).toMatchObject({ draft: "kept", turnId: "t2" });
    expect(events).toHaveLength(1);
  });

  it("dismisses the current id and ignores any other", () => {
    const { service, events } = stack();
    service.setPending("s1", "t1", card);
    service.settle("s1", "t1", "succeeded");
    const id = service.read("s1")!.id;

    service.dismiss("s1", "some-other-id");
    service.dismiss("s2", id);
    expect(service.read("s1")?.id).toBe(id);
    expect(events).toHaveLength(1);

    service.dismiss("s1", id);
    expect(service.read("s1")).toBeNull();
    expect(events.at(-1)?.payload).toEqual({ schemaVersion: 1, sessionId: "s1", suggestionId: null });
    service.dismiss("s1", id);
    expect(events).toHaveLength(2);
  });

  it("drops a closed session's pending and current suggestions without publishing", () => {
    const { service, events } = stack();
    service.setPending("s1", "t1", card);
    service.settle("s1", "t1", "succeeded");
    service.setPending("s1", "t2", card);
    service.closeSession("s1");
    expect(service.read("s1")).toBeNull();
    service.settle("s1", "t2", "succeeded");
    expect(service.read("s1")).toBeNull();
    expect(events).toHaveLength(1);
  });

  it("holds and publishes nothing while the setting is off", () => {
    const { service, events, state, eventBus } = stack(false);
    expect(service.setPending("s1", "t1", card)).toEqual({ kind: "unavailable" });
    service.settle("s1", "t1", "succeeded");
    expect(service.read("s1")).toBeNull();
    expect(events).toHaveLength(0);

    // Switched off mid-turn: the held payload is dropped at settlement.
    state.enabled = true;
    service.setPending("s1", "t2", card);
    state.enabled = false;
    service.settle("s1", "t2", "succeeded");
    state.enabled = true;
    expect(service.read("s1")).toBeNull();

    // Switched off with one showing: the read hides it and the clear is silent.
    service.setPending("s1", "t3", card);
    service.settle("s1", "t3", "succeeded");
    state.enabled = false;
    expect(service.read("s1")).toBeNull();
    eventBus.publish("agent_turn_started", { sessionId: "s1", turnId: "t4" });
    expect(events).toHaveLength(1);
  });

  it("stops listening for turn starts once disposed", () => {
    const { service, eventBus } = stack();
    service.setPending("s1", "t1", card);
    service.settle("s1", "t1", "succeeded");
    service.dispose();
    eventBus.publish("agent_turn_started", { sessionId: "s1", turnId: "t2" });
    expect(service.read("s1")).not.toBeNull();
  });
});
