import type {
  LanguageServiceFeatureKind,
  LanguageServiceFeatureResult,
  LanguageServicePosition
} from "../../domain/languageService";
import {
  normalizeCompletions,
  normalizeDefinitions,
  normalizeHover,
  normalizeSemanticTokens,
  normalizeSymbols
} from "./normalize";

import { TextLines } from "./text";

/** What a caller hands the normalizer beside the server's answer. */
export interface FeatureNormalizeContext {
  text: string;
  workspaceRoot: string;
}

/** The same, with the document's line index built once for every range check. */
interface FeatureNormalizeInput {
  lines: TextLines;
  workspaceRoot: string;
}

/** Everything the backend knows about one feature kind, in one record. */
interface LanguageServiceFeature {
  /** The LSP request method. */
  method: string;
  /** Whether a request must name a position in the document. */
  needsPosition: boolean;
  /** The request params for a document and, when the feature needs one, a position. */
  params(uri: string, position?: LanguageServicePosition): Record<string, unknown>;
  /** This feature's fragment of the fixed `textDocument` client capabilities. */
  capability: Record<string, unknown>;
  /** Turns the server's answer into the closed client result. */
  normalize(raw: unknown, context: FeatureNormalizeInput): LanguageServiceFeatureResult | Promise<LanguageServiceFeatureResult>;
}

const positioned = (uri: string, position?: LanguageServicePosition) => ({ textDocument: { uri }, position });

/**
 * The five feature kinds. `satisfies` makes a kind without a record a type error, so a new
 * kind cannot reach the protocol without its method, params, capability and normalizer.
 */
export const languageServiceFeatures = {
  completion: {
    method: "textDocument/completion",
    needsPosition: true,
    params: (uri, position) => ({ ...positioned(uri, position), context: { triggerKind: 1 } }),
    capability: { completion: { dynamicRegistration: false } },
    normalize: (raw, context) => normalizeCompletions(raw, context.lines)
  },
  hover: {
    method: "textDocument/hover",
    needsPosition: true,
    params: positioned,
    capability: { hover: { dynamicRegistration: false, contentFormat: ["plaintext", "markdown"] } },
    normalize: (raw, context) => normalizeHover(raw, context.lines)
  },
  definition: {
    method: "textDocument/definition",
    needsPosition: true,
    params: positioned,
    capability: { definition: { dynamicRegistration: false } },
    normalize: (raw, context) => normalizeDefinitions(raw, context.workspaceRoot)
  },
  document_symbols: {
    method: "textDocument/documentSymbol",
    needsPosition: false,
    params: (uri) => ({ textDocument: { uri } }),
    capability: { documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true } },
    normalize: (raw, context) => normalizeSymbols(raw, context.lines)
  },
  semantic_tokens: {
    method: "textDocument/semanticTokens/full",
    needsPosition: false,
    params: (uri) => ({ textDocument: { uri } }),
    capability: {
      semanticTokens: {
        dynamicRegistration: false,
        requests: { full: true, range: false },
        tokenTypes: [
          "namespace", "type", "class", "enum", "interface", "struct", "typeParameter",
          "parameter", "variable", "property", "enumMember", "event", "function", "method",
          "macro", "keyword", "modifier", "comment", "string", "number", "regexp", "operator",
          "decorator"
        ],
        tokenModifiers: [
          "declaration", "definition", "readonly", "static", "deprecated", "abstract", "async",
          "modification", "documentation", "defaultLibrary"
        ],
        formats: ["relative"]
      }
    },
    normalize: (raw) => normalizeSemanticTokens(raw)
  }
} satisfies Record<LanguageServiceFeatureKind, LanguageServiceFeature>;

export async function normalizeFeatureResult(
  kind: LanguageServiceFeatureKind,
  raw: unknown,
  context: FeatureNormalizeContext
): Promise<LanguageServiceFeatureResult> {
  return languageServiceFeatures[kind].normalize(raw, { lines: TextLines.of(context.text), workspaceRoot: context.workspaceRoot });
}
