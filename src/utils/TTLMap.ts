/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * A Map whose entries expire after a given amount of time. When an entry expires, it is automatically removed from the map and an optional callback is called.
 *
 * Expiry is stored as a timestamp instead of a timer per key, and one shared timer sweeps whatever is due: a map with
 * hundreds of entries used to hold hundreds of timers.
 */
export class TTLMap<K, V> extends Map<K, V> {
    private readonly _expiresAt = new Map<K, number>();
    private _sweepTimer: ReturnType<typeof setTimeout> | undefined;
    private _sweepAt = Infinity;

    public constructor(public readonly expiryMs: number, private readonly onExpire?: (key: K, value: V) => void) {
        super();
    }

    public override set(key: K, value: V) {
        const expiresAt = Date.now() + this.expiryMs;
        this._expiresAt.set(key, expiresAt);
        this._schedule(expiresAt);

        return super.set(key, value);
    }

    public override get(key: K) {
        this._sweepIfDue();
        return super.get(key);
    }

    public override has(key: K) {
        this._sweepIfDue();
        return super.has(key);
    }

    public override delete(key: K) {
        this._expiresAt.delete(key);
        return super.delete(key);
    }

    override clear(): void {
        if (this._sweepTimer !== undefined) clearTimeout(this._sweepTimer);
        this._sweepTimer = undefined;
        this._sweepAt = Infinity;
        this._expiresAt.clear();
        return super.clear();
    }

    /** One timer for the next entry due, not one per entry */
    private _schedule(expiresAt: number) {
        if (expiresAt >= this._sweepAt) return;

        if (this._sweepTimer !== undefined) clearTimeout(this._sweepTimer);
        this._sweepAt = expiresAt;
        this._sweepTimer = setTimeout(() => this._sweep(), Math.max(0, expiresAt - Date.now()));
        // Never keeps the process alive on its own
        this._sweepTimer.unref?.();
    }

    private _sweepIfDue() {
        // get() is hot; only walk the map when the earliest entry is actually due
        if (this._sweepAt <= Date.now()) this._sweep();
    }

    private _sweep() {
        if (this._sweepTimer !== undefined) clearTimeout(this._sweepTimer);
        const now = Date.now();
        let next = Infinity;

        this._sweepTimer = undefined;
        this._sweepAt = Infinity;

        for (const [key, expiresAt] of this._expiresAt) {
            if (expiresAt > now) {
                if (expiresAt < next) next = expiresAt;
                continue;
            }

            this._expiresAt.delete(key);
            const value = super.get(key);
            super.delete(key);
            this.onExpire?.(key, value as V);
        }

        // _schedule keeps a timer set by an onExpire callback and moves it to the earliest entry
        if (next !== Infinity) this._schedule(next);
    }
}
