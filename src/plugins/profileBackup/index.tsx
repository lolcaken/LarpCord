/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled, plugins as Plugins } from "@api/PluginManager";
import { isChoosablePlugin } from "@api/SafeMode";
import { PlainSettings, Settings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { normalizeDesign } from "@plugins/themeStudio/design";
import { Devs } from "@utils/constants";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { saveFile } from "@utils/web";
import { showToast, Toasts } from "@webpack/common";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

const logger = new Logger("ProfileBackup", "#dc2626");

const FORMAT = "larpcord-profile";
const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
const MAX_THEME_BYTES = 1024 * 1024;
const MAX_QUICK_CSS_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 1000;

interface ProfileManifest {
    format: string;
    version: number;
    exportedAt: string;
    enabledPlugins: string[];
    enabledThemes: string[];
    themeLinks: string[];
    themeStudioDesign?: unknown;
}

function toastOk(message: string) {
    showToast(message, Toasts.Type.SUCCESS);
}

function toastFail(e: unknown) {
    logger.error(e);
    showToast(t("Couldn't do that :( {error}", { error: String(e) }), Toasts.Type.FAILURE);
}

/** A theme file name from an archive or settings: a plain .css name, never a path */
function safeThemeName(name: unknown): string | null {
    if (typeof name !== "string") return null;
    const base = name.replaceAll("\\", "/").split("/").pop() ?? "";
    return /^[A-Za-z0-9._ -]+\.css$/i.test(base) && !base.startsWith(".") ? base : null;
}

function stringList(value: unknown, cap: number): string[] {
    if (!Array.isArray(value)) return [];
    return value.filter((v): v is string => typeof v === "string" && v.length <= 4096).slice(0, cap);
}

async function exportProfile() {
    const enabledPlugins = Object.keys(Plugins)
        .filter(name => isChoosablePlugin(name) && isPluginEnabled(name));

    const enabledThemes = stringList(Settings.enabledThemes, 100)
        .map(safeThemeName)
        .filter((n): n is string => n !== null);

    const files: Record<string, Uint8Array> = {};
    let themeBytes = 0;
    for (const name of enabledThemes) {
        try {
            const data: string | undefined = await LarpCordNative.themes.getThemeData(name);
            if (!data) continue;
            const bytes = strToU8(data);
            if (bytes.length > MAX_THEME_BYTES || themeBytes + bytes.length > MAX_ARCHIVE_BYTES) continue;
            themeBytes += bytes.length;
            files[`themes/${name}`] = bytes;
        } catch {
            // A theme this build cannot read (missing file) is left out; its name still travels in the manifest
        }
    }

    let quickCss = "";
    try {
        quickCss = await LarpCordNative.quickCss.get() ?? "";
    } catch { }

    const manifest: ProfileManifest = {
        format: FORMAT,
        version: 1,
        exportedAt: new Date().toISOString(),
        enabledPlugins,
        enabledThemes,
        themeLinks: stringList(Settings.themeLinks, 100),
        themeStudioDesign: PlainSettings.plugins.ThemeStudio?.design != null
            ? normalizeDesign(PlainSettings.plugins.ThemeStudio.design)
            : undefined
    };

    files["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
    files["quickCss.css"] = strToU8(quickCss);

    const zip = zipSync(files);
    const filename = `larpcord-profile-${new Date().toISOString().slice(0, 10)}.larpcord`;

    if (IS_DISCORD_DESKTOP) {
        DiscordNative.fileManager.saveWithDialog(zip, filename);
    } else {
        saveFile(new File([zip as BlobPart], filename, { type: "application/zip" }));
    }
    toastOk(t("Profile backup saved"));
}

async function importProfile() {
    let data: Uint8Array | null = null;

    if (IS_DISCORD_DESKTOP) {
        const [file] = await DiscordNative.fileManager.openFiles({
            filters: [
                { name: t("LarpCord Profile Backup"), extensions: ["larpcord"] },
                { name: "all", extensions: ["*"] }
            ]
        });
        if (file) data = file.data;
    } else {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".larpcord,application/zip";
        document.body.appendChild(input);
        const file = await new Promise<File | null>(resolve => {
            input.onchange = () => resolve(input.files?.[0] ?? null);
            input.click();
        });
        input.remove();
        if (file) {
            if (file.size > MAX_ARCHIVE_BYTES) throw new Error(t("That backup is too large"));
            data = new Uint8Array(await file.arrayBuffer());
        }
    }
    if (!data) return;
    if (data.length > MAX_ARCHIVE_BYTES) throw new Error(t("That backup is too large"));

    // The filter runs on each entry's declared size before it is inflated, so a small archive cannot expand into
    // gigabytes of memory; the total check below is belt and braces on top of that
    const entries = unzipSync(data, {
        filter: file =>
            file.originalSize <= MAX_ARCHIVE_BYTES
            && (file.name === "manifest.json" || file.name === "quickCss.css" || /^themes\/[^/]+\.css$/i.test(file.name))
    });
    const names = Object.keys(entries);
    if (!names.length || names.length > MAX_ENTRIES) throw new Error(t("That backup is empty or has too many files"));

    let total = 0;
    for (const name of names) {
        total += entries[name].length;
        if (total > MAX_ARCHIVE_BYTES) throw new Error(t("That backup unpacks to too much"));
    }

    // Only the allowlisted entries are read. Anything else in the archive, settings files included, is ignored
    const manifestRaw = entries["manifest.json"];
    if (!manifestRaw) throw new Error(t("That file has no profile manifest"));

    let manifest: ProfileManifest;
    try {
        manifest = JSON.parse(strFromU8(manifestRaw));
    } catch {
        throw new Error(t("That backup's manifest is damaged"));
    }
    if (manifest.format !== FORMAT || manifest.version !== 1) throw new Error(t("That is not a supported LarpCord profile backup"));

    // Theme files first, so the enabled list below can point at files that now exist
    const skippedThemes: string[] = [];
    const restoredThemes = new Set<string>();
    for (const name of names) {
        if (!/^themes\/[^/]+\.css$/i.test(name)) continue;
        const fileName = safeThemeName(name);
        const bytes = entries[name];
        if (!fileName || bytes.length > MAX_THEME_BYTES) {
            skippedThemes.push(name);
            continue;
        }
        try {
            await LarpCordNative.themes.uploadTheme(fileName, strFromU8(bytes));
            restoredThemes.add(fileName);
        } catch {
            // The desktop build reads themes from its folder; the renderer cannot write there
            skippedThemes.push(fileName);
        }
    }

    let existingThemes = new Set<string>();
    try {
        existingThemes = new Set((await LarpCordNative.themes.getThemesList()).map(theme => theme.fileName));
    } catch { }
    for (const name of restoredThemes) existingThemes.add(name);

    const enabledThemes = stringList(manifest.enabledThemes, 100)
        .map(safeThemeName)
        .filter((n): n is string => n !== null && existingThemes.has(n));
    Settings.enabledThemes = enabledThemes;
    Settings.themeLinks = stringList(manifest.themeLinks, 100).filter(link => /^@?(light|dark|https?:\/\/)/.test(link));

    const quickCss = entries["quickCss.css"];
    if (quickCss && quickCss.length <= MAX_QUICK_CSS_BYTES) {
        await LarpCordNative.quickCss.set(strFromU8(quickCss));
    }

    if (manifest.themeStudioDesign != null && typeof manifest.themeStudioDesign === "object") {
        (Settings.plugins.ThemeStudio ??= { enabled: true }).design = normalizeDesign(manifest.themeStudioDesign);
    }

    const wanted = new Set(stringList(manifest.enabledPlugins, MAX_ENTRIES).filter(name => isChoosablePlugin(name)));
    for (const name of Object.keys(Plugins)) {
        if (!isChoosablePlugin(name)) continue;
        (Settings.plugins[name] ??= { enabled: false }).enabled = wanted.has(name);
    }

    toastOk(skippedThemes.length
        ? t("Profile restored. Restart Discord to apply it. {count} theme file(s) need placing in the themes folder — the renderer cannot write there on desktop.", { count: skippedThemes.length })
        : t("Profile restored. Restart Discord to apply it."));
}

export default definePlugin({
    name: "ProfileBackup",
    description: "Export or import a portable .larpcord profile: enabled plugins, themes, QuickCSS and Theme Studio design. Never settings secrets, tokens or API keys.",
    tags: ["Utility", "Customisation"],
    authors: [Devs.rootpoi],

    settingsAboutComponent: ErrorBoundary.wrap(() => (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button onClick={() => exportProfile().catch(toastFail)}>{t("Export Profile")}</Button>
            <Button variant="secondary" onClick={() => importProfile().catch(toastFail)}>{t("Import Profile")}</Button>
        </div>
    ), { noop: true })
});
