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
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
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

// The shell writes these shortcuts itself, so its bundled main.js is rebranded to LarpCord names once
const SHORTCUT_FILE = "LarpCord Desktop.lnk";
const LEGACY_SHORTCUT_FILE = "Endcord Desktop.lnk";
// The shell's own userData (settings, window state, caches). Kept apart from LarpCord's mod data in %APPDATA%\LarpCord
const USER_DATA_DIR = "LarpCord Desktop";
const LEGACY_USER_DATA_DIR = "Endcord Desktop";
const BRAND_MARK = "/*LarpCord brand*/";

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

const appData = process.env.APPDATA ?? join(homedir(), ".config");

/** The shell's old userData, copied before its package.json name changes where Chromium looks for it */
function migrateUserData() {
    const from = join(appData, LEGACY_USER_DATA_DIR);
    const to = join(appData, USER_DATA_DIR);
    if (!existsSync(from) || from === to) return;
    mkdirSync(to, { recursive: true });
    for (const name of ["desktop-settings.json", "window-state.json"]) {
        if (existsSync(join(from, name)) && !existsSync(join(to, name))) {
            copyFileSync(join(from, name), join(to, name));
        }
    }
}

/** Windows reads the app's name from package.json (productName) and Task Manager from the exe's VersionInfo */
function brandPackage() {
    const file = join(appDir, "package.json");
    if (!existsSync(file)) return;
    try {
        const pkg = JSON.parse(readFileSync(file, "utf8"));
        if (pkg.productName === "LarpCord" && pkg.description === "LarpCord Desktop") return;
        const backup = `${file}.endcord`;
        if (!existsSync(backup)) copyFileSync(file, backup);
        pkg.productName = "LarpCord";
        pkg.description = "LarpCord Desktop";
        writeFileSync(file, `${JSON.stringify(pkg, null, 4)}\n`);
    } catch (e) {
        console.warn(`Couldn't brand package.json: ${e instanceof Error ? e.message : e}`);
    }
}

// VS_VERSIONINFO is a tree of DWORD-aligned nodes, generated here so the exe keeps working version APIs
const utf16 = text => Buffer.from(`${text}\0`, "utf16le");
const pad4 = buffer => {
    const missing = (4 - buffer.length % 4) % 4;
    return missing ? Buffer.concat([buffer, Buffer.alloc(missing)]) : buffer;
};
function versionNode(key, valueLength, type, value, children) {
    const head = Buffer.alloc(6);
    head.writeUInt16LE(0, 0);
    head.writeUInt16LE(valueLength, 2);
    head.writeUInt16LE(type, 4);
    let body = Buffer.concat([head, utf16(key)]);
    body = pad4(body);
    if (value) body = pad4(Buffer.concat([body, value]));
    if (children?.length) body = pad4(Buffer.concat([body, ...children]));
    body.writeUInt16LE(body.length, 0);
    return body;
}
function versionStrings(strings) {
    const stringsNode = strings.map(([key, value]) => {
        const text = utf16(value);
        let node = Buffer.concat([Buffer.alloc(6), utf16(key)]);
        node = pad4(node);
        node = Buffer.concat([node, text]);
        node = pad4(node);
        node.writeUInt16LE(node.length, 0);
        node.writeUInt16LE(value.length + 1, 2);
        node.writeUInt16LE(1, 4);
        return node;
    });
    return versionNode("StringFileInfo", 0, 1, null, [versionNode("040904b0", 0, 1, null, stringsNode)]);
}
function versionInfoBlob(version) {
    const [major, minor, patch] = version.split(".").map(Number);
    const fixed = Buffer.alloc(52);
    fixed.writeUInt32LE(0xfeef04bd, 0);
    fixed.writeUInt32LE(0x00010000, 4);
    fixed.writeUInt32LE((major << 16) | (minor ?? 0), 8);
    fixed.writeUInt32LE((patch << 16) | 0, 12);
    fixed.writeUInt32LE((major << 16) | (minor ?? 0), 16);
    fixed.writeUInt32LE((patch << 16) | 0, 20);
    fixed.writeUInt32LE(0x3f, 24);
    fixed.writeUInt32LE(0x40004, 32);
    fixed.writeUInt32LE(1, 36);
    const strings = versionStrings([
        ["CompanyName", "LarpCord"],
        ["FileDescription", "LarpCord"],
        ["FileVersion", version],
        ["InternalName", "LarpCord"],
        ["OriginalFilename", "EndcordDesktop.exe"],
        ["ProductName", "LarpCord"],
        ["ProductVersion", version]
    ]);
    return versionNode("VS_VERSION_INFO", 52, 0, fixed, [strings]);
}

/** Replaces the exe's version resource; it is unsigned, so no signature is invalidated. Backed up first */
function brandExecutable() {
    if (process.platform !== "win32") return;
    const exe = join(dirname(appDir), "..", "EndcordDesktop.exe");
    if (!existsSync(exe)) return;

    // A mapped image can't be updated in place. The next install after a full quit does it
    try {
        const running = execFileSync("tasklist", ["/FI", "IMAGENAME eq EndcordDesktop.exe", "/NH"], { encoding: "utf8", windowsHide: true });
        if (running.includes("EndcordDesktop.exe")) {
            console.warn("Endcord Desktop is running, so its exe keeps Endcord's Task Manager name until the next install after a full quit.");
            return;
        }
    } catch { }

    const version = (() => {
        try {
            return JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")).version ?? "1.0.0";
        } catch {
            return "1.0.0";
        }
    })();
    if (!/^\d+\.\d+\.\d+$/.test(version)) return;

    const current = readFileSync(exe);
    // Already branded: the version resource's FileDescription is the marker Task Manager shows
    if (current.includes(Buffer.from("LarpCord\0", "utf16le"))) return;

    const backup = `${exe}.endcord`;
    if (!existsSync(backup)) {
        try {
            copyFileSync(exe, backup);
        } catch (e) {
            console.warn(`Couldn't back up the shell exe, leaving its name alone: ${e instanceof Error ? e.message : e}`);
            return;
        }
    }

    const blob = versionInfoBlob(version).toString("base64");
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LarpCordVersion {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort language, byte[] data, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EndUpdateResource(IntPtr update, bool discard);
    public static void Write(string file, byte[] data) {
        IntPtr handle = BeginUpdateResource(file, false);
        if (handle == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        bool ok = false;
        try {
            ok = UpdateResource(handle, (IntPtr)16, (IntPtr)1, 0x0409, data, (uint)data.Length);
            if (!ok) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        } finally {
            EndUpdateResource(handle, !ok);
        }
    }
}
"@
[LarpCordVersion]::Write('${exe.replace(/'/g, "''")}', [Convert]::FromBase64String('${blob}'))
`;
    try {
        execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], { stdio: "ignore", timeout: 60_000 });
        const shown = execFileSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.FileDescription`], { encoding: "utf8", timeout: 20_000 }).trim();
        if (shown !== "LarpCord") throw new Error(`VersionInfo still says "${shown}"`);
        console.log("Renamed the shell exe's VersionInfo to LarpCord (backup: EndcordDesktop.exe.endcord)");
    } catch (e) {
        try {
            copyFileSync(backup, exe);
        } catch { }
        console.warn(`Couldn't rename the shell exe's VersionInfo, so it keeps Endcord's name: ${e instanceof Error ? e.message.trim().split("\n")[0] : e}`);
    }
}

// The shell names its shortcuts after itself and follows its own "App icon" setting. Rename the shortcuts it writes to
// LarpCord (so Windows search finds "LarpCord") and put its icon choice back on the LarpCord mark.
function brandShell() {
    migrateUserData();

    const mainJs = join(appDir, "main.js");
    if (existsSync(mainJs)) {
        const original = readFileSync(mainJs, "utf8");
        const backup = join(appDir, "main.js.endcord");
        if (!existsSync(backup)) copyFileSync(mainJs, backup);

        let patched = original;
        if (!patched.includes(BRAND_MARK)) {
            // app.setName names the window/taskbar entry; an explicit userData keeps the settings the old package.json
            // name left in %APPDATA%\Endcord Desktop, and keeps Chromium's caches out of LarpCord's mod data
            const bootstrap = `${BRAND_MARK}require("electron").app.setName("LarpCord");`
                + `require("electron").app.setPath("userData",require("path").join(require("electron").app.getPath("appData"),"${USER_DATA_DIR}"));`;
            patched = patched.replace('"use strict";', `"use strict";${bootstrap}`);
        }
        patched = patched
            .replaceAll(LEGACY_SHORTCUT_FILE, SHORTCUT_FILE)
            .replaceAll('setToolTip("Endcord")', 'setToolTip("LarpCord")')
            .replaceAll("Endcord \\xB7 ", "LarpCord \\xB7 ")
            .replaceAll('title:"Endcord"', 'title:"LarpCord"')
            // The shell asks V8 to trade JIT speed for size; LarpCord's own patcher uses the memory ceiling instead, and
            // --optimize-for-size made clicks slower (see src/main/patcher.ts)
            .replace(/appendSwitch\(\s*["']js-flags["']\s*,\s*["']--optimize-for-size["']\s*\)/g,
                'appendSwitch("js-flags","--max-old-space-size=448 --max-semi-space-size=8")')
            // Obsidian Black window background, so the first frame and popouts do not flash the shell's navy
            .replace(/["']#10182a["']/gi, '"#09090c"')
            // Menu labels and the jump list's name ("Open Endcord", "Quit Endcord", localized copies). Skip URLs: a link
            // that happens to contain Endcord must keep pointing where it did
            .replace(/(:\s*"(?![^"]*\/\/)[^"]*?)\bEndcord\b([^"]*")/g, "$1LarpCord$2");
        if (patched !== original) writeFileSync(mainJs, patched);
    }

    brandPackage();
    brandExecutable();

    const desktop = join(appData, USER_DATA_DIR, "desktop-settings.json");
    const legacyDesktop = join(appData, LEGACY_USER_DATA_DIR, "desktop-settings.json");
    const settingsFile = existsSync(desktop) ? desktop : legacyDesktop;
    if (existsSync(settingsFile)) {
        try {
            const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
            if (settings.icon === "discord") {
                settings.icon = "endcord";
                if (settingsFile === legacyDesktop) {
                    mkdirSync(join(appData, USER_DATA_DIR), { recursive: true });
                    writeFileSync(desktop, JSON.stringify(settings));
                } else {
                    writeFileSync(settingsFile, JSON.stringify(settings));
                }
            }
        } catch {
            // A settings file we cannot read is left alone; the icon is cosmetic
        }
    }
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
$legacy = '${LEGACY_SHORTCUT_FILE}'
$name = '${SHORTCUT_FILE}'
$shell = New-Object -ComObject WScript.Shell
$dirs = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'))
foreach ($d in $dirs) {
    $old = Join-Path $d $legacy
    $new = Join-Path $d $name
    if (Test-Path -LiteralPath $old) { Move-Item -LiteralPath $old -Destination $new -Force }
    if (Test-Path -LiteralPath $new) {
        $s = $shell.CreateShortcut($new)
        $s.IconLocation = "$icon,0"
        $s.Description = 'LarpCord Desktop'
        $s.Save()
    }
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

brandShell();
refreshShortcuts();

console.log(`LarpCord is now the shell's mod: ${appDir}`);
console.log("Start Endcord Desktop (or restart it if it is running) to load this build.");
