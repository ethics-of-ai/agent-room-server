// Oracle for the TextMateTokenizer Swift package.
// Tokenizes the grammar corpus and five large inputs with the vendored engine and
// writes what it produced, so the Swift port can be compared with it token by token.
// Skipped unless TEXTMATE_ORACLE_OUT names the output directory;
// apps/visionos/scripts/check-textmate-tokenizer.sh sets it and then runs `swift test`.
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EditorCatalogStore } from "../src/editor/EditorCatalogStore";
import type { EditorCatalogManifest } from "../src/editor/editorCatalogManifest";
import { catalogAssetsDir, repoRoot } from "./support/editorCatalogFixtures";

const outDir = process.env.TEXTMATE_ORACLE_OUT;
// Optional: also write the large inputs and a few fixtures as plain text, for a
// workspace to time the editor against.
const inputsDir = process.env.TEXTMATE_ORACLE_INPUTS_OUT;
const spikeFixtures = ["swift", "typescript", "typescriptreact", "html", "vue", "markdown", "cpp", "python"];
const engineDir = resolve(repoRoot, "apps/backend/test/fixtures/vs-textmate");
const hasEngine = existsSync(join(engineDir, "vscode-textmate.js")) && existsSync(join(engineDir, "vscode-oniguruma.js"));
const corpusPath = resolve(__dirname, "fixtures/editorGrammarCorpus.json");
const largeSize = 256 * 1024;

interface RawToken { startIndex: number; endIndex: number; scopes: string[] }
interface Grammar {
  tokenizeLine(line: string, state: unknown, timeLimit?: number): { tokens: RawToken[]; ruleStack: unknown; stoppedEarly: boolean };
  tokenizeLine2(line: string, state: unknown, timeLimit?: number): { tokens: Uint32Array; ruleStack: unknown; stoppedEarly: boolean };
}
interface Registry {
  setTheme(theme: unknown): void;
  loadGrammarWithConfiguration(scopeName: string, languageId: number, config: { embeddedLanguages: Record<string, number> }): Promise<Grammar | null>;
}
interface Engine { createRegistry(): Registry; initial: unknown }

const require = createRequire(__filename);

// Copied from editorGrammarCorpus.test.ts so injections and scope grammars resolve
// the same way. Each input gets a fresh registry: a registry keeps every grammar an
// earlier input loaded, and a grammar referenced only from a capture's patterns is
// otherwise visible or not depending on input order.
async function loadEngine(store: EditorCatalogStore, manifest: EditorCatalogManifest): Promise<Engine> {
  const textmate = require(join(engineDir, "vscode-textmate.js"));
  const oniguruma = require(join(engineDir, "vscode-oniguruma.js"));
  const wasm = await readFile(join(engineDir, "onig.wasm"));
  await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
  const entries = new Map(
    [...manifest.grammars, ...(manifest.scopeGrammars ?? [])].map((grammar) => [grammar.scopeName, grammar])
  );
  const createRegistry = (): Registry => new textmate.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (sources: string[]) => new oniguruma.OnigScanner(sources),
      createOnigString: (text: string) => new oniguruma.OnigString(text)
    }),
    loadGrammar: async (scopeName: string) => {
      const entry = entries.get(scopeName);
      if (!entry) return null;
      const asset = await store.readAsset(entry.grammar.path);
      return asset ? textmate.parseRawGrammar(asset.data.toString("utf8"), entry.grammar.path) : null;
    },
    getInjections: (scopeName: string) => entries.get(scopeName)?.injectionScopes
  });
  return { createRegistry, initial: textmate.INITIAL };
}

interface OracleInput { name: string; languageId: string; text: string }

/** One oracle file. Scope stacks and languages are interned to keep the file small. */
interface OracleFile {
  name: string;
  languageId: string;
  scopeName: string;
  embeddedLanguages: Record<string, string>;
  lines: string[];
  scopeStacks: string[][];
  languages: string[];
  /** Per line, `[startIndex, endIndex, scopeStack, language]` per token, UTF-16 offsets. */
  tokens: number[][][];
}

// Lines with emoji (including a surrogate pair with a modifier) and CJK text, so the
// UTF-16 to UTF-8 offset mapping gets exercised in strings, comments and prose.
const wideLines: Record<string, string> = {
  typescript: "const wide = \"漢字テスト 😀👍🏽\"; // コメント 🎉 é",
  swift: "let wide = \"漢字テスト 😀👍🏽\" // コメント 🎉 é",
  markdown: "漢字テスト 😀 **太字 👍🏽** と `コード 🎉` é",
  cpp: "auto wide = u8\"漢字テスト 😀👍🏽\"; // コメント 🎉 é",
  html: "<p title=\"漢字 😀\">テキスト 👍🏽 <b>太字 🎉</b></p>"
};

function withWideLines(languageId: string, source: string): string {
  const lines = source.split("\n");
  const out: string[] = [];
  let size = 0;
  for (let index = 0; index < lines.length && size < largeSize; index++) {
    if (index % 40 === 20) {
      out.push(wideLines[languageId]!);
      size += wideLines[languageId]!.length + 1;
    }
    out.push(lines[index]!);
    size += lines[index]!.length + 1;
  }
  return out.join("\n");
}

async function filesUnder(dir: string, extension: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string) => {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith(extension)) out.push(path);
    }
  };
  await walk(dir);
  return out;
}

async function concatenated(dir: string, extension: string): Promise<string> {
  let text = "";
  for (const path of await filesUnder(dir, extension)) {
    if (text.length >= largeSize) break;
    text += await readFile(path, "utf8");
    if (!text.endsWith("\n")) text += "\n";
  }
  return text;
}

function repeated(text: string): string {
  let out = "";
  while (out.length < largeSize) out += text.endsWith("\n") ? text : `${text}\n`;
  return out;
}

async function largeInputs(fixtures: Array<{ languageId: string; text: string }>): Promise<OracleInput[]> {
  const fixtureText = (languageId: string) => fixtures.find((fixture) => fixture.languageId === languageId)!.text;
  return [
    { name: "large-typescript", languageId: "typescript", text: withWideLines("typescript", await concatenated(resolve(repoRoot, "apps/backend/src"), ".ts")) },
    { name: "large-swift", languageId: "swift", text: withWideLines("swift", await concatenated(resolve(repoRoot, "apps/visionos/AgentRoom"), ".swift")) },
    { name: "large-markdown", languageId: "markdown", text: withWideLines("markdown", await concatenated(resolve(repoRoot, "docs"), ".md")) },
    { name: "large-cpp", languageId: "cpp", text: withWideLines("cpp", repeated(fixtureText("cpp"))) },
    { name: "large-html", languageId: "html", text: withWideLines("html", repeated(fixtureText("html"))) }
  ];
}

/** The language id `tokenizeLine2` stores in the low eight bits of each token's metadata. */
const languageIdMask = 0xff;

async function tokenize(engine: Engine, manifest: EditorCatalogManifest, input: OracleInput): Promise<OracleFile> {
  const entry = manifest.grammars.find((grammar) => grammar.languageId === input.languageId)!;
  const embeddedLanguages = entry.embeddedLanguages ?? {};
  const languageNames = [input.languageId, ...new Set(Object.values(embeddedLanguages))].filter((id, index, all) => all.indexOf(id) === index);
  const encodedId = (languageId: string) => languageNames.indexOf(languageId) + 1;
  const grammar = await engine.createRegistry().loadGrammarWithConfiguration(entry.scopeName, encodedId(input.languageId), {
    embeddedLanguages: Object.fromEntries(Object.entries(embeddedLanguages).map(([scope, id]) => [scope, encodedId(id)]))
  });
  expect(grammar, `grammar for ${entry.scopeName} did not load`).not.toBeNull();

  const scopeStacks: string[][] = [];
  const stackIndex = new Map<string, number>();
  const intern = (scopes: string[]) => {
    const key = scopes.join("\u0000");
    let index = stackIndex.get(key);
    if (index === undefined) {
      index = scopeStacks.length;
      scopeStacks.push(scopes);
      stackIndex.set(key, index);
    }
    return index;
  };

  const lines = input.text.split("\n");
  const tokens: number[][][] = [];
  let state = engine.initial;
  let encodedState = engine.initial;
  for (const line of lines) {
    const result = grammar!.tokenizeLine(line, state);
    const encoded = grammar!.tokenizeLine2(line, encodedState);
    expect(result.stoppedEarly || encoded.stoppedEarly).toBe(false);
    state = result.ruleStack;
    encodedState = encoded.ruleStack;
    // tokenizeLine2 merges neighbours with equal metadata, so look up the encoded
    // token that covers each token's start.
    let cursor = 0;
    tokens.push(result.tokens.map((token) => {
      while (cursor + 2 < encoded.tokens.length && encoded.tokens[cursor + 2]! <= token.startIndex) cursor += 2;
      const language = languageNames[(encoded.tokens[cursor + 1]! & languageIdMask) - 1] ?? "";
      let languageIndex = languageNames.indexOf(language);
      if (languageIndex < 0) languageIndex = languageNames.length;
      return [token.startIndex, token.endIndex, intern(token.scopes), languageIndex];
    }));
  }
  return {
    name: input.name,
    languageId: input.languageId,
    scopeName: entry.scopeName,
    embeddedLanguages,
    lines,
    scopeStacks,
    languages: languageNames,
    tokens
  };
}

/** The theme the theme oracle colors with, and the corpus files it colors. */
const oracleTheme = "Dark-Plus";
const themedFixtures = ["typescript", "html", "markdown", "python", "swift"];

/**
 * One theme oracle file: `tokenizeLine2`'s binary tokens per line with the bundled theme
 * set, which `ThemeOracleComparisonTests` compares exactly. The markdown fixture carries
 * right-to-left text.
 */
async function tokenizeThemed(engine: Engine, manifest: EditorCatalogManifest, input: OracleInput, theme: unknown) {
  const entry = manifest.grammars.find((grammar) => grammar.languageId === input.languageId)!;
  const embeddedLanguages = entry.embeddedLanguages ?? {};
  const languageNames = [input.languageId, ...new Set(Object.values(embeddedLanguages))].filter((id, index, all) => all.indexOf(id) === index);
  const encodedId = (languageId: string) => languageNames.indexOf(languageId) + 1;
  const registry = engine.createRegistry();
  registry.setTheme(theme);
  const grammar = await registry.loadGrammarWithConfiguration(entry.scopeName, encodedId(input.languageId), {
    embeddedLanguages: Object.fromEntries(Object.entries(embeddedLanguages).map(([scope, id]) => [scope, encodedId(id)]))
  });
  expect(grammar, `grammar for ${entry.scopeName} did not load`).not.toBeNull();
  const lines = input.text.split("\n");
  const tokens: number[][] = [];
  let state = engine.initial;
  for (const line of lines) {
    const result = grammar!.tokenizeLine2(line, state);
    expect(result.stoppedEarly).toBe(false);
    state = result.ruleStack;
    tokens.push(Array.from(result.tokens));
  }
  return {
    name: `theme-${input.name}`,
    theme: oracleTheme,
    languageId: input.languageId,
    scopeName: entry.scopeName,
    embeddedLanguages,
    languages: languageNames,
    lines,
    tokens
  };
}

describe.skipIf(!outDir || !hasEngine)("TextMate oracle", () => {
  it("writes the oracle for every corpus fixture and large input", { timeout: 600_000 }, async () => {
    const corpus = JSON.parse(await readFile(corpusPath, "utf8")) as { fixtures: Array<{ languageId: string; text: string }> };
    const store = await EditorCatalogStore.create(catalogAssetsDir);
    const manifest = store.getManifest()!;
    const engine = await loadEngine(store, manifest);
    const inputs: OracleInput[] = [
      ...corpus.fixtures.map((fixture) => ({ name: `corpus-${fixture.languageId}`, languageId: fixture.languageId, text: fixture.text })),
      ...(await largeInputs(corpus.fixtures))
    ];
    await mkdir(outDir!, { recursive: true });
    for (const input of inputs) {
      const file = await tokenize(engine, manifest, input);
      await writeFile(join(outDir!, `${input.name}.json`), `${JSON.stringify(file)}\n`);
    }
    const themes = JSON.parse(await readFile(resolve(catalogAssetsDir, "EditorTextMateThemes.json"), "utf8")) as Record<string, unknown>;
    expect(themes[oracleTheme], `${oracleTheme} is not bundled`).toBeDefined();
    for (const languageId of themedFixtures) {
      const input = inputs.find((candidate) => candidate.name === `corpus-${languageId}`)!;
      const file = await tokenizeThemed(engine, manifest, input, themes[oracleTheme]);
      await writeFile(join(outDir!, `${file.name}.json`), `${JSON.stringify(file)}\n`);
    }
    if (inputsDir) {
      await mkdir(inputsDir, { recursive: true });
      for (const input of inputs) {
        const isLarge = input.name.startsWith("large-");
        if (!isLarge && !spikeFixtures.includes(input.languageId)) continue;
        await writeFile(join(inputsDir, `${input.name}.${input.languageId}.spike.txt`), input.text);
      }
    }
    const written = (await readdir(outDir!)).filter((name) => name.endsWith(".json"));
    expect(written).toHaveLength(95);
    console.log(`wrote ${written.length} oracle files to ${relative(repoRoot, outDir!)}`);
  });
});
