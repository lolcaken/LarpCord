# LarpCord engineering rules

## Scope and release hygiene

- Respect the task's scope. During a read-only audit, change only the requested project instructions. Do not bump versions, create tags, edit `CHANGELOG.md` or `README.md`, run release or sync scripts, push, or publish.
- Keep `README.md` evergreen. Never add a “What's new” section there. Put release notes in `CHANGELOG.md` and GitHub Releases. Use the in-app What's New card only for releases that need it.
- Preserve the signed update format and the four Discord mod update files: `patcher.js`, `preload.js`, `renderer.js`, `renderer.css`. The separate Endcord Desktop shell depends on the `endcordDesktop*` names. See `docs/ARCHITECTURE.md` and `SECURITY.md`.

## Quality limits

Lower `scripts/quality-baseline.json` only downward, to the exact measured counts after a debloat release cuts size; never raise a value and never run the ratchet with `--update` to fit growth. Exceeding any limit below by one byte or one count fails the gate.

| Metric | Hard limit |
| --- | ---: |
| Startup code in `dist/renderer.js` | 404,480 B (395 KiB) |
| Appended plugin chunk section in `dist/renderer.js` | 3,388,416 B (3,309 KiB) |
| `dist/patcher.js` | 101,376 B (99 KiB) |
| `as any` casts | 196 |
| `eslint-disable` occurrences | 17 |

The ratchet rounds sizes up to whole KiB, applies the script's allowances to the stored bundle baselines, and enforces the other source limits in the JSON without allowances. Measure exact byte headroom using the ratchet's chunk and locale boundaries. Exclude the appended locale section from the renderer and plugin measurements. Do not add net bytes to the startup renderer or add casts or suppressions above the limits. A passing ratchet alone does not establish that startup code stayed the same size.

## Code and UI boundaries

- `src/LarpCord.ts` is the startup renderer. Keep boot, required APIs, shared runtime, and early Discord webpack hooks small. esbuild builds LarpCord, and LarpCord patches Discord's webpack modules at runtime.
- Put new plugin behavior, UI, CSS, and strings in `src/plugins/<name>/`. Keep loading paths lazy where the build allows. Verify actual chunk placement because dependencies, patches, and shared imports can make modules eager. Use existing `?screen` and modal/style helpers for screen-only styles.
- `src/main/index.ts` and `src/main/patcher.ts` build the privileged Electron main process. `src/preload.ts` and `src/LarpCordNative.ts` expose the narrow bridge. Treat renderer input as untrusted. Validate IPC sender and payload, use `handleIpc` for invokes, preserve origin checks and isolation, and keep any editor exception limited to that window and the calls it needs. Preserve update signatures, file hashes, and rollback.
- Use Obsidian and Crimson for LarpCord UI. Surfaces: `#0c0c0f`, `#131318`, `#1a1a22`. Borders: `#24242e`, `#2c2c38`. Text: `#f2f2f5`. Accents: `#dc2626`, `#fca5a5`. Apply the palette to the outer dialog when Discord renders the shell. Avoid default slate `#1e1f22` and blurple `#5865f2` on custom UI.

## Verification

Use the repository's pinned package manager and a supported Node version. Build fresh standalone artifacts when `dist/` is missing or stale. The public checkout tracks release artifacts, so use an isolated checkout or preserve and restore the original tracked bytes during verification.

```sh
pnpm buildStandalone
pnpm testTsc && pnpm lint && pnpm lint-styles && pnpm testQuality && pnpm testChunks && pnpm testSecurity && pnpm testUi && pnpm testDesktop && pnpm testRules && pnpm testFuzz && pnpm testWebpack && pnpm testWeb && pnpm testSharing && node scripts/qualityRatchet.mjs --bundle
git diff HEAD -- scripts/quality-baseline.json
git status --short
```

Run the bundle ratchet against every release build before signing or publishing. Report each requested gate, exact bundle sizes, and any checks skipped by the scripts. In particular, `testDesktop` can exit successfully with no tests when `test/desktop.mjs` is absent.

- **Renderer:** Inspect startup imports, unused strings and helpers, and plugin or CSS code in the startup graph. Verify references and measure a before/after standalone build before claiming savings.
- **Crash resilience:** Check at most 100 error records, 10-second deduplication, token/API key/webhook/home-path redaction before storage and copying, stack attribution, the five runtime errors in 10 seconds circuit breaker and FAULTED badge, ErrorBoundary recovery, and DataStore read/write failure behavior.
- **ServerFriends:** Check whole-server Mode B against actual Gateway roster delivery (`requestMembers` and `GUILD_MEMBERS_CHUNK`), including late chunks and partial coverage. Check the under-10 ms cache pre-pass, the 24-hour bounded DataStore LRU cache, two workers with 650–850 ms profile dispatch spacing, 429 pause and resume, cancellation, and the scoped outer `[role="dialog"]` Obsidian styling. Treat timing and coverage as measured targets and state any runtime checks that could not be run.
- **Electron and release integrity:** Review V8 heap/cache settings, `contextIsolation`, `sandbox`, preload and IPC handlers, and integrity checks for external assets. Distinguish injected Discord settings from the external Endcord Desktop shell when reporting results.
