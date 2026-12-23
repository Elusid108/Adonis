/** Chat mechanics: parsing his replies, and deciding what history goes back to the model. */

export const HISTORY_SEND_MAX = 40;
export const HISTORY_KEEP_AFTER_FOLD = 30;
const MAX_DELAY_MS = 10000;

/** Placeholders this app has used for photos, as he might echo them: *[Sent a photo]*, [sending a photo...] */
const PHOTO_MARKER = /\*?\[\s*(?:sent|sending) a photo[^\]]*\]\*?/gi;
/** What older turns show in place of a photo. Worded as narration so he does not copy it. */
const USER_PHOTO_NOTE = '(they sent a photo earlier)';
const HIS_PHOTO_NOTE = '(you sent a photo here)';

/**
 * Split a raw model reply into bubbles.
 * Each block: { text, picDesc, delayMs, historyText } where historyText is what the model
 * should later see of its own message (tags removed, photos noted).
 */
export function parseReply(rawReply) {
    const blocks = [];
    const pieces = String(rawReply || '').split(/\[SPLIT\]/i).map(b => b.trim()).filter(Boolean);
    for (let text of pieces) {
        let delayMs;
        const delayMatch = text.match(/\[DELAY:\s*(\d+)\s*\]/i);
        if (delayMatch) {
            delayMs = Math.min(MAX_DELAY_MS, parseInt(delayMatch[1], 10) * 1000);
            text = text.replace(/\[DELAY:\s*\d+\s*\]/gi, '').trim();
        } else {
            delayMs = Math.min(2500, Math.max(800, text.length * 15));
        }
        let picDesc = null;
        const picMatch = text.match(/\[SEND_PIC:\s*([\s\S]*?)\]/i);
        if (picMatch) {
            picDesc = picMatch[1].trim();
            text = text.replace(/\[SEND_PIC:\s*[\s\S]*?\]/gi, '').trim();
        }
        // He sometimes copies a photo placeholder as if it were message text. It is never real text.
        text = text.replace(PHOTO_MARKER, '').replace(/[ \t]{2,}/g, ' ').trim();
        if (!text && !picDesc) continue;
        // His history keeps the real tag, so he sees correct usage and what each photo showed.
        const historyText = [text, picDesc ? `[SEND_PIC: ${picDesc}]` : ''].filter(Boolean).join(' ');
        blocks.push({ text, picDesc, delayMs, historyText });
    }
    return blocks;
}

export const OPENING_STUB = '[The conversation starts here. You text first.]';

function stripImages(entry) {
    const parts = (entry.parts || []).map(p => (p.inlineData ? { text: USER_PHOTO_NOTE } : p));
    return { ...entry, parts };
}

/** Threads saved before the tag was kept in history hold a marker he tends to imitate. */
function cleanHisMarkers(entry) {
    if (entry.role !== 'model') return entry;
    const parts = (entry.parts || []).map(p => (typeof p.text === 'string' ? { ...p, text: p.text.replace(PHOTO_MARKER, HIS_PHOTO_NOTE) } : p));
    return { ...entry, parts };
}

/**
 * Build the `contents` array for the next request from stored history:
 * last `max` entries, same-role neighbours merged, only the newest user turn keeps its image,
 * and the first turn is always a user turn.
 */
export function buildContents(history, max = HISTORY_SEND_MAX) {
    const recent = (history || []).slice(-max);
    let lastUser = -1;
    recent.forEach((e, i) => { if (e.role === 'user') lastUser = i; });

    const out = [];
    recent.forEach((entry, i) => {
        const e = i === lastUser ? { ...entry, parts: [...(entry.parts || [])] } : cleanHisMarkers(stripImages(entry));
        const prev = out[out.length - 1];
        if (prev && prev.role === e.role) prev.parts = [...prev.parts, ...e.parts];
        else out.push({ role: e.role, parts: [...e.parts] });
    });
    if (out.length && out[0].role !== 'user') {
        out.unshift({ role: 'user', parts: [{ text: OPENING_STUB }] });
    }
    return out;
}

/** How many of the oldest entries should be folded into memory now (0 = none). */
export function foldCount(history, max = HISTORY_SEND_MAX, keep = HISTORY_KEEP_AFTER_FOLD) {
    const len = (history || []).length;
    return len > max ? len - keep : 0;
}

export function transcriptOf(entries, hisName = 'Him') {
    return (entries || []).map(e => {
        const text = (e.parts || []).map(p => (p.inlineData ? '[photo]' : p.text || '')).join(' ').trim();
        return `${e.role === 'user' ? 'Them' : hisName}: ${text}`;
    }).join('\n');
}

export function buildMemoryPayload(previousMemory, entries, hisName) {
    const text = [
        `You keep the long-term memory for ${hisName}, a character in an ongoing text-message roleplay.`,
        'Update his memory with the older messages below, which are about to drop out of his view.',
        'Write short plain bullets, from his point of view, in three groups:',
        'ABOUT THEM: facts, preferences and boundaries the other person has stated.',
        'WHAT HAS HAPPENED: events, promises, plans, photos exchanged, and how far things have gone.',
        'WHERE THINGS STAND: the current mood between them and anything left unresolved.',
        'Keep everything still true from the existing memory, merge duplicates, drop small talk. At most 18 bullets. Output only the bullets under those three headings.',
        '',
        '--- EXISTING MEMORY ---',
        (previousMemory || '').trim() || '(none yet)',
        '',
        '--- OLDER MESSAGES ---',
        transcriptOf(entries, hisName)
    ].join('\n');
    return { contents: [{ parts: [{ text }] }], generationConfig: { temperature: 0.3 } };
}

export function lastMessagePreview(uiChat) {
    const list = uiChat || [];
    for (let i = list.length - 1; i >= 0; i--) {
        const m = list[i];
        if (m.role === 'system') continue;
        const body = (m.text || '').replace(/\s+/g, ' ').trim() || (m.image ? 'Photo' : '');
        if (!body) continue;
        return `${m.role === 'user' ? 'You: ' : ''}${body}`.slice(0, 80);
    }
    return '';
}
