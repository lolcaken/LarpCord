/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IS_SAFE_MODE, restartInSafeMode } from "@api/SafeMode";
import { openShortcutsModal } from "@components/shortcuts";
import { openWhatsNewModal } from "@components/whatsNew";
import type { PaletteCommand } from "@plugins/commandPalette/api/types";
import { BoltIcon, GearIcon, KeyboardIcon, PaintIcon, RestartIcon } from "@plugins/commandPalette/ui/icons";
import { relaunch } from "@utils/native";

import { openSettingsPage } from "./openSettings";

const SECTION = "LarpCord";

export const larpcordCommands: PaletteCommand[] = [
    {
        id: "larpcord.settings",
        title: "Open LarpCord Settings",
        section: SECTION,
        keywords: ["larpcord", "settings"],
        icon: GearIcon,
        actions: [{
            id: "run",
            label: "Open LarpCord Settings",
            run: () => void openSettingsPage("larpcord_main")
        }]
    },
    {
        id: "larpcord.quickCss",
        title: "Open QuickCSS",
        section: SECTION,
        keywords: ["css", "quickcss", "editor", "style"],
        icon: PaintIcon,
        actions: [{
            id: "run",
            label: "Open QuickCSS",
            run: () => LarpCordNative.quickCss.openEditor()
        }]
    },
    {
        id: "larpcord.updater",
        title: "Open Updater",
        section: SECTION,
        keywords: ["update", "updater", "version"],
        icon: BoltIcon,
        predicate: () => !IS_UPDATER_DISABLED,
        actions: [{
            id: "run",
            label: "Open Updater",
            run: () => void openSettingsPage("larpcord_updater")
        }]
    },
    {
        id: "larpcord.changelog",
        title: "What's New",
        section: SECTION,
        keywords: ["changelog", "news", "whats new"],
        icon: BoltIcon,
        actions: [{
            id: "run",
            label: "What's New",
            run: () => void openWhatsNewModal()
        }]
    },
    {
        id: "larpcord.shortcuts",
        title: "Keyboard Shortcuts",
        section: SECTION,
        keywords: ["shortcuts", "keybinds", "hotkeys", "keys"],
        icon: KeyboardIcon,
        actions: [{
            id: "run",
            label: "Show Keyboard Shortcuts",
            run: openShortcutsModal
        }]
    },
    {
        id: "larpcord.snapshots",
        title: "Settings Snapshots",
        section: SECTION,
        keywords: ["snapshot", "backup", "restore", "undo", "go back"],
        icon: RestartIcon,
        actions: [{
            id: "run",
            label: "Open Snapshots",
            run: () => void openSettingsPage("larpcord_backup_restore")
        }]
    },
    {
        id: "larpcord.safeMode",
        title: IS_SAFE_MODE ? "Restart Normally" : "Restart in Safe Mode",
        section: SECTION,
        keywords: ["safe mode", "safe", "crash", "troubleshoot", "without plugins"],
        icon: RestartIcon,
        actions: [{
            id: "run",
            label: IS_SAFE_MODE ? "Restart Normally" : "Restart in Safe Mode",
            run: () => void (IS_SAFE_MODE ? relaunch() : restartInSafeMode())
        }]
    },
    {
        id: "larpcord.restart",
        title: "Restart Discord",
        section: SECTION,
        keywords: ["restart", "reload", "refresh"],
        icon: RestartIcon,
        actions: [{
            id: "run",
            label: "Restart Discord",
            run: () => window.location.reload()
        }]
    }
];
