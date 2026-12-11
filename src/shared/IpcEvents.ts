/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const enum IpcEvents {
    INIT_FILE_WATCHERS = "LarpCordInitFileWatchers",

    OPEN_QUICKCSS = "LarpCordOpenQuickCss",
    GET_QUICK_CSS = "LarpCordGetQuickCss",
    SET_QUICK_CSS = "LarpCordSetQuickCss",
    QUICK_CSS_UPDATE = "LarpCordQuickCssUpdate",

    GET_SETTINGS = "LarpCordGetSettings",
    SET_SETTINGS = "LarpCordSetSettings",

    GET_THEMES_LIST = "LarpCordGetThemesList",
    GET_THEME_DATA = "LarpCordGetThemeData",
    GET_THEME_SYSTEM_VALUES = "LarpCordGetThemeSystemValues",
    THEME_UPDATE = "LarpCordThemeUpdate",

    OPEN_EXTERNAL = "LarpCordOpenExternal",
    OPEN_THEMES_FOLDER = "LarpCordOpenThemesFolder",
    OPEN_SETTINGS_FOLDER = "LarpCordOpenSettingsFolder",

    GET_UPDATES = "LarpCordGetUpdates",
    GET_REPO = "LarpCordGetRepo",
    UPDATE = "LarpCordUpdate",
    BUILD = "LarpCordBuild",
    RESTART_UPDATE = "LarpCordRestartUpdate",
    CONFIRM_UPDATE = "LarpCordConfirmUpdate",
    GET_UPDATE_TRUST = "LarpCordGetUpdateTrust",
    TAKE_ROLLBACK_NOTICE = "LarpCordTakeRollbackNotice",

    BOOT_CONFIRM = "LarpCordBootConfirm",
    BOOT_REPORT_CRASH = "LarpCordBootReportCrash",
    BOOT_REQUEST_SAFE_MODE = "LarpCordBootRequestSafeMode",

    GET_MEMORY_STATS = "LarpCordGetMemoryStats",
    TRIM_MEMORY = "LarpCordTrimMemory",

    IS_WINDOW_FOCUSED = "LarpCordIsWindowFocused",
    WINDOW_FOCUS_CHANGE = "LarpCordWindowFocusChange",

    OPEN_MONACO_EDITOR = "LarpCordOpenMonacoEditor",
    GET_MONACO_THEME = "LarpCordGetMonacoTheme",

    GET_PLUGIN_IPC_METHOD_MAP = "LarpCordGetPluginIpcMethodMap",

    CSP_IS_DOMAIN_ALLOWED = "LarpCordCspIsDomainAllowed",
    CSP_REMOVE_OVERRIDE = "LarpCordCspRemoveOverride",
    CSP_REQUEST_ADD_OVERRIDE = "LarpCordCspRequestAddOverride",

    GET_RENDERER_CSS = "LarpCordGetRendererCss",
    RENDERER_CSS_UPDATE = "LarpCordRendererCssUpdate",
    PRELOAD_GET_RENDERER_JS = "LarpCordPreloadGetRendererJs",

    SUPPORTS_WINDOWS_MATERIAL = "LarpCordSupportsWindowsMaterial",
}
