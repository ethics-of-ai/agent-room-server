# Vendored TextMate engine: provenance

These files are the reference TextMate engine. The visionOS editor tokenizes with
its own Swift port (`apps/visionos/Packages/TextMateTokenizer`), so the app bundles
none of them and the backend catalog does not serve them. They stay for the
oracle tests: `apps/backend/test/textMateOracle.test.ts` and
`editorGrammarCorpus.test.ts` tokenize the corpus with this engine, and the
Swift port's comparison test checks its tokens against that output.

There is no vendoring script. This table records where each file came from, so
it can be fetched again.

| File | Package | Version | Source | License |
|---|---|---|---|---|
| `vscode-textmate.js` | `vscode-textmate` (npm) | 9.3.2 | `npm pack` → `package/release/main.js` | MIT (`vscode-textmate.LICENSE.md`) |
| `vscode-oniguruma.js` | `vscode-oniguruma` (npm) | 2.0.1 | `npm pack` → `package/release/main.js` | MIT (`vscode-oniguruma.LICENSE.txt`) |
| `onig.wasm` | `vscode-oniguruma` (npm) | 2.0.1 | `npm pack` → `package/release/onig.wasm` | MIT (`vscode-oniguruma.LICENSE.txt`) |

Fetch again:

```bash
npm pack vscode-textmate@9.3.2 vscode-oniguruma@2.0.1
# tar xzf each; copy package/release/main.js and package/release/onig.wasm
```

The tests `require` both `.js` files as CommonJS modules.

## Grammars and language configurations

The grammars and VS Code language configurations live in the app under
`apps/visionos/AgentRoom/Resources/EditorAssets/`. The maintainer importer
`apps/backend/scripts/import-editor-grammars.mjs` fetches each one verbatim from
the ref pinned in `apps/backend/scripts/editor-grammar-sources.json` and writes
`grammars/PROVENANCE.md` beside the license texts in `grammars/LICENSES/`. Read
that record for each file's scope, upstream path and license.
