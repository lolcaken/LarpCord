# Contributing to LarpCord

Thanks for helping build LarpCord. This document covers the setup, the rules that keep the client fast and compatible, and the pull-request workflow.

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md), never in a public issue.

## Requirements

- **Node.js 22 or newer** (`scripts/checkNodeVersion.js` enforces it)
- **pnpm 11** (the repo pins `11.9.0`; newer 11.x works and prints a version warning)
- A Discord install (Stable, PTB or Canary) for runtime testing, and optionally Endcord Desktop for the shell integration

Corepack is the simplest way to match the pinned pnpm:

```sh
corepack enable
corepack install
```

## Set up

```sh
git clone https://github.com/lolcaken/LarpCord.git
cd LarpCord
pnpm install
```

Recommended loop:

```sh
pnpm watch        # rebuild on save
pnpm inject       # write the loader into detected Discord installs
pnpm uninject     # remove it again
```

## Build commands

| Command | Output |
|---|---|
| `pnpm buildStandalone` | Standalone Discord patcher, renderer, preload, desktop-shell artefacts and CSS |
| `pnpm buildWebStandalone` | Chromium extension, Firefox extension and userscript |
| `pnpm installDesktop` | Copy the desktop build into the installed Endcord Desktop shell |
| `pnpm build` | Local (non-standalone) desktop and Discord bundles |
| `pnpm test` | Full build, type, lint, quality, behaviour, security, chunk, mutation and fuzz suite |

`pnpm buildStandalone` writes the four shipped files to `dist/`: `patcher.js`, `preload.js`, `renderer.js`, `renderer.css`. `pnpm buildStandalone` also writes the desktop renderer (`endcordDesktopRenderer.js`) and main/preload bundles used by `pnpm installDesktop`.

## Hard invariants

These are not style preferences. Breaking them breaks installed clients, updates or the desktop shell.

### 1. Endcord Desktop interop is frozen

Keep these names and formats exactly as they are:

| Contract | Why |
|---|---|
| `endcordDesktopMain.js`, `endcordDesktopPreload.js`, `endcordDesktopRenderer.js`, `endcordDesktopRenderer.css` | The shell's `main.js` hard-codes these four filenames |
| `EndcordDesktop.exe`, `EndcordDesktopTrim.exe` | Shell binaries; `src/main/memoryTrim.ts` invokes the trim helper by path |
| `ecp1 ` prefix in `src/plugins/customProfile/sharing.ts` | Wire format for shared CustomProfile payloads |
| `--ec-*` CSS custom properties | User themes and LarpCord's own styles target them |

All user-facing text still says LarpCord. The interop names above are the exception.

### 2. Bundle budgets and verification must pass

`scripts/quality-baseline.json` is a ratchet: numbers may go down, never up. Do not loosen the baseline to make a change fit. The relevant suite is:

```sh
pnpm testTsc
pnpm lint
pnpm lint-styles
pnpm testQuality
pnpm testChunks
pnpm testSecurity
pnpm testDesktop
```

`pnpm test` also runs the rules, mutation, sharing, webpack and fuzz checks plus `generatePluginJson`. A pull request should pass the full suite; `testQuality` and `testChunks` require a fresh `pnpm buildStandalone`.

### 3. Keep the design system

LarpCord uses **Obsidian Black** (`#09090c`), panel `#101015`, and **Crimson** (`#dc2626`, lighter `#ef4444`). Use the existing `--ec-*` tokens or Discord variables; do not hard-code a second palette. LarpCord-owned UI must remain usable in pixel mode, low-end mode and `prefers-reduced-motion`.

### 4. Protect startup and frame time

- Do not add unthrottled timers, intervals or `requestAnimationFrame` loops. Background work must pause or slow when unfocused and must never run while a capped window is idle.
- Do not add synchronous filesystem reads or directory walks to the startup path (`src/preload.ts`, `src/plugins/pluginChunkLoader.ts`, `src/main/patcher.ts`, `src/main/index.ts`). One small read that avoids a blocking IPC is fine; loops are not.
- Keep plugin code lazy. Non-required plugins must not load or start synchronously on boot.
- Do not force GPU layers, filters or `backdrop-filter` on LarpCord surfaces; prefer containment, solid surfaces and cheap transitions.

### 5. Updates and IPC are security boundaries

- Never commit or log the release signing key. The public key in `src/main/updater/updateKey.pem` is the only key material that belongs in the repo.
- New IPC goes through `handleIpc` / the existing validation gate. Do not expose native APIs to non-Discord origins.
- Update manifests keep ECDSA P-256 signatures and per-file SHA-256. Do not weaken a check to make a test pass.

## Plugin development

Create a folder under `src/plugins/<pluginName>/`, export `definePlugin({ ... })`, and declare settings with `definePluginSettings`.

- Use `StartAt.Init` or `StartAt.DOMContentLoaded` only when the plugin truly needs that early moment. The default `WebpackReady` stage is batched.
- Prefer `managedStyle` or plugin CSS modules over inline style injection.
- Do not bundle heavy dependencies for small helpers; the ratchet will fail.
- No token loggers, selfbots, raid tools, mass deleters, snipers, deceptive voice manipulation, or sending user data to unverified servers.
- Patches must target stable patterns, not brittle minified identifiers. Include a predicate when Discord ships variants.

## Translations

LarpCord ships English, Turkish, Russian, Spanish and French under `src/utils/i18n/locales`. New user-facing strings need an entry in `en.ts` and should be translated in the other four files. Use `t("Key")` or `useI18n()`; keep hooks inside components.

## Pull requests

1. Branch from `main` with a descriptive name.
2. Keep the diff focused; unrelated cleanups belong in a separate PR.
3. Run the verification suite above and include the commands you ran.
4. Use clear commit messages, for example `fix(toolbox): keep the look ring on the press frame`.
5. In the PR description, explain the behaviour change, add before/after screenshots for UI work, and list runtime verification.

Small documentation fixes are welcome without a build. Runtime changes should be tested in a real client; `pnpm test` alone does not prove the UI feels right.

## Architecture and help

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before touching `src/main`, a `native.ts` or the update path. Questions can go to the [LarpCord Discord](https://discord.gg/larpcord) or a GitHub discussion on the repository.
