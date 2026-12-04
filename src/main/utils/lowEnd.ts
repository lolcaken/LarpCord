/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { envLowEndOverride, LOW_END_MAX_MEMORY, LOW_END_MAX_THREADS, resolveLowEnd } from "@shared/lowEndMode";
import { cpus, totalmem } from "os";

/** Read once per start: the amount of RAM and the number of threads don't change while the app runs */
export const HARDWARE_IS_LOW_END = totalmem() <= LOW_END_MAX_MEMORY || cpus().length <= LOW_END_MAX_THREADS;

/**
 * Whether the lighter settings are on. The LARPCORD_LOW_END variable forces it either way; otherwise the person's
 * "Low-end mode" setting decides, and on `auto` weak hardware turns it on by itself
 */
export function isLowEndMode() {
    return resolveLowEnd(RendererSettings.store.lowEndMode, HARDWARE_IS_LOW_END, envLowEndOverride(process.env.LARPCORD_LOW_END));
}
