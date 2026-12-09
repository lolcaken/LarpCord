/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// One place everything LarpCord catches on purpose lands first: scrubbed of secrets, deduplicated, bounded.
// The ErrorBoundary fallback, PluginHealth telemetry, the Plugins tab badges and the Diagnostics log all read
// from here instead of each keeping its own ad-hoc copy. Nothing in here imports the plugin system; PluginManager
// registers the two call-backs it needs (stack attribution and disabling) from the other direction

export type LarpErrorSource = "plugin" | "webpack-patch" | "ui-boundary" | "ipc" | "renderer" | "main-process";
export type LarpErrorSeverity = "warn" | "error" | "fatal";

export interface LarpErrorRecord {
    timestamp: number;
    source: LarpErrorSource;
    pluginName?: string;
    severity: LarpErrorSeverity;
    code: string;
    sanitizedMessage: string;
    sanitizedStack: string;
    count: number;
}

export interface LarpErrorInput {
    source: LarpErrorSource;
    code: string;
    severity?: LarpErrorSeverity;
    pluginName?: string;
    error?: unknown;
    message?: string;
}

const MAX_RECORDS = 100;
const DEDUPE_WINDOW_MS = 10_000;
const FAULT_WINDOW_MS = 10_000;
const FAULT_THRESHOLD = 5;

const records: LarpErrorRecord[] = [];
const faultTimes = new Map<string, number[]>();
/** Plugins that threw at least five runtime errors within ten seconds; their flux listeners are paused */
export const faultedPlugins = new Set<string>();

let attributor: ((stack: string) => string | undefined) | undefined;
let pluginDisabler: ((name: string) => void) | undefined;

/** Registered once by the PluginManager, so this module needs no imports from the plugin system */
export function configureLarpErrorHandling(config: { attribute?: (stack: string) => string | undefined; disable?: (name: string) => void; }) {
    attributor = config.attribute;
    pluginDisabler = config.disable;
}

/** Turns a plugin off through whoever registered how (the PluginManager), so this module stays dependency-free */
export function disableAttributedPlugin(name: string) {
    try {
        pluginDisabler?.(name);
    } catch { }
}

export function clearPluginFault(name: string) {
    faultedPlugins.delete(name);
    faultTimes.delete(name);
}
// (kept tiny on purpose: the whole module has to fit beside everything else in the startup script)

/** Strips Discord tokens, webhook URLs, API keys and local home paths before anything is stored or copied */
export function scrubLarpText(text: string): string {
    return text
        .replace(/[\w-]{24,26}\.[\w-]{6}\.[\w-]{27,38}|mfa\.[\w-]{84}|https?:\/\/discord(?:app)?\.com\/api\/webhooks\/\S+|\bsk-[A-Za-z0-9_-]{8,}/gi, "[REDACTED]")
        .replace(/[A-Za-z]:\\Users\\[^\\/\s]+|\/(?:home|Users)\/[^/\s]+/g, m => m.startsWith("/") ? "/<user>" : "C:\\Users\\<user>");
}

function attributePlugin(stack: string, explicit?: string): string | undefined {
    return explicit ?? /plugins[\\/]+([\w.-]+)[\\/]/.exec(stack)?.[1] ?? attributor?.(stack);
}

function noteFault(pluginName: string | undefined, now: number, code: string) {
    if (!pluginName || code !== "ERR_PLUGIN_RUNTIME") return;
    const times = (faultTimes.get(pluginName) ?? []).filter(t => now - t < FAULT_WINDOW_MS);
    times.push(now);
    faultTimes.set(pluginName, times);
    if (times.length >= FAULT_THRESHOLD) faultedPlugins.add(pluginName);
}

/**
 * Records one failure. An identical error inside ten seconds only raises the previous record's count (and its
 * timestamp), so a render or observer loop can neither flood the log nor re-notify forever, while a plugin
 * throwing five times in ten seconds still trips its circuit-breaker
 */
export function recordLarpError(input: LarpErrorInput): LarpErrorRecord {
    const { error } = input;
    const rawMessage = input.message ?? (error instanceof Error ? error.message : error != null ? String(error) : "Unknown error");
    const sanitizedMessage = scrubLarpText(rawMessage);
    const sanitizedStack = scrubLarpText(error instanceof Error ? error.stack ?? "" : "");
    const pluginName = attributePlugin(sanitizedStack, input.pluginName);
    const now = Date.now();

    const last = records[records.length - 1];
    if (last && last.source === input.source && last.code === input.code && last.pluginName === pluginName
        && last.sanitizedMessage === sanitizedMessage && now - last.timestamp < DEDUPE_WINDOW_MS) {
        last.count++;
        last.timestamp = now;
        noteFault(pluginName, now, input.code);
        return last;
    }

    const record: LarpErrorRecord = {
        timestamp: now,
        source: input.source,
        pluginName,
        severity: input.severity ?? "error",
        code: input.code,
        sanitizedMessage,
        sanitizedStack,
        count: 1
    };
    records.push(record);
    if (records.length > MAX_RECORDS) records.shift();
    noteFault(pluginName, now, input.code);
    return record;
}

/** The log itself, oldest first; Diagnostics reads and clears it directly */
export const larpErrorRecords: LarpErrorRecord[] = records;

