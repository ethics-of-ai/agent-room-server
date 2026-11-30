import { z } from "zod";

/**
 * The turn suggestion: what an agent offers the person as a next step when its
 * turn finishes. One strict schema validates every producer's payload, and the
 * tool's advertised JSON Schema derives from it. `options` gives a card,
 * `draft` gives a composer draft, and both give both.
 */

/** Schema version of the suggestion read route and the `agent_suggestion_changed` event. */
export const TURN_SUGGESTION_SCHEMA_VERSION = 1;

export const TURN_SUGGESTION_LIMITS = {
  draftChars: 500,
  questionChars: 100,
  labelChars: 24,
  messageChars: 200,
  maxOptions: 2
} as const;

// C0 and C1 controls, the Unicode line and paragraph separators, and the
// bidirectional overrides and isolates. The last group could make a button's
// displayed message read differently from the text a tap sends.
const FORBIDDEN = "\\u0000-\\u0009\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069";
const FORBIDDEN_IN_MULTILINE = new RegExp(`[${FORBIDDEN}]`, "u");
const FORBIDDEN_IN_SINGLE_LINE = new RegExp(`[\\n${FORBIDDEN}]`, "u");

const NOT_EMPTY = "is empty";
const HAS_CONTROL = "contains a control character";
const HAS_LINE_BREAK = "contains a line break or a control character";

// Trimming comes first, so every bound below applies to the text a person
// would see. The description sits on the string itself: the advertised JSON
// Schema reads through a refinement to the type under it.
const text = (maxChars: number, description?: string) => {
  const trimmed = z.string().trim().max(maxChars);
  return description ? trimmed.describe(description) : trimmed;
};

const multiline = (maxChars: number, description?: string) =>
  text(maxChars, description)
    .refine((value) => value.length > 0, NOT_EMPTY)
    .refine((value) => !FORBIDDEN_IN_MULTILINE.test(value), HAS_CONTROL);

const singleLine = (maxChars: number, description?: string) =>
  text(maxChars, description)
    .refine((value) => value.length > 0, NOT_EMPTY)
    .refine((value) => !FORBIDDEN_IN_SINGLE_LINE.test(value), HAS_LINE_BREAK);

const optionSchema = z.object({
  label: singleLine(TURN_SUGGESTION_LIMITS.labelChars, "The button's short label."),
  message: multiline(
    TURN_SUGGESTION_LIMITS.messageChars,
    "The exact message sent as the person's next turn when they tap the button. They see it in full before tapping."
  )
}).strict();

// The model-authored fields, declared once for the producer's payload and the
// published suggestion.
const authoredFields = {
  question: singleLine(
    TURN_SUGGESTION_LIMITS.questionChars,
    "A short question the buttons answer. Required with options, refused without them."
  ).optional(),
  options: z.array(optionSchema).min(1).max(TURN_SUGGESTION_LIMITS.maxOptions)
    .describe("One or two buttons, shown on a card under the finished turn.").optional(),
  draft: multiline(
    TURN_SUGGESTION_LIMITS.draftChars,
    "A likely next message, offered in the empty composer for the person to accept and edit."
  ).optional()
};

/** What a producer hands the service. Strings come out trimmed. */
export const turnSuggestionInputSchema = z
  .object(authoredFields)
  .strict()
  .superRefine((input, context) => {
    const issue = (message: string, path: string) => context.addIssue({ code: z.ZodIssueCode.custom, message, path: [path] });
    if (input.draft === undefined && input.options === undefined) issue("or draft is required", "options");
    if (input.options !== undefined && input.question === undefined) issue("is required with options", "question");
    if (input.options === undefined && input.question !== undefined) issue("needs options", "question");
    const labels = (input.options ?? []).map((option) => option.label);
    if (new Set(labels).size !== labels.length) issue("is the same on both buttons", "label");
  });

export type TurnSuggestionInput = z.infer<typeof turnSuggestionInputSchema>;

export type TurnSuggestionOption = { label: string; message: string };

export interface TurnSuggestion extends TurnSuggestionInput {
  /** Minted by the service when the turn succeeds. */
  id: string;
  sessionId: string;
  /** The turn that produced it. */
  turnId: string;
  createdAt: string;
  /** Open vocabulary; `agent_tool` for the catalog tool. */
  source: string;
}

/** The published suggestion, as the read route returns it and a client decodes it. */
export const turnSuggestionSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  turnId: z.string().min(1),
  createdAt: z.string().datetime(),
  source: z.string().min(1),
  ...authoredFields
}).strict();

/** One sentence naming the first broken bound, for the refusal a model reads. */
export function turnSuggestionRefusal(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "the input is invalid.";
  const field = [...issue.path].reverse().find((part): part is string => typeof part === "string");
  if (issue.code === z.ZodIssueCode.unrecognized_keys) return `${issue.keys.join(", ")} is not a known field.`;
  if (!field) return "the input must be an object with options or draft.";
  if (issue.code === z.ZodIssueCode.too_big) {
    return issue.type === "array"
      ? `${field} has more than ${issue.maximum} entries.`
      : `${field} is longer than ${issue.maximum} characters.`;
  }
  if (issue.code === z.ZodIssueCode.too_small) return `${field} is empty.`;
  if (issue.code === z.ZodIssueCode.invalid_type) {
    return issue.received === "undefined" ? `${field} is missing.` : `${field} has the wrong type.`;
  }
  if (issue.code === z.ZodIssueCode.custom) return `${field} ${issue.message}.`;
  return `${field} is invalid.`;
}
