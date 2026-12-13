# opencoms

A Mac menu-bar app that learns how **you** file things and tidies your Desktop, Downloads and Documents to match, with
AI that runs entirely on your Mac.

- **Offline and private.** A local model (via [Ollama](https://ollama.com)) does the thinking. No document text leaves
  the machine; no accounts, no telemetry. The internet is only used to install or update the engine and models, when
  you ask.
- **Learns your system, doesn't impose one.** It studies your existing folder tree (hierarchy, naming habits like date
  prefixes, what lives where) and writes your filing rules down in plain English. You can edit them.
- **Suggests, never surprises.** Every move is a suggestion with a reason and a confidence score. Nothing happens until
  you approve it. Nothing is deleted: duplicates go to the Trash with "Put Back" intact.
- **Undo everything.** Every change is journaled before it happens; any batch can be reversed from History, even after a
  crash.

## What it does

| | |
|---|---|
| **Tidy Desktop & Downloads** | Each loose file or folder gets a destination in your library, optionally a rename that matches the folder's naming convention, and a reason. Exact duplicates of already-filed files are offered for the Trash. Unsure items go to `Documents/To Sort`. |
| **New files** | With watching on, new arrivals get a suggestion about a minute after they land, plus a notification. Once you've confirmed the same kind of decision 3 times, OpenComs can file those automatically (off by default). |
| **Tidy Documents** | Finds empty folders, `Taxes/Taxes` nesting, duplicate folders (`Factura` vs `Facturas`), folder names that break their siblings' pattern, loose files at the top level, and documents that look misfiled. |
| **How you file** | The learned profile: statistics, editable filing rules, rules learned from your decisions, and a folder outline. |

It reads text from PDFs, Word, Pages/Numbers/Keynote previews, Excel and PowerPoint, and reads screenshots and photos of
documents with Apple's on-device text recognition. Everything works in any language the models know (Spanish and English included).

## Safety rules it follows

- Code projects (`.git`, `package.json`, …) and macOS packages (`.app`, `.photoslibrary`, …) move only as a whole.
- Files still downloading, changed in the last couple of minutes, or open in an app are left alone.
- A file that changed after the plan was made is skipped, not moved.
- Destinations must be inside your library folders; moves never cross disks; nothing is ever overwritten (a clash
  becomes `name 2.pdf`).
- iCloud files that aren't downloaded are classified by name only, so their content isn't downloaded.

## Install

Requirements: macOS 14 or later on Apple silicon (16 GB of memory or more recommended).

1. Open `OpenComs-<version>.dmg` and drag **OpenComs** onto **Applications**.
2. Open OpenComs from Applications. It lives in the menu bar; choose **Open** to see the window.
3. Give it access to your files: **System Settings › Privacy & Security › Full Disk Access › OpenComs**, then quit
   OpenComs from the menu bar and open it again. The setup screen shows which folders are still blocked.
4. On the setup screen, download the AI models (about 8 GB, once) and press **Learn my filing style**.

Everything it needs is inside the app: its own copies of Node.js and the Ollama engine. Nothing else gets installed.
If Ollama is already running on your Mac, OpenComs uses it and shares its downloaded models.

There are no published downloads yet; build the disk image yourself (see Development): `npm run dist`.

### Models

| Role | Default | Alternatives (Settings) |
|---|---|---|
| Deciding where things go | `gemma4:12b` | `gemma4:e4b` (faster), `gemma4:26b-a4b` (more accurate) |
| Understanding content | `qwen3-embedding:0.6b` (multilingual) | `embeddinggemma-2:270m`, `bge-m3` |

The setup screen shows the engine version and checks for a newer one on request; a new engine ships with the next
OpenComs build (each build bundles the newest Ollama release). Models are re-pulled to their newest version on request.

Some networks block the servers Ollama downloads models from (Cloudflare R2): `ollama pull` then fails with
`dial tcp …: i/o timeout`. When that happens, the setup screen downloads the same weights from the
official Google and Qwen pages on Hugging Face instead (for example `hf.co/google/gemma-4-12B-it-qat-q4_0-gguf`) and
switch the setting to that name.

## Development

Building needs Xcode (or its Command Line Tools) and Node.js 24+.

```bash
npm install
npm run build:helper     # Swift helper: PDF text, OCR, Trash, iCloud flags
npm run dev              # server on :4545 (auto-restart) + UI on :5173; uses Homebrew's Ollama if no app is running
npm test                 # apply/undo/safety tests on throwaway folders
npm run typecheck
npm run build:app        # build/OpenComs.app, self-contained
npm run dist             # build/OpenComs-<version>.dmg
```

`build:app` downloads the newest official Node.js (nodejs.org) and Ollama (GitHub releases) builds, checks their SHA-256
sums, and bundles their Apple silicon parts in `Contents/Helpers`; both keep their publishers' signatures. Downloads are
cached in `build/cache`.

Layout:

```
native/   Swift: OpenComs (menu-bar app, starts the bundled server and engine, owns the privacy grant)
          opencoms-helper (PDFKit, Vision OCR, Finder Trash, iCloud/where-from metadata)
server/   Node running TypeScript directly; built-in SQLite; no runtime npm dependencies
  scanner.ts     inventory of Desktop/Downloads (top level) and the library (full tree)
  profile.ts     folder cards + embeddings + the written filing rules
  classify.ts    shortlist folders by similarity, let the model pick, add guardrails
  restructure.ts library clean-up suggestions (phase 4)
  executor.ts    journaled apply / undo
  learning.ts    your accept/edit/reject decisions → examples and rules
  watcher.ts     new-file suggestions
web/      React UI shown inside the app window
scripts/  build-app.sh, build-dmg.sh, fetch-runtimes.sh, make-icon.swift (draws the app icon)
```

Data lives in `~/Library/Application Support/OpenComs` (`organizer.sqlite`, `settings.json`, `logs/`). Models live
where Ollama keeps them, `~/.ollama/models`.

**Full Disk Access and rebuilds:** an ad-hoc signed build gets a new signature each time, so macOS asks again. To keep
the grant, create a code-signing certificate named e.g. "OpenComs Local" in Keychain Access (Certificate Assistant ›
Create a Certificate › Code Signing) and build with `SIGN_IDENTITY="OpenComs Local" ./scripts/build-app.sh`.

## License

MIT
