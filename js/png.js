/** Minimal PNG helpers: add a tEXt chunk (used to embed a character card in a portrait). */

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

let crcTable = null;
function crc32(bytes) {
    if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
            crcTable[n] = c >>> 0;
        }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

export function isPng(bytes) {
    return bytes.length > 8 && SIGNATURE.every((b, i) => bytes[i] === b);
}

function latin1(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xFF;
    return out;
}

export function base64FromUtf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}

/** Returns new PNG bytes with a tEXt chunk `keyword` → `text` (Latin-1) inserted before IEND. */
export function addPngTextChunk(pngBytes, keyword, text) {
    if (!isPng(pngBytes)) throw new Error('Not a PNG image.');
    const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
    let offset = 8;
    let iend = -1;
    while (offset + 8 <= pngBytes.length) {
        const length = view.getUint32(offset);
        const type = String.fromCharCode(...pngBytes.subarray(offset + 4, offset + 8));
        if (type === 'IEND') { iend = offset; break; }
        offset += 12 + length;
    }
    if (iend < 0) throw new Error('PNG has no IEND chunk.');

    const typeAndData = new Uint8Array([...latin1('tEXt'), ...latin1(keyword), 0, ...latin1(text)]);
    const chunk = new Uint8Array(8 + typeAndData.length);
    const chunkView = new DataView(chunk.buffer);
    chunkView.setUint32(0, typeAndData.length - 4);
    chunk.set(typeAndData, 4);
    chunkView.setUint32(4 + typeAndData.length, crc32(typeAndData));

    const out = new Uint8Array(pngBytes.length + chunk.length);
    out.set(pngBytes.subarray(0, iend), 0);
    out.set(chunk, iend);
    out.set(pngBytes.subarray(iend), iend + chunk.length);
    return out;
}

/** Reads back the first tEXt chunk with this keyword, or null. */
export function readPngTextChunk(pngBytes, keyword) {
    if (!isPng(pngBytes)) return null;
    const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
    let offset = 8;
    while (offset + 8 <= pngBytes.length) {
        const length = view.getUint32(offset);
        const type = String.fromCharCode(...pngBytes.subarray(offset + 4, offset + 8));
        if (type === 'tEXt') {
            const data = pngBytes.subarray(offset + 8, offset + 8 + length);
            const sep = data.indexOf(0);
            const key = String.fromCharCode(...data.subarray(0, sep));
            if (key === keyword) {
                let out = '';
                for (let i = sep + 1; i < data.length; i++) out += String.fromCharCode(data[i]);
                return out;
            }
        }
        if (type === 'IEND') break;
        offset += 12 + length;
    }
    return null;
}
