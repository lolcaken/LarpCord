/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { inflateRawSync } from "zlib";

// The main process unzips exactly one kind of archive (a downloaded Chrome extension, after crxToZip), so it reads the
// central directory itself instead of bundling a full zip library into patcher.js. Store and deflate are the only
// methods those archives use; anything else is refused rather than mis-read.

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const ZIP64_EXTRA = 0x0001;

function findEndOfCentralDirectory(zip: Buffer) {
    // The record is 22 bytes plus a comment of at most 65535, and it is the last signature in the file
    const lowest = Math.max(0, zip.length - 22 - 0xffff);
    for (let at = zip.length - 22; at >= lowest; at--) {
        if (zip.readUInt32LE(at) === EOCD) return at;
    }
    throw new Error("Not a zip file");
}

interface CentralDirectory {
    count: number;
    offset: number;
}

/** Where the central directory starts, from the end record or the zip64 one when sizes outgrew 32 bits */
function readCentralDirectory(zip: Buffer): CentralDirectory {
    const eocd = findEndOfCentralDirectory(zip);
    let count = zip.readUInt16LE(eocd + 10);
    let offset = zip.readUInt32LE(eocd + 16);

    if (count !== 0xffff && offset !== 0xffffffff) return { count, offset };

    const locator = eocd - 20;
    if (locator < 0 || zip.readUInt32LE(locator) !== EOCD64_LOCATOR) throw new Error("Bad zip64 locator");
    const record = Number(zip.readBigUInt64LE(locator + 8));
    if (zip.readUInt32LE(record) !== EOCD64) throw new Error("Bad zip64 record");

    count = Number(zip.readBigUInt64LE(record + 32));
    offset = Number(zip.readBigUInt64LE(record + 48));

    return { count, offset };
}

interface EntrySizes {
    compressed: number;
    uncompressed: number;
    localOffset: number;
}

/** The zip64 extra field holds only the values the record had to leave at 0xffffffff, in this order */
function readZip64Extra(extra: Buffer, sizes: EntrySizes) {
    for (let at = 0; at + 4 <= extra.length;) {
        const id = extra.readUInt16LE(at);
        const size = extra.readUInt16LE(at + 2);
        const body = extra.subarray(at + 4, at + 4 + size);
        at += 4 + size;
        if (id !== ZIP64_EXTRA) continue;

        let field = 0;
        const next = () => {
            if (field + 8 > body.length) throw new Error("Short zip64 field");
            const value = Number(body.readBigUInt64LE(field));
            field += 8;
            return value;
        };
        if (sizes.uncompressed === 0xffffffff) sizes.uncompressed = next();
        if (sizes.compressed === 0xffffffff) sizes.compressed = next();
        if (sizes.localOffset === 0xffffffff) sizes.localOffset = next();
        return;
    }
}

/**
 * Every file in the archive, by name, with directory entries kept as empty ones (the caller makes those folders).
 * Paths are not touched here: the caller checks each one before writing.
 */
export function unzipEntries(zip: Buffer): Record<string, Buffer> {
    const { count, offset } = readCentralDirectory(zip);
    const files: Record<string, Buffer> = Object.create(null);

    let at = offset;
    for (let i = 0; i < count; i++) {
        if (zip.readUInt32LE(at) !== CENTRAL) throw new Error("Bad zip entry");

        const flags = zip.readUInt16LE(at + 8);
        const method = zip.readUInt16LE(at + 10);
        const nameLength = zip.readUInt16LE(at + 28);
        const extraLength = zip.readUInt16LE(at + 30);
        const commentLength = zip.readUInt16LE(at + 32);

        const name = zip.toString(flags & 0x800 ? "utf8" : "latin1", at + 46, at + 46 + nameLength);
        const sizes: EntrySizes = {
            compressed: zip.readUInt32LE(at + 20),
            uncompressed: zip.readUInt32LE(at + 24),
            localOffset: zip.readUInt32LE(at + 42)
        };
        readZip64Extra(zip.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength), sizes);

        at += 46 + nameLength + extraLength + commentLength;

        if (flags & 1) throw new Error(`Encrypted zip entry: ${name}`);

        const local = sizes.localOffset;
        if (zip.readUInt32LE(local) !== LOCAL) throw new Error(`Bad zip entry header: ${name}`);
        const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        const raw = zip.subarray(data, data + sizes.compressed);

        if (method === 0) files[name] = raw;
        else if (method === 8) files[name] = inflateRawSync(raw);
        else throw new Error(`Unsupported zip method ${method}: ${name}`);
    }

    return files;
}
