/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Puts this build's desktop bundles into the standalone Electron shell (Endcord Desktop), so launching its exe runs
// LarpCord instead of the shell's own Endcord files.
//
//   pnpm buildStandalone && node scripts/installDesktopLocal.mjs
//
// The shell loads resources/app/endcordDesktopMain.js, endcordDesktopPreload.js, endcordDesktopRenderer.js and
// endcordDesktopRenderer.css (its own main.js/preload.js stay). Those four are replaced here after backing the old ones
// up, and the renderer startup cache is dropped so a stale one from another build can't be used. The shell itself is
// not modified, so uninstalling it or its next setup run puts it back.
//
// The shell's own icon files (the ones its "App icon" setting puts on the taskbar, in the tray and on shortcuts) are
// replaced with this build's crimson LC mark as well, and shortcuts that already point at the exe get the new icon.
//
// LARPCORD_DESKTOP_APP points at another shell's resources/app folder.

import { execFileSync } from "child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "fs";
import { homedir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const ICON_ICO = join(ROOT, "assets", "app_icon.ico");
const ICON_PNG = join(ROOT, "assets", "app_icon.png");

const FILES = [
    "endcordDesktopMain.js",
    "endcordDesktopPreload.js",
    "endcordDesktopRenderer.js",
    "endcordDesktopRenderer.css"
];

function shellCandidates() {
    const explicit = process.env.LARPCORD_DESKTOP_APP;
    if (explicit) return [resolve(explicit)];

    const home = homedir();
    if (process.platform === "win32") {
        return [
            join(process.env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Programs", "Endcord Desktop", "resources", "app"),
            join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Endcord Desktop", "resources", "app")
        ];
    }
    if (process.platform === "darwin") {
        return [join("/Applications", "Endcord Desktop.app", "Contents", "Resources", "app")];
    }
    return [join(home, ".local", "share", "endcord-desktop", "resources", "app")];
}

const appDir = shellCandidates().find(dir => existsSync(join(dir, "main.js")));
if (!appDir) {
    console.error("No Endcord Desktop installation found. Install it first, or set LARPCORD_DESKTOP_APP to its resources/app folder.");
    process.exit(1);
}

const missing = FILES.filter(name => !existsSync(join(DIST, name)));
if (missing.length) {
    console.error(`dist/ is missing ${missing.join(", ")}. Run: pnpm buildStandalone`);
    process.exit(1);
}

const ours = "// LarpCord ";
const first = readFileSync(join(appDir, FILES[0]), "utf8").slice(0, ours.length);
if (first !== ours) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = join(process.env.APPDATA ?? join(homedir(), ".config"), "LarpCord", "backups", `desktop-app-${stamp}`);
    mkdirSync(backup, { recursive: true });
    for (const name of FILES) {
        if (existsSync(join(appDir, name))) copyFileSync(join(appDir, name), join(backup, name));
        const legal = `${name}.LEGAL.txt`;
        if (existsSync(join(appDir, legal))) copyFileSync(join(appDir, legal), join(backup, legal));
    }
    console.log(`Backed up the shell's current files to ${backup}`);
}

for (const name of FILES) copyFileSync(join(DIST, name), join(appDir, name));
// A startup cache made for another build would be ignored anyway; dropping it makes the first start after a swap clean
const startupCaches = readdirSync(appDir).filter(name => name.startsWith("endcordDesktopRenderer") && name.endsWith(".startup.cache"));
for (const name of startupCaches) rmSync(join(appDir, name), { force: true });

// The shell reads these two when the "LarpCord logo" app icon is selected
for (const [from, to] of [[ICON_ICO, "icon.ico"], [ICON_PNG, "icon.png"]]) {
    if (existsSync(from)) copyFileSync(from, join(appDir, to));
}

// Shortcuts made by an earlier install still point at the old embedded icon; point them at the file instead
function refreshShortcuts() {
    if (process.platform !== "win32") return;
    const exe = join(dirname(appDir), "..", "EndcordDesktop.exe");
    // The copy beside the app, not this repository, so moving the checkout doesn't break the shortcut
    const icon = join(appDir, "icon.ico");
    if (!existsSync(icon)) return;
    const script = `
$ErrorActionPreference = 'SilentlyContinue'
$icon = '${icon.replace(/'/g, "''")}'
$exe = '${exe.replace(/'/g, "''")}'
$shell = New-Object -ComObject WScript.Shell
$dirs = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'))
foreach ($d in $dirs) {
    Get-ChildItem -LiteralPath $d -Filter *.lnk -Recurse | ForEach-Object {
        $s = $shell.CreateShortcut($_.FullName)
        if ($s.TargetPath -ieq $exe) { $s.IconLocation = "$icon,0"; $s.Save() }
    }
}`;
    try {
        execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], { stdio: "ignore", timeout: 20_000 });
    } catch {
        // A shortcut left alone still works, its icon just stays as it was
    }
}

refreshShortcuts();

console.log(`LarpCord is now the shell's mod: ${appDir}`);
console.log("Start Endcord Desktop (or restart it if it is running) to load this build.");
