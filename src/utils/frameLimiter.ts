/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

type FrameHost = Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame" | "setTimeout" | "clearTimeout">;

/** 0 lifts the limit */
export type SetFrameRate = ((framesPerSecond: number) => void) & {
    current?(): number;
    /**
     * A second, independent cap for a window nobody is looking at. It only ever slows the page down, so a plugin
     * limiting frames (GameMode) and the background cap can both be in force without one undoing the other.
     */
    setBackground?(framesPerSecond: number): void;
    /** Draws the callbacks waiting for the next capped frame right away, for input that must not wait */
    flush?(): void;
};

/**
 * Chromium has no switch to cap a page's frame rate, but almost everything Discord animates asks for its frames through
 * requestAnimationFrame, so handing those out at a lower rate caps how often the interface redraws.
 *
 * Libraries keep their own reference to requestAnimationFrame, so this goes in before Discord's code loads, whether or
 * not a limit is ever set. With no limit it passes straight through.
 */
export function createFrameLimiter(host: FrameHost): SetFrameRate {
    const nativeRequest = host.requestAnimationFrame.bind(host);
    const nativeCancel = host.cancelAnimationFrame.bind(host);

    let baseInterval = 0;
    let backgroundInterval = 0;
    let frameInterval = 0;
    let nextFrame = 0;
    let timer: number | undefined;
    // Negative, so they can never collide with the ids Chromium hands out
    let nextId = -1;
    let waiting = new Map<number, FrameRequestCallback>();

    function runFrame(time: number) {
        timer = undefined;
        // On a fixed timeline: the browser always adds a little delay, and measuring from the last frame would add it up
        nextFrame = Math.max(nextFrame + frameInterval, performance.now());

        const callbacks = waiting;
        waiting = new Map();

        for (const callback of callbacks.values()) {
            try {
                callback(time);
            } catch (error) {
                // One failing animation shouldn't take the others in this frame with it
                console.error(error);
            }
        }
    }

    function schedule() {
        timer ??= host.setTimeout(() => nativeRequest(runFrame), Math.max(0, nextFrame - performance.now()));
    }

    host.requestAnimationFrame = callback => {
        if (!frameInterval) return nativeRequest(callback);

        const id = nextId--;
        waiting.set(id, callback);
        schedule();

        return id;
    };

    host.cancelAnimationFrame = id => {
        if (id < 0) waiting.delete(id);
        else nativeCancel(id);
    };

    // The slower of the two caps wins, so lifting one never lifts the other
    const applyRate = () => {
        frameInterval = Math.max(baseInterval, backgroundInterval);
        nextFrame = 0;

        // Anything held back would otherwise wait for a timer that no longer matters
        if (!frameInterval && waiting.size) {
            if (timer !== undefined) host.clearTimeout(timer);
            timer = undefined;
            nativeRequest(runFrame);
        }
    };

    const setFrameRate = ((framesPerSecond: number) => {
        baseInterval = framesPerSecond ? 1000 / framesPerSecond : 0;
        applyRate();
    }) as SetFrameRate;

    setFrameRate.setBackground = framesPerSecond => {
        backgroundInterval = framesPerSecond ? 1000 / framesPerSecond : 0;
        applyRate();
    };

    // A click has to come back as a frame now, not when the next capped frame was due. The callbacks are already queued,
    // so running this frame early only moves one frame's work forward
    setFrameRate.flush = () => {
        if (!frameInterval || !waiting.size) return;
        if (timer !== undefined) host.clearTimeout(timer);
        timer = undefined;
        nextFrame = 0;
        nativeRequest(runFrame);
    };

    // Lets a second caller (low-end mode) see whether something else, like GameMode, already limits frames
    setFrameRate.current = () => frameInterval ? Math.round(1000 / frameInterval) : 0;

    return setFrameRate;
}

export let setFrameRate: SetFrameRate = () => { };

/** The limit currently in force, in frames per second; 0 when nothing limits frames */
export const getFrameRate = () => setFrameRate.current?.() ?? 0;

/** Caps the page while its window is unfocused; 0 lifts it, and the focused page is always uncapped */
export const setBackgroundFrameRate = (framesPerSecond: number) => setFrameRate.setBackground?.(framesPerSecond);

export function installFrameLimiter() {
    setFrameRate = createFrameLimiter(window);

    // A capped page can otherwise wait up to 250 ms to show a pressed switch, a menu or a caret. Input is not a reason
    // to lift the cap (that would let a game lose frames every click), only to move the one queued frame forward
    const flush = () => setFrameRate.flush?.();
    for (const event of ["pointerdown", "mousedown", "keydown"] as const) {
        window.addEventListener(event, flush, { capture: true, passive: true });
    }
}
