/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type Debounced<T extends Function> = T & {
    /** Drops a pending call */
    cancel(): void;
    /** Runs a pending call now, so a closing component can persist its last value */
    flush(): void;
};

/**
 * Returns a new function that will call the wrapped function
 * after the specified delay. If the function is called again
 * within the delay, the timer will be reset.
 * @param func The function to wrap
 * @param delay The delay in milliseconds
 */
export function debounce<T extends Function>(func: T, delay = 300): Debounced<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let lastArgs: any[] | undefined;
    let lastThis: any;

    function invoke() {
        timeout = undefined;
        const args = lastArgs;
        lastArgs = undefined;
        if (args) func.apply(lastThis, args);
    }

    const debounced = function (this: any, ...args: any[]) {
        lastArgs = args;
        lastThis = this;
        if (timeout !== undefined) clearTimeout(timeout);
        timeout = setTimeout(invoke, delay);
    } as unknown as Debounced<T>;

    // Non-enumerable: this function is also handed to contextBridge, which should only see the callable
    Object.defineProperties(debounced, {
        cancel: {
            value() {
                if (timeout !== undefined) clearTimeout(timeout);
                timeout = undefined;
                lastArgs = undefined;
            }
        },
        flush: {
            value() {
                if (timeout === undefined) return;
                clearTimeout(timeout);
                invoke();
            }
        }
    });

    return debounced;
}
