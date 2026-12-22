const DB_NAME = 'adonis';
const DB_VERSION = 2;
export const HISTORY_CAP = 12;

let dbPromise = null;
let availability = { ok: true, warning: null };

function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) {
            const err = new Error('IndexedDB is not available in this browser.');
            availability = { ok: false, warning: err.message };
            reject(err);
            return;
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('session')) db.createObjectStore('session');
            if (!db.objectStoreNames.contains('saves')) db.createObjectStore('saves', { keyPath: 'id' });
            if (!db.objectStoreNames.contains('history')) db.createObjectStore('history');
            // v2: the roster. Light metadata and the heavy snapshot live apart so listing stays cheap.
            if (!db.objectStoreNames.contains('characters')) db.createObjectStore('characters', { keyPath: 'id' });
            if (!db.objectStoreNames.contains('characterData')) db.createObjectStore('characterData', { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
            availability = { ok: false, warning: req.error?.message || 'IndexedDB failed to open.' };
            reject(req.error || new Error(availability.warning));
        };
    });
    return dbPromise;
}

function txDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
}

export function getStorageAvailability() {
    return availability;
}

export async function initStorage() {
    try {
        await openDb();
        availability = { ok: true, warning: null };
        return availability;
    } catch (err) {
        availability = { ok: false, warning: err.message || 'Local save is unavailable (private mode?). Session will not persist.' };
        return availability;
    }
}

function reqToPromise(req) {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

export async function loadCurrentSession() {
    try {
        const db = await openDb();
        const tx = db.transaction('session', 'readonly');
        const value = await reqToPromise(tx.objectStore('session').get('current'));
        await txDone(tx);
        return value || null;
    } catch {
        return null;
    }
}

export async function saveCurrentSession(snapshot) {
    if (!availability.ok) return;
    const db = await openDb();
    const tx = db.transaction('session', 'readwrite');
    tx.objectStore('session').put(snapshot, 'current');
    await txDone(tx);
}

export function compactHistoryItem(item) {
    const style = item.visualStyle || 'photo';
    const active = (style === 'photo' && item.imagePhoto) || (style === '3d' && item.image3d) || item.image;
    return {
        ...item,
        image: active || item.image || null,
        imagePhoto: style === 'photo' ? (active || null) : null,
        image3d: style === '3d' ? (active || null) : null,
        chat: Array.isArray(item.chat) ? item.chat.slice(-40) : item.chat,
        rpUiChat: Array.isArray(item.rpUiChat) ? item.rpUiChat.slice(-80) : item.rpUiChat,
        rpApiHistory: Array.isArray(item.rpApiHistory) ? item.rpApiHistory.slice(-40) : item.rpApiHistory
    };
}

export function capHistory(items) {
    return (items || []).slice(0, HISTORY_CAP).map(compactHistoryItem);
}

export async function loadHistory() {
    try {
        const db = await openDb();
        const tx = db.transaction('history', 'readonly');
        const value = await reqToPromise(tx.objectStore('history').get('items'));
        await txDone(tx);
        return Array.isArray(value) ? value : [];
    } catch {
        return [];
    }
}

export async function saveHistory(items) {
    if (!availability.ok) return;
    const db = await openDb();
    const tx = db.transaction('history', 'readwrite');
    tx.objectStore('history').put(capHistory(items), 'items');
    await txDone(tx);
}

export async function listSaves() {
    try {
        const db = await openDb();
        const tx = db.transaction('saves', 'readonly');
        const items = await reqToPromise(tx.objectStore('saves').getAll());
        await txDone(tx);
        return (items || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } catch {
        return [];
    }
}

export async function putSave(slot) {
    const db = await openDb();
    const tx = db.transaction('saves', 'readwrite');
    tx.objectStore('saves').put(slot);
    await txDone(tx);
}

export async function deleteSave(id) {
    const db = await openDb();
    const tx = db.transaction('saves', 'readwrite');
    tx.objectStore('saves').delete(id);
    await txDone(tx);
}

/* ---------- Roster ---------- */

export async function listCharacters() {
    try {
        const db = await openDb();
        const tx = db.transaction('characters', 'readonly');
        const items = await reqToPromise(tx.objectStore('characters').getAll());
        await txDone(tx);
        return (items || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } catch {
        return [];
    }
}

export async function getCharacterSnapshot(id) {
    try {
        const db = await openDb();
        const tx = db.transaction('characterData', 'readonly');
        const row = await reqToPromise(tx.objectStore('characterData').get(id));
        await txDone(tx);
        return row?.snapshot || null;
    } catch {
        return null;
    }
}

export async function putCharacter(meta, snapshot) {
    if (!availability.ok) return;
    const db = await openDb();
    const tx = db.transaction(['characters', 'characterData'], 'readwrite');
    tx.objectStore('characters').put(meta);
    tx.objectStore('characterData').put({ id: meta.id, snapshot });
    await txDone(tx);
}

export async function deleteCharacter(id) {
    const db = await openDb();
    const tx = db.transaction(['characters', 'characterData'], 'readwrite');
    tx.objectStore('characters').delete(id);
    tx.objectStore('characterData').delete(id);
    await txDone(tx);
}

export function newCharacterId() {
    return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** Small JPEG thumbnail for the contacts list. Resolves null if the image cannot be drawn. */
export function makeThumb(dataUrl, size = 96) {
    return new Promise((resolve) => {
        if (!dataUrl || typeof document === 'undefined') { resolve(null); return; }
        const img = new Image();
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = size;
                canvas.height = size;
                const side = Math.min(img.width, img.height);
                canvas.getContext('2d').drawImage(img, (img.width - side) / 2, 0, side, side, 0, 0, size, size);
                resolve(canvas.toDataURL('image/jpeg', 0.8));
            } catch {
                resolve(null);
            }
        };
        img.onerror = () => resolve(null);
        img.src = dataUrl;
    });
}

function lastChatLine(uiChat) {
    const list = Array.isArray(uiChat) ? uiChat : [];
    for (let i = list.length - 1; i >= 0; i--) {
        const m = list[i];
        if (m.role === 'system') continue;
        const body = (m.text || '').replace(/\s+/g, ' ').trim() || (m.image ? 'Photo' : '');
        if (body) return `${m.role === 'user' ? 'You: ' : ''}${body}`.slice(0, 80);
    }
    return '';
}

const profileKey = (p) => [
    p?.core_identity?.first_name, p?.core_identity?.age_bracket, p?.background_and_lifestyle?.current_profession
].join('|');

/**
 * Pure: turn pre-roster data (one autosaved session, a shared portrait history whose items each
 * carried their own profile and chat, and named save slots) into roster entries.
 * Returns [{ name, label?, image, lastMessage, snapshot }], most recent first. `label` is a save slot's own name.
 */
export function planLegacyMigration(session, history, saves) {
    const out = [];
    const items = Array.isArray(history) ? history : [];
    const sessionKey = session?.personaProfile ? profileKey(session.personaProfile) : null;

    const groups = new Map();
    for (const item of items) {
        const key = item?.profile ? profileKey(item.profile) : sessionKey;
        if (key == null) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }

    if (session?.personaProfile) {
        out.push({
            name: session.personaProfile.core_identity?.first_name || 'Unknown',
            image: session.generatedImage || null,
            lastMessage: lastChatLine(session.roleplayUiChat),
            snapshot: { ...session, generationHistory: groups.get(sessionKey) || [] }
        });
        groups.delete(sessionKey);
    }

    for (const group of groups.values()) {
        const newest = group[0];
        if (!newest?.profile) continue;
        out.push({
            name: newest.profile.core_identity?.first_name || 'Unknown',
            image: newest.image || null,
            lastMessage: lastChatLine(newest.rpUiChat),
            snapshot: {
                personaProfile: newest.profile,
                currentPrompt: newest.prompt || '',
                systemPrompt: newest.rpSystemPrompt || '',
                visChatHistory: newest.chat || [],
                roleplayApiHistory: newest.rpApiHistory || [],
                roleplayUiChat: newest.rpUiChat || [],
                generatedImage: newest.image || null,
                generatedImagePhoto: newest.imagePhoto || null,
                generatedImage3d: newest.image3d || null,
                visualStyle: newest.visualStyle || 'photo',
                generationHistory: group
            }
        });
    }

    for (const slot of Array.isArray(saves) ? saves : []) {
        const snap = slot?.snapshot;
        if (!snap?.personaProfile) continue;
        const key = profileKey(snap.personaProfile);
        const chatLen = (snap.roleplayUiChat || []).length;
        const duplicate = out.some(c => profileKey(c.snapshot.personaProfile) === key
            && (c.snapshot.roleplayUiChat || []).length === chatLen);
        if (duplicate) continue;
        out.push({
            name: snap.personaProfile.core_identity?.first_name || 'Unknown',
            label: slot.name || '',
            image: snap.generatedImage || null,
            lastMessage: lastChatLine(snap.roleplayUiChat),
            snapshot: { ...snap, generationHistory: snap.generationHistory || [] }
        });
    }
    return out;
}

/**
 * One-time move of pre-roster data into the roster. The old session, history and save-slot
 * records are left in place untouched; only the session pointer is rewritten.
 * Returns the id to open, or null when there was nothing to migrate.
 */
export async function migrateLegacyIfNeeded() {
    try {
        const session = await loadCurrentSession();
        if (!session || session.rosterVersion) return null;
        const existing = await listCharacters();
        if (existing.length) return null;
        const planned = planLegacyMigration(session, await loadHistory(), await listSaves());
        if (!planned.length) return null;
        const now = Date.now();
        let firstId = null;
        for (let i = 0; i < planned.length; i++) {
            const entry = planned[i];
            const id = `${newCharacterId()}${i}`;
            if (i === 0) firstId = id;
            await putCharacter({
                id,
                name: entry.name,
                ...(entry.label && entry.label !== entry.name ? { label: entry.label } : {}),
                updatedAt: now - i,
                thumb: await makeThumb(entry.image),
                lastMessage: entry.lastMessage
            }, entry.snapshot);
        }
        await saveCurrentSession({ rosterVersion: 2, activeCharacterId: firstId });
        return firstId;
    } catch (err) {
        console.warn('Roster migration failed; old data is untouched.', err);
        return null;
    }
}

export function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}

export function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}

export function readJsonFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            try {
                resolve(JSON.parse(String(reader.result)));
            } catch (err) {
                reject(new Error('That file is not valid JSON.'));
            }
        };
        reader.onerror = () => reject(new Error('Could not read file.'));
        reader.readAsText(file);
    });
}
