# Contributing to OpenComs

## Setup

```bash
git clone https://github.com/gfrancomontero/opencoms.git && cd opencoms
npm install
npm run build:helper   # the Swift helper the server calls for PDF text, OCR and Trash
npm run dev            # server (node --watch) + Vite UI with hot reload
```

When running from a terminal, macOS attributes file access to your terminal app: grant it Full Disk Access to let
the dev server read `~/Documents`. Set `OPENCOMS_DATA_DIR` to keep test data away from `~/Library/Application Support/OpenComs`.

## Ground rules

- **Never move a file without an approved op, and never without a journal entry first.** All filesystem changes go
  through `server/src/executor.ts`. Add a test in `server/test/executor.test.ts` for any new kind of change.
- **No network calls at runtime** except to the local Ollama server, and to the model registries (Ollama, Hugging
  Face) and GitHub's release list when the user clicks a download or update button.
- **No runtime npm dependencies in the server.** It runs on Node's built-in TypeScript support, `node:sqlite` and
  `node:http`; the app bundle ships `server/src` as-is.
- TypeScript must be erasable (no enums, namespaces or parameter properties); `npm run typecheck` enforces it.

## Adding a file type

Teach `native/Sources/opencoms-helper/main.swift` (`extract`) to read it, and add the extension to `READABLE` in
`server/src/content.ts`.

## Changing models

Any Ollama model works; pick it in Settings or change the defaults in `server/src/config.ts`. Changing the embedding
model requires learning the filing style again (vectors are cached per model).

## Before a pull request

```bash
npm run typecheck && npm test && npm run build:app
```
