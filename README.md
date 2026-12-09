<p align="center">
  <img src="assets/app_logo.png" alt="LarpCord" width="128" />
</p>

<h1 align="center">LarpCord</h1>

<p align="center">
  <strong>A lightweight, performance-first Discord client built for under 950 MB RAM, instant responsiveness, stability, and zero gaming FPS loss.</strong>
</p>

<p align="center">
  <a href="https://github.com/lolcaken/LarpCord/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/lolcaken/LarpCord?style=flat-square&label=release&color=dc2626" /></a>
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/github/license/lolcaken/LarpCord?style=flat-square&color=dc2626" /></a>
  <img alt="Platforms: Windows, Linux, macOS" src="https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-09090c?style=flat-square" />
  <a href="https://github.com/lolcaken/LarpCord/actions/workflows/build.yml"><img alt="Build" src="https://github.com/lolcaken/LarpCord/actions/workflows/build.yml/badge.svg" /></a>
  <a href="https://github.com/lolcaken/LarpCord/actions/workflows/installer.yml"><img alt="Installer checks" src="https://github.com/lolcaken/LarpCord/actions/workflows/installer.yml/badge.svg" /></a>
</p>

---

LarpCord is a hardened, performance-first fork of [Endcord](https://github.com/Endcord/Endcord), the Discord client mod. It keeps the full upstream feature set — plugins, themes, QuickCSS, voice, screen share, the updater and boot guard — and rewrites the hot paths that made the client heavy: startup, memory, frame time and background cost.

| | |
|---|---|
| **Runtime target** | Discord Stable, PTB and Canary on Windows, Linux and macOS; Chromium extension and userscript on the web |
| **Memory footprint** | **698 MB** Discord build, **551 MB** desktop shell (6-run medians). Design target: **under 950 MB** |
| **Gaming & idle mode** | Unfocused window capped at **4 FPS**, animations paused, idle memory trims; voice and screen share keep full rate |
| **Plugins & themes** | **~500 lazy-loaded plugins**, Theme Studio, Theme Library, QuickCSS, per-plugin chunks outside the startup script |
| **Desktop shell interop** | Frozen compatibility with Endcord Desktop (`endcordDesktop*` artefacts, `EndcordDesktop.exe`, `EndcordDesktopTrim.exe`) |
| **Source & license** | TypeScript, Node 22+, pnpm 11, **GPL-3.0-or-later** |

## What's new in 4.1.5

- **Portable profile backups.** The new Profile Backup plugin exports a single `.larpcord` file — enabled plugins, themes, QuickCSS and the Theme Studio design — and imports it back on another machine. The archive only ever carries that allowlist, never settings secrets, tokens, webhook URLs or API keys.
- **Theme share cards.** Paste an `ECS1:` Theme Studio code in chat and anyone with Theme Share Cards sees a preview card (accent, background, font, radius) with an **Apply Theme** button. Codes are decoded through the same validated pipeline Theme Studio uses, so a card can never smuggle CSS in.
- **Server Friends.** See which of your friends in a server are friends with a member — a **Friends in This Server** section in their profile and a **Server Friends** popout in the user menu. Lookups happen only when you click **Check**/Refresh (cached 15 minutes, one request at a time), never in bulk on join.
- **Crash-loop protection.** If the renderer dies abnormally twice within five minutes — even long after a healthy start — the next launch comes up in Safe Mode automatically. Launch with `--safe-mode` any time for a one-shot safe start without touching your settings.
- **Plugin failure badges.** A plugin whose `start()` throws or rejects now shows a **FAILED** badge (with a Disable button) in the Plugins tab, plus one startup notice. Nothing is turned off for you automatically.
- **New plugins.** BetterSearch (extra message-search filters), JumpToTop, MutedServersActivityBadge, ClickableRoles, DraftNavigator (Ctrl+Shift+D cycles draft channels), RecentDMSwitcher (Ctrl+Tab through recent DMs), plus the three features above.

## Why LarpCord?

- **Sub-950 MB multi-process RAM caps.** Chromium caches and the V8 heap are capped, renderer retention and spare processes are trimmed, and idle memory goes back to the OS without touching voice or video.
- **Zero game FPS loss.** A minimized or covered window stops drawing; an unfocused window is held to **4 FPS** while Game Mode can cap it at 15 or 30. The moment you click back, the interface is at full rate again.
- **Instant input wake-up.** Pointer, mouse and keyboard input flush the queued frame immediately, so a capped page never adds a quarter-second to a click.
- **Crimson-accented UI.** A deliberate dark design language across the client, settings, installers and shell, with matching pixel and smooth icon sets.
- **Theme Studio.** Build a full Discord look from accent, background, radius, glass, font and scrollbar controls, or start from ten curated presets.
- **Live performance HUD pill.** The Control Center shows live memory use, freed memory and trim counts while it is open.
- **~500 lazy-loaded plugins.** Required APIs and patched plugins start first; the rest start in small idle batches after the first frame. Plugin code lives in separate chunks, outside the startup script.
- **Low-end mode.** On 6 GB RAM or 4 threads, or when forced, effects, caches, trims and frame caps switch to a "Potato PC" profile without removing a single feature.

## Endcord vs. LarpCord

| Capability | Endcord upstream | LarpCord |
|---|---|---|
| **RAM** | Upstream defaults, no LarpCord caps | **698 MB** Discord build / **551 MB** desktop shell; heap and cache ceilings, idle trims, bounded caches |
| **Startup** | Every enabled plugin starts on webpack-ready | Required APIs and patched plugins start first; the rest run in idle batches after the first frame |
| **Tab click** | Plugin tab draws every card in one pass | Incremental card drawing plus `content-visibility`, so opening Plugins stays responsive |
| **Theme engine** | Stylesheet rebuild lands on the click frame | Rebuild runs after the press frame paints; popover uses a solid surface and contained paint |
| **Background CPU/GPU** | Chromium defaults | 4 FPS unfocused cap, paused animations, Game Mode 15/30 FPS, idle memory trims; voice/video untouched |

LarpCord's figures are measured on the benchmark machine; raw runs live in [`benchmark/`](benchmark/). Startup, tab-click and theme rows describe architectural changes over the upstream codebase this fork started from.

## Quick install

Close Discord completely before installing. Start it again when the installer finishes. Downloads are on the [latest release](https://github.com/lolcaken/LarpCord/releases/latest).

### Windows

1. Download **`LarpCordInstaller.exe`**.
2. Run it and choose **Install LarpCord Client**. Tick the Discord installs to patch (Stable, PTB, Canary).
3. Start Discord. The LarpCord tab and Control Center appear in the title bar.
4. After a Discord update, run the installer again and choose **Repair LarpCord Client**.

The installer is not code-signed, so Windows SmartScreen may warn. Verify it against `installerSha256` in the signed `version.json`, or use `LarpCordInstaller.zip` if the executable download is blocked.

### Linux and macOS

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/lolcaken/LarpCord/main/install.sh)"
```

On macOS you can instead download `LarpCordInstaller-macOS.zip`, unzip it and open **LarpCord Installer**. On Linux, `python3 linux/gui.py` opens a GTK installer for `.deb`, `.tar.gz` and Flatpak Discord installs (Snap is not supported).

### Desktop shell (Windows)

If Endcord Desktop is already installed, point its shell at this build:

```sh
pnpm install
pnpm buildStandalone
pnpm installDesktop
```

`pnpm installDesktop` finds the shell under `%LOCALAPPDATA%\Programs\Endcord Desktop\resources\app`, backs up the files it replaces, copies in the four desktop artefacts and drops a stale renderer startup cache. It also brands the shell's window, tray tooltip, Task Manager name and shortcuts as LarpCord, and moves the shell's own settings to `%APPDATA%\LarpCord Desktop`. Set `LARPCORD_DESKTOP_APP` if the shell lives somewhere else. Restart the shell afterwards.

### Browser

`LarpCordWeb.zip` is an unpacked Chromium extension; `dist/LarpCord.user.js` is a Tampermonkey/Violentmonkey userscript. Firefox requires a signed build or Developer Edition; see [`browser/FIREFOX.md`](browser/FIREFOX.md).

## Build from source & desktop interop

Requirements: **Node.js 22 or newer** and **pnpm 11**.

```sh
git clone https://github.com/lolcaken/LarpCord.git
cd LarpCord
pnpm install
pnpm buildStandalone        # desktop, Discord app and desktop-shell renderer
pnpm buildWebStandalone     # browser extension and userscript
pnpm inject                 # write the loader into detected Discord installs
pnpm installDesktop         # copy the desktop build into the installed shell
```

For development, `pnpm watch` rebuilds on save. `pnpm uninject` removes the loader. The full verification suite is listed in [CONTRIBUTING.md](CONTRIBUTING.md).

### Why the Endcord names stay

Endcord Desktop is a separate Electron shell that loads these exact filenames:

```text
endcordDesktopMain.js
endcordDesktopPreload.js
endcordDesktopRenderer.js
endcordDesktopRenderer.css
```

The shell's `main.js`, `EndcordDesktop.exe` and `EndcordDesktopTrim.exe` are also part of that contract, as are the `ecp1 ` profile-share prefix and the `--ec-*` CSS custom properties that themes and LarpCord's own styles target. Renaming any of them would break existing desktop installs, so the interop layer keeps its names while every user-facing string says LarpCord.

Desktop builds read the shell's own signed manifest. LarpCord's `version.json` is signed with the public key shipped in [`src/main/updater/updateKey.pem`](src/main/updater/updateKey.pem); `LARPCORD_DESKTOP_MANIFEST_URL` can point desktop updates at another manifest.

## Community & documentation

- [CONTRIBUTING.md](CONTRIBUTING.md) — setup, build commands, hard invariants, PR workflow.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — Contributor Covenant v2.1.
- [SECURITY.md](SECURITY.md) — private vulnerability reporting and the security model.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — how the patcher, IPC gate, updater and plugin chunks fit together.
- [Issues](https://github.com/lolcaken/LarpCord/issues) and [Releases](https://github.com/lolcaken/LarpCord/releases).

## Credits & license

LarpCord stands on three projects:

- **[Endcord](https://github.com/Endcord/Endcord)** — the direct upstream: architecture, plugin set, installers, updater and design.
- **[Vencord](https://github.com/Vendicated/Vencord)** — the original project Endcord forked, and the source of the webpack patcher, plugin API and settings architecture.
- **[Equicord](https://github.com/Equicord/Equicord)** — the plugin-heavy Vencord fork whose plugins and conventions Endcord inherited.

LarpCord is licensed **GPL-3.0-or-later**, the same as its upstreams. Every original copyright notice is preserved.
