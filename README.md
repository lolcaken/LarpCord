# LarpCord Client

**LarpCord Client** is a fast, debloated, ultra-low-RAM fork of [Endcord](https://github.com/Endcord/Endcord), a Discord client mod. It loads with the official Discord app (or runs against Discord on the web) and adds plugins, themes, a settings panel and a control center inside Discord — with an aggressive focus on memory, startup time and frame-time.

LarpCord Client keeps the entire upstream feature set: all **484 plugins**, every setting, keybind, theme/QuickCSS editor, voice and WebRTC call, screen share, notification, updater and boot guard. Nothing was removed to make it faster; only dead weight was, and the hot paths were rewritten.

### Credits

LarpCord Client stands on three projects, and this work would not exist without them:

- **[Endcord](https://github.com/Endcord/Endcord)** — the direct upstream of this fork. Its architecture, plugin set, installers, updater and design are the foundation of everything here.
- **[Vencord](https://github.com/Vendicated/Vencord)** — the original project Endcord forked, and the source of the webpack patcher, plugin API and settings architecture.
- **[Equicord](https://github.com/Equicord/Equicord)** — the plugin-heavy Vencord fork whose plugins and conventions Endcord inherited.

LarpCord Client is licensed **GPL-3.0-or-later**, the same as its upstreams. Every original copyright notice is preserved.

---

## What is different in this fork

| Area | What LarpCord Client does |
|---|---|
| **Brand** | `LarpCord` / `larpcord` everywhere: window and installer titles, `larpcord://` protocol, `LARPCORD_*` environment variables, `%APPDATA%\LarpCord`, `~/.config/LarpCord`, package and module names, locales, browser manifests. |
| **Memory** | Smart memory trim on blur/minimize and system memory pressure, full Monaco editor teardown on close, bounded LRU caches where a `Map` used to be cleared wholesale, `WeakMap`-memoised badge wrappers, revoked `blob:` theme and image URLs, hard-capped notification log. |
| **Startup** | Theme Library, Theme Studio presets, the Toolbox/Control Center and the New Plugins manager load on first use instead of at boot; translation tables and plugin chunks stay out of the startup script. |
| **Frame time** | The blocking synchronous `XMLHttpRequest` telemetry sniff is gone, one shared update check instead of two, precompiled i18n replacers, zero-allocation word counting, batched DOM scans, coalesced settings disk writes, and `?screen`-scoped CSS so Discord's main DOM matches far fewer rules. |
| **Low-end mode** | Automatic and manual "Potato PC" mode for 4 GB / dual-core laptops: capped caches and V8 heap, tighter background throttling, heavier idle trims, and GPU-heavy UI effects switched off while every control, theme and plugin keeps working. |

Everything above is additive. Any feature that existed in Endcord 4.1.3 exists here and behaves the same.

---

## Platforms

| Platform | What LarpCord Client runs in | How to get it |
|---|---|---|
| Windows 10/11 | Discord Stable, PTB and Canary | `LarpCordInstaller.exe` |
| macOS | Discord, PTB or Canary in Applications | `install.sh`, or the installer app `LarpCordInstaller-macOS.zip` |
| Linux | Discord's official `.deb`, `.tar.gz` and Flatpak (not Snap) | `install.sh` or `linux/gui.py` |
| Browser | Discord on the web in Chrome, Edge, Brave, Opera and other Chromium browsers | `LarpCordWeb.zip` (unpacked extension) |
| Browser | Any Chromium browser with a userscript manager | Tampermonkey userscript `dist/LarpCord.user.js` |
| Endcord Desktop (Windows) | Endcord's own Electron shell around Discord's web app | supported as-is — see [Desktop shell interop](#desktop-shell-interop) |

---

## Install (beginner friendly)

Close Discord completely before installing, then start it again when the installer finishes.

### 1. The quickest way: the LarpCord Client Installer

**Windows 10/11**

1. Download `LarpCordInstaller.exe` from the [latest release](https://github.com/lolcaken/LarpCord/releases/latest).
2. If your browser blocks the download, use `LarpCordInstaller.zip` instead — same installer inside.
3. Run it, choose **Install LarpCord Client**, tick the Discord installs you want patched, and start Discord.
4. When Discord updates itself, run the installer again and choose **Repair LarpCord Client**.

**macOS**

Easiest with Terminal:

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/lolcaken/LarpCord/main/install.sh)"
```

Or use the app: download `LarpCordInstaller-macOS.zip`, unzip, and open **LarpCord Client Installer**. Pick Install / Repair / Uninstall from its dialogs.

If macOS blocks the change, open **System Settings → Privacy & Security → App Management**, enable Terminal (or the installer), reopen it and try again.

**Linux**

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/lolcaken/LarpCord/main/install.sh)"
```

A GTK/browser GUI is included for people who prefer clicking:

```sh
python3 linux/gui.py
```

Flatpak, `.deb` and `.tar.gz` Discord installs are supported. Snap is not.

The installers verify every file against the release checksums and, where `openssl` is available, against the signed `version.json` — set `LARPCORD_ALLOW_UNSIGNED=1` only if you understand the trade-off.

### 2. Build and inject from source

Requirements: **Node.js 22 or newer** and **pnpm 11**.

```sh
git clone https://github.com/lolcaken/LarpCord.git
cd LarpCord
pnpm install
pnpm buildStandalone
pnpm inject
```

`pnpm inject` finds your Discord installs, writes the loader and copies the built files. `pnpm uninject` removes them again. For development, `pnpm watch` rebuilds on save while Discord is open.

Useful scripts:

| Command | What it does |
|---|---|
| `pnpm build` | Desktop + Discord-app bundles |
| `pnpm buildStandalone` | Self-contained build with everything inlined |
| `pnpm buildWebStandalone` | Browser extension and userscript builds |
| `pnpm test` | Full type, lint, quality-ratchet and behaviour matrix |

### 3. Browser extension and userscript

**Chromium (Chrome, Edge, Brave, Opera, Vivaldi)**

1. Download `LarpCordWeb.zip` from the [latest release](https://github.com/lolcaken/LarpCord/releases/latest) and unzip it somewhere permanent.
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the unzipped folder.
5. Reload `discord.com`.

**Firefox**

Firefox requires Mozilla-signed extensions. Unsigned builds work in Developer Edition or Nightly with `xpinstall.signatures.required` set to `false`; see [`browser/FIREFOX.md`](browser/FIREFOX.md). Signed store builds are not published yet.

**Tampermonkey / Violentmonkey userscript**

```sh
pnpm install
pnpm buildWebStandalone
```

Then drag `dist/LarpCord.user.js` into your userscript manager and open `discord.com`. The userscript build is a supported target (`IS_USERSCRIPT`) and loads every plugin the desktop build does, minus the native-only desktop features.

---

## Potato / Low-End Laptop Mode

LarpCord Client detects weak hardware itself: **6 GB of RAM or less**, or **4 CPU threads or less**, turns low-end mode on automatically. You can also force it either way.

**From the UI:** Settings → **LarpCord** → **Main** → **Low-end mode (Potato PC)**. Set it to *Auto* (default), *On*, or *Off*. Takes effect on the next start; the toggle also turns on reduced-motion UI effects immediately.

**From the environment:**

```sh
LARPCORD_LOW_END=1 discord      # force on
LARPCORD_LOW_END=0 discord      # force off
```

What it changes, with every feature still working:

- V8 heap capped (`--max-old-space-size`, `--optimize-for-size`) so Chromium can't balloon into the pagefile on a 4 GB machine.
- Disk and media caches capped (`--disk-cache-size`, `--media-cache-size`), background renderer retention limited.
- Unfocused frame rate lowered through the frame limiter and background throttling kept on; **voice, video and screen share keep their full frame rate while in a call**.
- More frequent, faster idle memory trims when minimized or unfocused.
- Expensive UI compositing (`backdrop-filter` blurs, multi-layer shadows, decorative keyframe animations) disabled on LarpCord's own screens, also applied automatically when the OS asks for `prefers-reduced-motion`. Themes, controls, plugins and voice are untouched.

### Playing a game in the foreground

LarpCord is built to cost a fullscreen game nothing. Chromium's background throttling stays on, so a window that is minimized or fully covered stops producing frames on its own; an unfocused but still visible window is held to a few frames a second by the frame limiter instead of sixty, and its decorative animations pause until it is focused again. The gateway connection, notifications and any call you are in are not throttled: voice, video and screen-share processes keep running at full rate.

That means Minecraft, Roblox or any other borderless game gets the CPU and GPU to itself, and LarpCord is instantly smooth again the moment you alt-tab back.

### Environment variables

| Variable | Purpose |
|---|---|
| `LARPCORD_USER_DATA_DIR` | Settings/themes folder (default `%APPDATA%\LarpCord`, `~/.config/LarpCord`, `~/Library/Application Support/LarpCord`) |
| `LARPCORD_LOW_END` | `1` / `0` to force low-end mode |
| `LARPCORD_DESKTOP_DATA_DIR` | Profile folder for the Endcord Desktop shell |
| `LARPCORD_UPDATE_KEY` | Path to the signing key used when publishing a release |
| `LARPCORD_VERSION_URL` | Override the update manifest URL |
| `LARPCORD_SITE_VERSION_URL` | Override the site manifest URL (installers) |
| `LARPCORD_ALLOW_UNSIGNED` | Skip signature verification in `install.sh` (checksums are still enforced) |
| `LARPCORD_DESKTOP_MANIFEST_URL` | Point desktop-build updates at your own manifest |

Older `ENDCORD_*` names are still read as a fallback, so existing scripts keep working.

---

## Migrating from Endcord

On first start, if a `LarpCord` data folder does not exist and an `Endcord` one does, LarpCord Client **copies** it (read-only migration — the Endcord folder is never moved or deleted). Settings, themes, QuickCSS, plugin configuration and the notification log come along.

Renamed plugin keys are mapped automatically: `EndcordToolbox` → `LarpCordToolbox`, `HideEndcord` → `HideLarpCord`. The IndexedDB store is copied once from `EndcordData` to `LarpCordData`, and legacy `localStorage` keys are mirrored to their new names. Nothing is deleted, so switching back to Endcord still works.

---

## Desktop shell interop

The desktop app around Discord's web app — *Endcord Desktop* — is developed in a separate repository ([`Endcord/EndcordDesktop`](https://github.com/Endcord/EndcordDesktop)). LarpCord Client builds a compatible desktop renderer and keeps the artefact names that shell loads (`endcordDesktopMain.js`, `endcordDesktopPreload.js`, `endcordDesktopRenderer.js`, `endcordDesktopRenderer.css`) as a **frozen interop contract**, along with the shell's `EndcordDesktop.exe` and `EndcordDesktopTrim.exe`. Renaming them would break every existing desktop install, so the branding stops at the source tree.

The same applies to the updater: `version.json` is signed, and LarpCord Client ships its own signing public key (`src/main/updater/updateKey.pem`). Release manifests for LarpCord itself come from `lolcaken/LarpCord`; desktop builds keep reading the shell's own signed manifest unless you set `LARPCORD_DESKTOP_MANIFEST_URL`.

### Run your build inside the installed shell

A shell installed from Endcord Desktop ships Endcord's own four files, so launching it shows Endcord, not LarpCord. To point it at this build:

```sh
pnpm buildStandalone
pnpm installDesktop
```

`pnpm installDesktop` finds the shell (`%LOCALAPPDATA%\Programs\Endcord Desktop\resources\app` on Windows; set `LARPCORD_DESKTOP_APP` for another location), backs its four files up to `LarpCord/backups/desktop-app-<time>`, copies the built ones in and drops a stale renderer startup cache. The shell's own `main.js` and `preload.js` are untouched, so uninstalling the shell or running its setup again restores it. Restart Endcord Desktop afterwards — the window then runs LarpCord, with its settings tab, toolbox, themes and plugins.

---

## Security

- Every update is checked against a signed manifest and per-file SHA-256 before it is installed.
- The boot guard reverts a release that fails to start, and safe mode starts without plugins.
- IPC goes through a single validated gate; only Discord's own origins receive the native API.
- CSP overrides are explicit, per-domain and visible in the settings.

See [`SECURITY.md`](SECURITY.md) for reporting a vulnerability, and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how the pieces fit together.

## License

GPL-3.0-or-later. LarpCord Client is a fork of Endcord, which is a fork of Vencord; all upstream copyright notices are retained in full.
