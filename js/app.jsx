import React, { useState, useEffect, useLayoutEffect, useRef } from 'https://esm.sh/react@18.2.0';
import { createRoot } from 'https://esm.sh/react-dom@18.2.0/client';
import {
    Send, RefreshCw, Settings, AlertCircle, Copy, Check, Sparkles, User, Users,
    Image as ImageIcon, MessageSquare, Download, History, X,
    Maximize2, ShieldAlert, ArrowRight, Dices, Layers, Type, Loader2, Eraser,
    LayoutGrid, Heart, MessageCircle, Flame, Fingerprint, Paperclip, Palette, FileDown,
    BookOpen, Mic, Lock, Unlock, Upload, Trash2, Square, Pencil, RotateCcw, Brain, ArrowDown, Printer
} from 'https://esm.sh/lucide-react@0.303.0';

// This file holds the React UI only. Logic lives in plain modules under js/ so it can be
// imported natively by the browser and tested with `node --test`.
import { reconcileProfile, VISUAL_TRAIT_PATHS } from './js/physique.js';
import {
    geminiHeaders, listModelsUrl, isBlockedGenerateContentId, isStaleDatedPreview,
    pickGenerateContentTextModel, isPredictImageModel, SAFETY_BLOCK
} from './js/gemini.js';
import { callText, callImage } from './js/api.js';
import { buildTranscriptHtml } from './js/transcript.js';
import { buildConceptPayload, parseConceptPlan, conceptRecord } from './js/concept.js';
import { rollCharacter, rerollPath, getByPath } from './js/roll.js';
import {
    AGE_PRESETS, HEAT_PRESETS, OPENER_PRESETS, DADDY_PRESET, SEED_ANY, SEED_CHAOS,
    loadFantasy, saveFantasy, buildFantasyCanonBlock
} from './js/fantasy.js';
import {
    initStorage, getStorageAvailability, loadCurrentSession, saveCurrentSession, capHistory,
    listCharacters, getCharacterSnapshot, putCharacter, deleteCharacter, newCharacterId,
    makeThumb, migrateLegacyIfNeeded, downloadJson, downloadBlob, readJsonFile, HISTORY_CAP
} from './js/storage.js';
import {
    firstBit, applyStyleToPrompt, composeSystemPrompt, canonPrefix, buildRollSeedInstruction,
    groundedImagePrompt, buildSelfiePrompt, buildSanitizePayload, buildPersonaExportText,
    buildCharacterCard
} from './js/prompts.js';
import { buildDepthPayload, parsePersonaDepthJson, normalizePersonaDepth } from './js/depth.js';
import { parseReply, buildContents, foldCount, buildMemoryPayload, lastMessagePreview } from './js/chat.js';
import { addPngTextChunk, base64FromUtf8 } from './js/png.js';

async function loadAppData() {
    const [descriptors, config, seedData, visPrompt, rpPromptTemplate] = await Promise.all([
        fetch('data/descriptors.json').then(r => r.json()),
        fetch('data/config.json').then(r => r.json()),
        fetch('data/seeds.json').then(r => r.json()),
        fetch('data/prompts/visualizer-system.txt').then(r => r.text()),
        fetch('data/prompts/roleplay-system.txt').then(r => r.text()),
    ]);

    const archetypes = descriptors.archetypes;
    archetypes.core_identity.first_name = descriptors.first_names;

    const mergedConfig = { ...config, style_sections: descriptors.style_sections };

    return {
        archetypes, config: mergedConfig, visPrompt, rpPromptTemplate,
        seeds: seedData.seeds || [], conflicts: seedData.conflicts || []
    };
}

const DEFAULT_VIS_WELCOME = { role: 'system', text: 'Welcome to the Adonis Engine Studio. Enter your API Key in settings, then click "Roll Character" to begin.', type: 'text' };

const loadLockedPaths = () => {
    try {
        const raw = JSON.parse(localStorage.getItem('adonis_locked_paths') || '[]');
        return Array.isArray(raw) ? raw.filter(p => typeof p === 'string') : [];
    } catch {
        return [];
    }
};

/** Resolves true after `ms`, or false as soon as `signal` aborts. */
const sleep = (ms, signal) => new Promise((resolve) => {
    if (signal?.aborted) { resolve(false); return; }
    const timer = setTimeout(() => resolve(true), ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(false); }, { once: true });
});

/** Any image data URL -> real PNG bytes (the model may hand back JPEG data labelled as PNG). */
const dataUrlToPngBytes = (dataUrl) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d').drawImage(img, 0, 0);
        canvas.toBlob(async (blob) => {
            if (!blob) { reject(new Error('Could not encode the portrait as PNG.')); return; }
            resolve(new Uint8Array(await blob.arrayBuffer()));
        }, 'image/png');
    };
    img.onerror = () => reject(new Error('Could not read the portrait image.'));
    img.src = dataUrl;
});

const AdonisEngineApp = ({ appData }) => {
    const { archetypes: MERGED_ARCHETYPES, config, visPrompt: DEFAULT_SYSTEM_PROMPT, rpPromptTemplate, seeds: SEEDS, conflicts: CONFLICTS } = appData;
    const APP_VERSION = config.app_version;
    const STYLE_SECTIONS = config.style_sections;
    const CANVAS_TEXT_MODELS = config.default_text_models;
    const CANVAS_IMAGE_MODELS = config.default_image_models;
    const initialFantasy = loadFantasy();

    const [apiKey, setApiKey] = useState('');
    const [showSettings, setShowSettings] = useState(false);
    const [settingsTab, setSettingsTab] = useState('studio');
    const [showHistory, setShowHistory] = useState(false);
    const [showContacts, setShowContacts] = useState(false);
    const [showDossier, setShowDossier] = useState(false);
    const [activeMainTab, setActiveMainTab] = useState('visualizer');
    const [fullScreenImageUrl, setFullScreenImageUrl] = useState(null);
    const [error, setError] = useState(null);
    const [storageWarning, setStorageWarning] = useState(null);
    const [portraitStale, setPortraitStale] = useState(false);

    const [availableTextModels, setAvailableTextModels] = useState(CANVAS_TEXT_MODELS);
    const [availableImageModels, setAvailableImageModels] = useState(CANVAS_IMAGE_MODELS);
    const [selectedTextModel, setSelectedTextModel] = useState(() => localStorage.getItem('adonis_text_model') || CANVAS_TEXT_MODELS[0].id);
    const [selectedImageModel, setSelectedImageModel] = useState(() => localStorage.getItem('adonis_image_model') || CANVAS_IMAGE_MODELS[0].id);
    const [isLoadingModels, setIsLoadingModels] = useState(false);

    const [visualStyle, setVisualStyle] = useState(() => localStorage.getItem('adonis_visual_style') || 'photo');
    const [layout, setLayout] = useState(() => {
        const cached = localStorage.getItem('adonis_layout');
        return (cached === 'chat-left' || cached === 'chat-right' || cached === 'chat-bottom') ? cached : 'chat-bottom';
    });

    const [ageFilter, setAgeFilter] = useState(initialFantasy.ageFilter);
    const [heat, setHeat] = useState(initialFantasy.heat);
    const [opener, setOpener] = useState(initialFantasy.opener);
    const [seedChoice, setSeedChoice] = useState(
        [SEED_ANY, SEED_CHAOS].includes(initialFantasy.seed) || SEEDS.some(s => s.id === initialFantasy.seed) ? initialFantasy.seed : SEED_ANY
    );
    const [userPersona, setUserPersona] = useState(initialFantasy.userPersona);
    const [lockedPaths, setLockedPaths] = useState(loadLockedPaths);

    const [contacts, setContacts] = useState([]);
    const [activeCharacterId, setActiveCharacterId] = useState(null);

    const [personaProfile, setPersonaProfile] = useState(null);
    const [systemPrompt, setSystemPrompt] = useState('');
    const [currentPrompt, setCurrentPrompt] = useState('');
    const [memory, setMemory] = useState('');

    const [generatedImage, setGeneratedImage] = useState(null);
    const [generatedImagePhoto, setGeneratedImagePhoto] = useState(null);
    const [generatedImage3d, setGeneratedImage3d] = useState(null);

    const [isGlobalRolling, setIsGlobalRolling] = useState(false);
    const [isVisTextLoading, setIsVisTextLoading] = useState(false);
    const [isVisImageLoading, setIsVisImageLoading] = useState(false);
    const [isVisSanitizing, setIsVisSanitizing] = useState(false);
    const [isChatTyping, setIsChatTyping] = useState(false);
    const [isReplying, setIsReplying] = useState(false);
    const [isRerollingPsych, setIsRerollingPsych] = useState(false);

    const [generationHistory, setGenerationHistory] = useState([]);

    const [visChatHistory, setVisChatHistory] = useState([DEFAULT_VIS_WELCOME]);
    const [visUserInput, setVisUserInput] = useState('');
    const [characterConcept, setCharacterConcept] = useState('');

    const [roleplayApiHistory, setRoleplayApiHistory] = useState([]);
    const [roleplayUiChat, setRoleplayUiChat] = useState([]);
    const [roleplayUserInput, setRoleplayUserInput] = useState('');
    const [pendingImage, setPendingImage] = useState(null);

    const [copyFeedback, setCopyFeedback] = useState({});

    const visChatEndRef = useRef(null);
    const rpScrollRef = useRef(null);
    const stickToEndRef = useRef(true);
    const autoScrollRef = useRef(0);
    const chatViewRef = useRef({ key: '', count: 0 });
    const [showJumpToLatest, setShowJumpToLatest] = useState(false);
    const [hasUnseenMessages, setHasUnseenMessages] = useState(false);
    const rpInputRef = useRef(null);
    const fileInputRef = useRef(null);
    const jsonImportRef = useRef(null);
    const skipSaveRef = useRef(true);
    const abortRef = useRef(null);
    const foldingRef = useRef(false);
    const memoryRef = useRef('');
    const contactsRef = useRef([]);
    const thumbRef = useRef({ src: null, thumb: null });
    const msgIdRef = useRef(0);

    memoryRef.current = memory;
    contactsRef.current = contacts;

    const nextMsgId = () => {
        msgIdRef.current = Math.max(Date.now(), msgIdRef.current + 1);
        return msgIdRef.current;
    };

    const fantasy = { ageFilter, heat, opener, userPersona, seed: seedChoice };
    const imageModelMethods = availableImageModels.find(m => m.id === selectedImageModel)?.methods;
    const imageModelIsPredict = isPredictImageModel(selectedImageModel, imageModelMethods);
    const isBusy = isGlobalRolling || isVisImageLoading || isVisTextLoading || isReplying;

    const fantasyCanonFor = (profile) => buildFantasyCanonBlock({
        ageFilter,
        heat,
        opener,
        userPersona,
        rolledAge: profile?.core_identity?.age_bracket
    });

    const textCall = (payload, signal) => callText({
        apiKey, model: selectedTextModel, payload, signal, onModelUsed: setSelectedTextModel
    });

    const imageCall = (promptText, inputImageBase64, signal, inputImageMimeType) => callImage({
        apiKey, model: selectedImageModel, methods: imageModelMethods, promptText, inputImageBase64, inputImageMimeType, signal
    });

    /* ---------- Snapshots & roster ---------- */

    const buildSnapshot = () => ({
        app_version: APP_VERSION,
        personaProfile,
        currentPrompt,
        systemPrompt,
        memory,
        visChatHistory,
        roleplayApiHistory,
        roleplayUiChat,
        generatedImage,
        generatedImagePhoto,
        generatedImage3d,
        generationHistory: capHistory(generationHistory),
        visualStyle,
        characterConcept,
        portraitStale,
        fantasy
    });

    /** Replaces everything that belongs to one character. Workspace preferences are left alone. */
    const applySnapshot = (snap) => {
        if (!snap || typeof snap !== 'object') return;
        if (snap.personaProfile) setPersonaProfile(reconcileProfile(JSON.parse(JSON.stringify(snap.personaProfile))));
        else setPersonaProfile(null);
        setCurrentPrompt(snap.currentPrompt || '');
        setSystemPrompt(snap.systemPrompt || '');
        setMemory(typeof snap.memory === 'string' ? snap.memory : '');
        setVisChatHistory(Array.isArray(snap.visChatHistory) && snap.visChatHistory.length ? snap.visChatHistory : [DEFAULT_VIS_WELCOME]);
        setRoleplayApiHistory(Array.isArray(snap.roleplayApiHistory) ? snap.roleplayApiHistory : []);
        setRoleplayUiChat(Array.isArray(snap.roleplayUiChat) ? snap.roleplayUiChat : []);
        setGeneratedImage(snap.generatedImage || null);
        setGeneratedImagePhoto(snap.generatedImagePhoto || null);
        setGeneratedImage3d(snap.generatedImage3d || null);
        setGenerationHistory(Array.isArray(snap.generationHistory) ? snap.generationHistory : []);
        if (snap.visualStyle === 'photo' || snap.visualStyle === '3d') {
            setVisualStyle(snap.visualStyle);
            localStorage.setItem('adonis_visual_style', snap.visualStyle);
        }
        setCharacterConcept(typeof snap.characterConcept === 'string' ? snap.characterConcept : '');
        setPortraitStale(!!snap.portraitStale);
        setPendingImage(null);
        setRoleplayUserInput('');
        if (snap.fantasy) {
            if (AGE_PRESETS.some(p => p.id === snap.fantasy.ageFilter)) setAgeFilter(snap.fantasy.ageFilter);
            if (HEAT_PRESETS.some(p => p.id === snap.fantasy.heat)) setHeat(snap.fantasy.heat);
            if (OPENER_PRESETS.some(p => p.id === snap.fantasy.opener)) setOpener(snap.fantasy.opener);
            if ([SEED_ANY, SEED_CHAOS].includes(snap.fantasy.seed) || SEEDS.some(s => s.id === snap.fantasy.seed)) setSeedChoice(snap.fantasy.seed);
            if (snap.fantasy.userPersona) setUserPersona({ ...loadFantasy().userPersona, ...snap.fantasy.userPersona });
        }
    };

    const resetCharacterState = () => {
        setPersonaProfile(null);
        setCurrentPrompt('');
        setSystemPrompt('');
        setMemory('');
        setVisChatHistory([DEFAULT_VIS_WELCOME]);
        setRoleplayApiHistory([]);
        setRoleplayUiChat([]);
        setGeneratedImage(null);
        setGeneratedImagePhoto(null);
        setGeneratedImage3d(null);
        setGenerationHistory([]);
        setPortraitStale(false);
        setPendingImage(null);
        thumbRef.current = { src: null, thumb: null };
    };

    /** Writes the open character to the roster. No-op until there is a rolled man to save. */
    const persistActive = async () => {
        if (!activeCharacterId || !personaProfile) return;
        let thumb = thumbRef.current.thumb;
        if (thumbRef.current.src !== generatedImage) {
            thumb = await makeThumb(generatedImage);
            thumbRef.current = { src: generatedImage, thumb };
        }
        const existing = contactsRef.current.find(c => c.id === activeCharacterId);
        const name = personaProfile.core_identity?.first_name || 'Unknown';
        const lastMessage = lastMessagePreview(roleplayUiChat);
        const changed = !existing || existing.name !== name || existing.lastMessage !== lastMessage || existing.thumb !== thumb;
        const meta = {
            id: activeCharacterId,
            name,
            ...(existing?.label ? { label: existing.label } : {}),
            tag: personaProfile.seed_label || '',
            thumb,
            lastMessage,
            updatedAt: changed ? Date.now() : existing.updatedAt
        };
        await putCharacter(meta, buildSnapshot());
        setContacts(prev => [meta, ...prev.filter(c => c.id !== meta.id)].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
    };

    const openCharacter = async (id) => {
        if (isBusy) return;
        if (id === activeCharacterId) { setShowContacts(false); return; }
        await persistActive().catch(() => {});
        const snap = await getCharacterSnapshot(id);
        if (!snap) { setError('Could not load that contact.'); return; }
        const meta = contactsRef.current.find(c => c.id === id);
        thumbRef.current = { src: snap.generatedImage || null, thumb: meta?.thumb || null };
        applySnapshot(snap);
        setActiveCharacterId(id);
        setError(null);
        setShowContacts(false);
    };

    const handleDeleteCharacter = async (contact) => {
        if (isBusy) return;
        if (!window.confirm(`Delete ${contact.label || contact.name} and his whole chat? This cannot be undone.`)) return;
        try {
            await deleteCharacter(contact.id);
            const remaining = contactsRef.current.filter(c => c.id !== contact.id);
            setContacts(remaining);
            if (contact.id === activeCharacterId) {
                const next = remaining[0];
                const snap = next ? await getCharacterSnapshot(next.id) : null;
                if (snap) {
                    thumbRef.current = { src: snap.generatedImage || null, thumb: next.thumb || null };
                    applySnapshot(snap);
                    setActiveCharacterId(next.id);
                } else {
                    resetCharacterState();
                    setActiveCharacterId(null);
                }
            }
        } catch (err) {
            setError(err.message || 'Could not delete that contact.');
        }
    };

    useEffect(() => {
        const cachedKey = localStorage.getItem('adonis_gemini_key');
        if (cachedKey) setApiKey(cachedKey);
        else setShowSettings(true);
        document.title = `Adonis Engine v${APP_VERSION} | Studio`;
    }, []);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const avail = await initStorage();
            if (cancelled) return;
            if (!avail.ok) setStorageWarning(avail.warning);
            await migrateLegacyIfNeeded();
            const [session, roster] = await Promise.all([loadCurrentSession(), listCharacters()]);
            if (cancelled) return;
            setContacts(roster);
            contactsRef.current = roster;
            const wanted = roster.find(c => c.id === session?.activeCharacterId) || roster[0];
            if (wanted) {
                const snap = await getCharacterSnapshot(wanted.id);
                if (cancelled) return;
                if (snap) {
                    thumbRef.current = { src: snap.generatedImage || null, thumb: wanted.thumb || null };
                    applySnapshot(snap);
                    setActiveCharacterId(wanted.id);
                }
            }
            skipSaveRef.current = false;
        })();
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        saveFantasy(fantasy);
    }, [ageFilter, heat, opener, seedChoice, userPersona]);

    useEffect(() => {
        if (!personaProfile) return;
        setSystemPrompt(composeSystemPrompt({
            template: rpPromptTemplate, profile: personaProfile, visualPrompt: currentPrompt, fantasy, memory
        }));
    }, [personaProfile, currentPrompt, heat, opener, userPersona, memory]);

    useEffect(() => {
        if (skipSaveRef.current || !personaProfile || !activeCharacterId) return;
        const t = setTimeout(() => {
            persistActive().catch(() => {
                const avail = getStorageAvailability();
                if (!avail.ok) setStorageWarning(avail.warning);
            });
        }, 800);
        return () => clearTimeout(t);
    }, [
        activeCharacterId, personaProfile, currentPrompt, systemPrompt, memory, visChatHistory,
        roleplayApiHistory, roleplayUiChat, generatedImage, generatedImagePhoto, generatedImage3d,
        generationHistory, visualStyle, characterConcept, portraitStale, ageFilter, heat, opener, seedChoice, userPersona
    ]);

    useEffect(() => {
        if (skipSaveRef.current) return;
        saveCurrentSession({ rosterVersion: 2, activeCharacterId }).catch(() => {});
    }, [activeCharacterId]);

    useEffect(() => { localStorage.setItem('adonis_text_model', selectedTextModel); }, [selectedTextModel]);
    useEffect(() => { localStorage.setItem('adonis_image_model', selectedImageModel); }, [selectedImageModel]);

    useEffect(() => {
        if (apiKey) fetchModels(apiKey);
    }, [apiKey]);

    useEffect(() => {
        if (activeMainTab === 'chat' && !isReplying && personaProfile) {
            setTimeout(() => rpInputRef.current?.focus(), 100);
        }
    }, [activeMainTab, isReplying, personaProfile]);

    useEffect(() => { visChatEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [visChatHistory]);

    /* ---------- Chat scroll: open at the newest message, follow only while at the bottom ---------- */

    const scrollChatToEnd = (smooth) => {
        const el = rpScrollRef.current;
        if (!el) return;
        stickToEndRef.current = true;
        // While our own scroll is on its way down, passing through the middle is not the reader leaving.
        autoScrollRef.current = Date.now() + 1500;
        setShowJumpToLatest(false);
        setHasUnseenMessages(false);
        // A long way back is a jump, not a slow glide through the whole thread.
        const far = el.scrollHeight - el.scrollTop - el.clientHeight > el.clientHeight * 2;
        el.scrollTo({ top: el.scrollHeight, behavior: smooth && !far ? 'smooth' : 'auto' });
    };

    const handleChatScroll = () => {
        const el = rpScrollRef.current;
        if (!el) return;
        const nearEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        if (nearEnd) {
            autoScrollRef.current = 0;
            stickToEndRef.current = true;
            setShowJumpToLatest(false);
            setHasUnseenMessages(false);
        } else if (Date.now() > autoScrollRef.current) {
            stickToEndRef.current = false;
            setShowJumpToLatest(true);
        }
    };

    /** Wheel, touch or grabbing the scrollbar: the reader has taken over from any scroll of ours. */
    const handleChatUserScrollIntent = () => { autoScrollRef.current = 0; };

    /** A photo that finishes loading makes the thread taller; stay pinned if we were. */
    const handleChatImageLoad = () => {
        const el = rpScrollRef.current;
        if (el && stickToEndRef.current) el.scrollTop = el.scrollHeight;
    };

    useLayoutEffect(() => {
        const el = rpScrollRef.current;
        if (!el) { chatViewRef.current = { key: '', count: 0 }; return; }
        const key = `${activeCharacterId || ''}|${activeMainTab}`;
        const count = roleplayUiChat.length;
        const prev = chatViewRef.current;
        chatViewRef.current = { key, count };

        // Opening a thread (reload, another contact, back to the chat tab): jump, do not animate.
        if (prev.key !== key || prev.count === 0) { scrollChatToEnd(false); return; }

        const grew = count > prev.count;
        const mine = grew && roleplayUiChat[count - 1]?.role === 'user';
        if (stickToEndRef.current || mine) scrollChatToEnd(true);
        else if (grew) setHasUnseenMessages(true);
    }, [roleplayUiChat, isChatTyping, activeCharacterId, activeMainTab]);

    const updateApiKey = (val) => {
        setApiKey(val);
        localStorage.setItem('adonis_gemini_key', val);
    };

    const fetchModels = async (key) => {
        setIsLoadingModels(true);
        try {
            if (!key || key.trim() === '') {
                setAvailableTextModels(CANVAS_TEXT_MODELS);
                setAvailableImageModels(CANVAS_IMAGE_MODELS);
                setIsLoadingModels(false);
                return;
            }
            const response = await fetch(listModelsUrl(), { headers: geminiHeaders(key) });
            if (!response.ok) throw new Error('Failed to fetch models');
            const data = await response.json();
            if (!data.models) return;

            const textOpts = [];
            const imageOpts = [];
            data.models.forEach(model => {
                const name = model.name.toLowerCase();
                const methods = model.supportedGenerationMethods || [];
                if (name.includes('embedding') || name.includes('aqa') || name.includes('answer') || name.includes('veo')) return;
                const modelId = model.name.replace('models/', '');
                const modelObj = { id: modelId, displayName: model.displayName || modelId, methods };
                if (name.includes('imagen') || name.includes('image')) imageOpts.push(modelObj);
                if (methods.includes('generateContent') && !name.includes('vision') && !name.includes('image') && !isBlockedGenerateContentId(modelId)) {
                    textOpts.push(modelObj);
                }
            });

            const sortFn = (a, b) => {
                const aG = a.id.includes('gemini'), bG = b.id.includes('gemini');
                if (aG && !bG) return -1;
                if (!aG && bG) return 1;
                return b.id.localeCompare(a.id);
            };
            textOpts.sort(sortFn);
            imageOpts.sort(sortFn);

            setAvailableTextModels(textOpts);
            setAvailableImageModels(imageOpts);
            const pickedText = pickGenerateContentTextModel(textOpts, selectedTextModel);
            if (pickedText && pickedText !== selectedTextModel) setSelectedTextModel(pickedText);
            if (imageOpts.length > 0 && !imageOpts.find(m => m.id === selectedImageModel)) {
                const d = imageOpts.find(m => m.id.includes('flash-image') && !isStaleDatedPreview(m.id))
                    || imageOpts.find(m => m.id.includes('flash-image') || m.id.includes('imagen'));
                setSelectedImageModel(d ? d.id : imageOpts[0].id);
            }
        } catch (e) {
            console.warn('Could not fetch models, using defaults.', e.message);
            setAvailableTextModels(CANVAS_TEXT_MODELS);
            setAvailableImageModels(CANVAS_IMAGE_MODELS);
        } finally {
            setIsLoadingModels(false);
        }
    };

    /* ---------- Exports ---------- */

    const exportName = () => personaProfile?.core_identity?.first_name || 'session';

    const handleExportPersona = () => {
        if (!personaProfile) return;
        downloadBlob(`AES_Persona_${exportName()}.txt`, new Blob([buildPersonaExportText(personaProfile)], { type: 'text/plain' }));
    };

    const chatHasMessages = roleplayUiChat.some(m => m.role !== 'system' && (m.text || m.image));

    /** Opens the print dialog on a clean copy of the chat; "Save as PDF" there makes the file. */
    const handleExportChatPdf = () => {
        if (!chatHasMessages) return;
        const html = buildTranscriptHtml({
            name: personaProfile?.core_identity?.first_name,
            portrait: generatedImage,
            messages: roleplayUiChat,
            exportedAt: new Date()
        });
        document.getElementById('chat-print-frame')?.remove();
        const frame = document.createElement('iframe');
        frame.id = 'chat-print-frame';
        frame.setAttribute('aria-hidden', 'true');
        frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
        frame.onload = async () => {
            const win = frame.contentWindow;
            const doc = frame.contentDocument;
            if (!win || !doc) { setError('Could not open the print view.'); return; }
            try {
                await Promise.all(Array.from(doc.images).map(img => (img.decode ? img.decode().catch(() => {}) : null)));
            } catch (_) { /* print anyway */ }
            win.addEventListener('afterprint', () => frame.remove());
            win.focus();
            win.print();
        };
        frame.srcdoc = html;
        document.body.appendChild(frame);
    };

    const handleExportCardJson = () => {
        if (!personaProfile) return;
        downloadJson(`${exportName()}.card.json`, buildCharacterCard(personaProfile, fantasy));
    };

    const handleExportCardPng = async () => {
        if (!personaProfile) return;
        if (!generatedImage) { setError('Generate a portrait first: the card is embedded in his picture.'); return; }
        try {
            const card = buildCharacterCard(personaProfile, fantasy);
            const png = addPngTextChunk(await dataUrlToPngBytes(generatedImage), 'chara', base64FromUtf8(JSON.stringify(card)));
            downloadBlob(`${exportName()}.card.png`, new Blob([png], { type: 'image/png' }));
        } catch (err) {
            setError(err.message || 'Could not build the card image.');
        }
    };

    const handleExportJson = () => {
        downloadJson(`adonis-${exportName()}-${Date.now()}.json`, buildSnapshot());
    };

    /** A backup file comes back as a new contact; it never overwrites the open one. */
    const handleImportJson = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file || isBusy) return;
        try {
            const data = await readJsonFile(file);
            if (data?.spec === 'chara_card_v2') throw new Error('That is a character card. Import takes an Adonis backup (Export backup).');
            if (!data?.personaProfile) throw new Error('That file is not an Adonis backup.');
            await persistActive().catch(() => {});
            thumbRef.current = { src: null, thumb: null };
            applySnapshot(data);
            setActiveCharacterId(newCharacterId());
            setShowSettings(false);
        } catch (err) {
            setError(err.message);
        }
    };

    /* ---------- Portrait ---------- */

    const fetchLlmPersonaDepth = async (profile, conceptFilter) => {
        const text = await textCall(buildDepthPayload(profile, conceptFilter, fantasyCanonFor(profile)));
        const parsed = parsePersonaDepthJson(text);
        if (!parsed) throw new Error('Persona depth model returned invalid JSON.');
        return normalizePersonaDepth(parsed);
    };

    const addToHistory = (img, promptText, currentChat, extras = {}) => {
        const { imagePhoto, image3d, visualStyle: itemStyle, profileSnapshot } = extras;
        const histProfile = profileSnapshot ?? personaProfile;
        setGenerationHistory(prev => capHistory([{
            id: Date.now(),
            image: img,
            imagePhoto: imagePhoto ?? null,
            image3d: image3d ?? null,
            prompt: promptText,
            chat: JSON.parse(JSON.stringify(currentChat)),
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            visualStyle: itemStyle ?? visualStyle,
            profile: histProfile ? JSON.parse(JSON.stringify(histProfile)) : null
        }, ...prev]));
    };

    /** Brings back an earlier portrait of this contact (and the trait sheet it was drawn from). The chat is untouched. */
    const restoreHistoryItem = (item) => {
        const imgPhoto = item.imagePhoto ?? null;
        const img3d = item.image3d ?? null;
        setGeneratedImagePhoto(imgPhoto);
        setGeneratedImage3d(img3d);
        setGeneratedImage((visualStyle === 'photo' && imgPhoto) || (visualStyle === '3d' && img3d) || item.image);
        setCurrentPrompt(item.prompt);
        setVisChatHistory(item.chat);
        setShowHistory(false);
        setError(null);
        setPortraitStale(false);
        if (item.profile) setPersonaProfile(reconcileProfile(JSON.parse(JSON.stringify(item.profile))));
    };

    const copyText = (text, id) => {
        if (!text) return;
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (err) { navigator.clipboard.writeText(text).catch(e => console.error(e)); }
        document.body.removeChild(ta);
        setCopyFeedback(prev => ({ ...prev, [id]: true }));
        setTimeout(() => setCopyFeedback(prev => ({ ...prev, [id]: false })), 2000);
    };

    const downloadImage = () => {
        const imgSrc = fullScreenImageUrl || generatedImage;
        if (!imgSrc) return;
        const link = document.createElement('a');
        link.href = imgSrc;
        link.download = `adonis-${personaProfile?.core_identity?.first_name || 'engine'}-${Date.now()}.png`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    /**
     * Renders `promptText`. By default the current portrait is sent along so the model edits it;
     * `forceTextOnly` starts from a blank canvas (a new roll, a style switch).
     */
    const executeGeneration = async (promptText, historySnapshot, options = {}) => {
        const profileForCanon = options.profileForImage ?? personaProfile;
        setIsVisImageLoading(true);
        const promptMsg = { role: 'model', text: promptText, type: 'prompt' };
        const historyWithPrompt = [...historySnapshot, promptMsg];
        setVisChatHistory(historyWithPrompt);
        setCurrentPrompt(promptText);

        try {
            let inputImageBase64 = null;
            if (generatedImage && !options.forceTextOnly && !imageModelIsPredict) {
                inputImageBase64 = generatedImage.split(',')[1];
            }
            const imageUrl = await imageCall(groundedImagePrompt(profileForCanon, promptText), inputImageBase64);
            setGeneratedImage(imageUrl);
            setPortraitStale(false);
            const styleForCache = options.targetStyle ?? visualStyle;
            const fresh = !!options.freshCharacter;
            if (styleForCache === 'photo') setGeneratedImagePhoto(imageUrl);
            else setGeneratedImage3d(imageUrl);

            const modeLabel = inputImageBase64 ? 'Refined previous image' : 'Generated new image';
            const finalChat = [...historyWithPrompt, { role: 'system', text: `${modeLabel} using ${selectedImageModel}.`, type: 'text' }];
            setVisChatHistory(finalChat);
            if (!options.skipAddToHistory) {
                addToHistory(imageUrl, promptText, finalChat, {
                    imagePhoto: styleForCache === 'photo' ? imageUrl : (fresh ? null : generatedImagePhoto),
                    image3d: styleForCache === '3d' ? imageUrl : (fresh ? null : generatedImage3d),
                    visualStyle: styleForCache,
                    profileSnapshot: profileForCanon
                });
            }
            return imageUrl;
        } catch (err) {
            if (err.message === SAFETY_BLOCK) {
                setIsVisSanitizing(true);
                try {
                    const sanitizedPrompt = await textCall(buildSanitizePayload(promptText));
                    setVisChatHistory(prev => [...prev, { role: 'system', text: 'Safety filter triggered.', type: 'safety-recovery', proposedPrompt: sanitizedPrompt }]);
                } catch (sanitizeErr) {
                    setError('Safety block detected, and auto-fix failed.');
                    setVisChatHistory(prev => [...prev, { role: 'system', text: 'Safety block detected. Could not auto-fix.', type: 'text' }]);
                } finally {
                    setIsVisSanitizing(false);
                }
            } else {
                setError(err.message);
                setVisChatHistory(prev => [...prev, { role: 'system', text: `Error: ${err.message}`, type: 'text' }]);
                throw err;
            }
        } finally {
            setIsVisImageLoading(false);
        }
    };

    const handleVisChatSubmit = async (e) => {
        e.preventDefault();
        if (!visUserInput.trim()) return;
        const modificationText = visUserInput.trim();
        const newMsg = { role: 'user', text: modificationText, type: 'text' };
        const updatedChat = [...visChatHistory, newMsg];
        setVisChatHistory(updatedChat);
        setVisUserInput('');
        setIsVisTextLoading(true);
        setError(null);

        const hasImage = !!generatedImage;

        try {
            let promptToSend;
            if (hasImage && !imageModelIsPredict) {
                promptToSend = modificationText;
                setIsVisTextLoading(false);
            } else {
                const prefix = personaProfile
                    ? canonPrefix(personaProfile, fantasyCanonFor(personaProfile))
                    : `${buildFantasyCanonBlock({ ageFilter, heat, opener, userPersona })}\n\n`;
                const promptContext = currentPrompt
                    ? `${prefix}CURRENT PROMPT:\n"${currentPrompt}"\n\nUSER REQUEST: Change the character based on this instruction: "${modificationText}".\nKeep AGE LOCK and opener canon unless the user explicitly names a new age or relationship.\n\nRemember to output ONLY the updated full prompt in the structured format.`
                    : `${prefix}USER REQUEST: Create a new male character description.\n\nINSTRUCTION: ${modificationText}.\nKeep AGE LOCK and opener canon unless the user explicitly names a new age or relationship.\n\nEnsure you use the full structured format with all sections.`;
                const payload = {
                    contents: [{ parts: [{ text: promptContext }] }],
                    systemInstruction: { parts: [{ text: DEFAULT_SYSTEM_PROMPT }] }
                };
                promptToSend = await textCall(payload);
                promptToSend = applyStyleToPrompt(promptToSend, visualStyle, STYLE_SECTIONS);
                setIsVisTextLoading(false);
            }
            await executeGeneration(promptToSend, updatedChat);
        } catch (err) {
            setError(err.message);
            setIsVisTextLoading(false);
        }
    };

    const handleRetrySafeVis = (safePrompt) => {
        executeGeneration(safePrompt, [...visChatHistory, { role: 'user', text: 'Accepted safety modification.', type: 'text' }]).catch(() => {});
    };

    const handleStyleToggle = async () => {
        const newStyle = visualStyle === 'photo' ? '3d' : 'photo';
        setVisualStyle(newStyle);
        localStorage.setItem('adonis_visual_style', newStyle);
        if (!generatedImage) return;

        const alternateCached = newStyle === '3d' ? generatedImage3d : generatedImagePhoto;
        if (alternateCached) {
            setGeneratedImage(alternateCached);
            setGenerationHistory(prev => {
                if (prev.length === 0) return prev;
                const updated = [...prev];
                updated[0] = { ...updated[0], image: alternateCached, visualStyle: newStyle };
                return capHistory(updated);
            });
            return;
        }

        setError(null);
        const promptToSend = applyStyleToPrompt(currentPrompt, newStyle, STYLE_SECTIONS);
        const historySnapshot = [...visChatHistory, { role: 'user', text: `Regenerate in ${newStyle === '3d' ? '3D animated' : 'photo realistic'} style`, type: 'text' }];
        try {
            const newImageUrl = await executeGeneration(promptToSend, historySnapshot, { skipAddToHistory: false, targetStyle: newStyle, forceTextOnly: true });
            if (newImageUrl) {
                setGenerationHistory(prev => {
                    if (prev.length < 2) return prev;
                    const updated = [...prev];
                    const prevItem = updated[1];
                    updated[1] = {
                        ...prevItem,
                        imagePhoto: newStyle === 'photo' ? newImageUrl : (prevItem.imagePhoto ?? (prevItem.visualStyle === 'photo' ? prevItem.image : null)),
                        image3d: newStyle === '3d' ? newImageUrl : (prevItem.image3d ?? (prevItem.visualStyle === '3d' ? prevItem.image : null))
                    };
                    return capHistory(updated);
                });
            } else {
                setVisualStyle(visualStyle);
                localStorage.setItem('adonis_visual_style', visualStyle);
            }
        } catch (err) {
            setError(err.message);
            setVisualStyle(visualStyle);
            localStorage.setItem('adonis_visual_style', visualStyle);
        }
    };

    /* ---------- Chat ---------- */

    const addChatNote = (text) => setRoleplayUiChat(prev => [...prev, { id: nextMsgId(), role: 'system', text }]);

    /**
     * Plays a raw model reply as timed bubbles (and selfies). Returns the history entry for what
     * was actually delivered, or null if it was stopped before the first bubble.
     */
    const playReply = async (rawReply, { profile, portrait, appearance, signal }) => {
        const delivered = [];
        for (const block of parseReply(rawReply)) {
            if (signal?.aborted) break;
            setIsChatTyping(true);
            const waited = await sleep(block.delayMs, signal);
            setIsChatTyping(false);
            if (!waited) break;

            const id = nextMsgId();
            setRoleplayUiChat(prev => [...prev, { id, role: 'model', text: block.text || '*[Sending a photo...]*' }]);
            delivered.push(block.historyText);

            if (block.picDesc) {
                const patch = (fields) => setRoleplayUiChat(prev => prev.map(msg => (msg.id === id ? { ...msg, ...fields } : msg)));
                try {
                    // A generateContent image model takes his portrait as a reference, so the selfie is the same man.
                    const useReference = !!portrait && !imageModelIsPredict;
                    const [refMeta, refData] = useReference ? portrait.split(',') : [];
                    const prompt = buildSelfiePrompt({
                        profile,
                        picDesc: block.picDesc,
                        // The prompt that produced his portrait: his looks and the rendering style.
                        appearance: appearance ? applyStyleToPrompt(appearance, visualStyle, STYLE_SECTIONS) : '',
                        hasReference: useReference
                    });
                    const picUrl = await imageCall(prompt, useReference ? refData : null, signal, refMeta?.match(/^data:([^;]+)/)?.[1]);
                    patch({
                        image: picUrl,
                        text: block.text || '',
                        imageInfo: `Drawn by ${selectedImageModel} ${useReference ? 'using his portrait as reference' : 'from text only (no portrait reference)'}`
                    });
                } catch (imgErr) {
                    const why = imgErr.name === 'AbortError' ? 'cancelled'
                        : imgErr.message === SAFETY_BLOCK ? 'blocked by the image safety filter' : imgErr.message;
                    patch({ text: `${block.text}${block.text ? '\n' : ''}*(Photo failed to send: ${why})*` });
                }
            }
        }
        return delivered.length ? { role: 'model', parts: [{ text: delivered.join('\n\n') }] } : null;
    };

    /** Folds the oldest turns into `memory` once the thread outgrows what is sent each turn. */
    const maybeFoldMemory = async (history) => {
        const count = foldCount(history);
        if (!count || foldingRef.current) return;
        foldingRef.current = true;
        try {
            const name = personaProfile?.core_identity?.first_name || 'Him';
            const updated = await textCall(buildMemoryPayload(memoryRef.current, history.slice(0, count), name));
            setMemory(updated.trim());
            setRoleplayApiHistory(prev => prev.slice(count));
        } catch (err) {
            console.warn('Memory update failed; will retry after the next reply.', err);
        } finally {
            foldingRef.current = false;
        }
    };

    /** Asks him for the next reply to `history` and plays it. */
    const requestReply = async (history) => {
        const controller = new AbortController();
        abortRef.current = controller;
        setIsReplying(true);
        setIsChatTyping(true);
        setError(null);
        try {
            const replyText = await textCall({
                contents: buildContents(history),
                systemInstruction: { parts: [{ text: systemPrompt }] },
                generationConfig: { temperature: 0.8 }
            }, controller.signal);
            const entry = await playReply(replyText, { profile: personaProfile, portrait: generatedImage, appearance: currentPrompt, signal: controller.signal });
            const next = entry ? [...history, entry] : history;
            setRoleplayApiHistory(next);
            if (controller.signal.aborted) addChatNote('Stopped.');
            else maybeFoldMemory(next);
        } catch (err) {
            if (err.name === 'AbortError') {
                addChatNote('Stopped.');
            } else {
                setError(err.message);
                addChatNote(`Error: ${err.message}`);
            }
        } finally {
            setIsChatTyping(false);
            setIsReplying(false);
            abortRef.current = null;
        }
    };

    /** He texts first: plays the opening line written for him at roll time. */
    const playOpening = async (profile, portrait, appearance) => {
        if (!profile?.first_message) return;
        const controller = new AbortController();
        abortRef.current = controller;
        setIsReplying(true);
        try {
            const entry = await playReply(profile.first_message, { profile, portrait, appearance, signal: controller.signal });
            if (entry) setRoleplayApiHistory([entry]);
        } finally {
            setIsChatTyping(false);
            setIsReplying(false);
            abortRef.current = null;
        }
    };

    const stopReply = () => abortRef.current?.abort();

    const handleImageUpload = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onloadend = () => { setPendingImage(reader.result); rpInputRef.current?.focus(); };
        reader.readAsDataURL(file);
        e.target.value = '';
    };

    const handleRpSubmit = async (e) => {
        e.preventDefault();
        const userText = roleplayUserInput.trim();
        if ((!userText && !pendingImage) || !personaProfile || isReplying) return;

        setRoleplayUserInput('');
        const imageDisplay = pendingImage;
        setPendingImage(null);

        const parts = [];
        if (userText) parts.push({ text: userText });
        if (imageDisplay) {
            const [meta, base64Data] = imageDisplay.split(',');
            parts.push({ inlineData: { mimeType: meta.split(':')[1].split(';')[0], data: base64Data } });
        }

        setRoleplayUiChat(prev => [...prev, { id: nextMsgId(), role: 'user', text: userText, image: imageDisplay }]);
        const updatedApiHistory = [...roleplayApiHistory, { role: 'user', parts }];
        setRoleplayApiHistory(updatedApiHistory);
        await requestReply(updatedApiHistory);
    };

    const lastUserBubbleIndex = (() => {
        for (let i = roleplayUiChat.length - 1; i >= 0; i--) if (roleplayUiChat[i].role === 'user') return i;
        return -1;
    })();
    const canRewind = !!personaProfile && !isReplying && lastUserBubbleIndex >= 0 && roleplayApiHistory.some(e => e.role === 'user');

    /** Throws away his answer to your last message and asks again. */
    const regenerateReply = async () => {
        if (!canRewind) return;
        const history = [...roleplayApiHistory];
        while (history.length && history[history.length - 1].role === 'model') history.pop();
        setRoleplayUiChat(prev => prev.slice(0, lastUserBubbleIndex + 1));
        setRoleplayApiHistory(history);
        await requestReply(history);
    };

    /** Takes your last message (and everything after it) back into the input box. */
    const editLastMessage = () => {
        if (!canRewind) return;
        const msg = roleplayUiChat[lastUserBubbleIndex];
        let cut = roleplayApiHistory.length - 1;
        while (cut >= 0 && roleplayApiHistory[cut].role !== 'user') cut--;
        setRoleplayUiChat(prev => prev.slice(0, lastUserBubbleIndex));
        setRoleplayApiHistory(cut >= 0 ? roleplayApiHistory.slice(0, cut) : roleplayApiHistory);
        setRoleplayUserInput(msg.text || '');
        setPendingImage(msg.image || null);
        setError(null);
        rpInputRef.current?.focus();
    };

    const clearRpChat = () => {
        if (isReplying || !personaProfile) return;
        setRoleplayApiHistory([]);
        setMemory('');
        setRoleplayUiChat([{ id: nextMsgId(), role: 'system', text: `Chat cleared. ${personaProfile.first_message ? '' : `Say hi to ${personaProfile.core_identity?.first_name}.`}`.trim() }]);
        setPendingImage(null);
        setError(null);
        playOpening(personaProfile, generatedImage, currentPrompt);
    };

    /* ---------- Rolling ---------- */

    const generateNewBase = async ({ inPlace = false } = {}) => {
        setError(null);
        if (!apiKey) {
            setError('API Key Required. Please enter it in Settings.');
            setShowSettings(true);
            return;
        }

        const previous = personaProfile;
        const previousId = activeCharacterId;
        // A roll makes a new contact; the man who was open is saved first and stays in the roster.
        await persistActive().catch(() => {});
        const targetId = inPlace && previousId ? previousId : newCharacterId();
        let established = false;

        setIsGlobalRolling(true);
        setActiveMainTab('visualizer');
        setShowDossier(false);
        resetCharacterState();
        setActiveCharacterId(targetId);
        setVisChatHistory([{ role: 'system', text: 'Rolling character & synthesizing visuals...', type: 'text' }]);
        setIsVisTextLoading(true);
        setRoleplayUiChat([{ id: nextMsgId(), role: 'system', text: 'Synthesizing psychological profile and portrait...' }]);

        const conceptTrimmed = characterConcept.trim();

        // The dice cannot read the concept box, so a model call first turns it into a plan:
        // which type to roll, which traits to pin, and what the portrait must show.
        let plan = null;
        if (conceptTrimmed) {
            setVisChatHistory([{ role: 'system', text: 'Reading your concept...', type: 'text' }]);
            try {
                const planText = await textCall(buildConceptPayload({
                    concept: conceptTrimmed, archetypes: MERGED_ARCHETYPES, seeds: SEEDS, ageFilter
                }));
                plan = parseConceptPlan(planText, { archetypes: MERGED_ARCHETYPES, seeds: SEEDS, ageFilter });
            } catch (err) {
                console.warn('Concept plan failed; rolling without pinned traits.', err);
            }
            setVisChatHistory([{ role: 'system', text: 'Rolling character & synthesizing visuals...', type: 'text' }]);
        }

        const profile = rollCharacter(MERGED_ARCHETYPES, {
            locks: lockedPaths,
            previousProfile: previous,
            ageFilter,
            seeds: SEEDS,
            // A type picked in Settings stays; otherwise the concept chooses one.
            seedChoice: seedChoice === SEED_ANY && plan?.seedId ? plan.seedId : seedChoice,
            conflicts: CONFLICTS,
            fixed: plan?.fixed
        });
        const concept = conceptRecord(conceptTrimmed, plan);
        if (concept) profile.concept = concept;

        const pinnedCount = plan ? Object.keys(plan.fixed).length : 0;
        const contextMsg = conceptTrimmed
            ? `Rolled with guidance: "${conceptTrimmed}"${plan ? ` (${profile.seed_label}; ${pinnedCount} trait${pinnedCount === 1 ? '' : 's'} pinned${concept.must_show.length ? `; must show: ${concept.must_show.join(', ')}` : ''})` : ' (could not read the concept into traits; it was passed to the writer as text only)'}`
            : `Base identity rolled: ${profile.core_identity.first_name} (${profile.seed_label})`;

        const visualPayload = {
            contents: [{ parts: [{ text: buildRollSeedInstruction({ profile, concept: concept || conceptTrimmed, fantasyBlock: fantasyCanonFor(profile) }) }] }],
            systemInstruction: { parts: [{ text: DEFAULT_SYSTEM_PROMPT }] }
        };

        let depthError = null;
        const depthPromise = fetchLlmPersonaDepth(profile, conceptTrimmed).catch((err) => {
            depthError = err;
            console.warn('Persona depth LLM failed:', err);
            return normalizePersonaDepth({});
        });

        try {
            const [newPromptTextRaw, depthFields] = await Promise.all([
                textCall(visualPayload),
                depthPromise
            ]);
            if (depthError) {
                setError(`Persona depth used defaults: ${depthError.message}`);
            }

            const newPromptText = applyStyleToPrompt(newPromptTextRaw, visualStyle, STYLE_SECTIONS);
            const merged = { ...profile, ...depthFields };
            setPersonaProfile(merged);
            setCurrentPrompt(newPromptText);
            established = true;

            const tag = [merged.mbti, merged.enneagram].filter(Boolean).join(' · ') || merged.seed_label || 'Ready';
            setRoleplayUiChat([{
                id: nextMsgId(),
                role: 'system',
                text: `Target Acquired: ${merged.core_identity.first_name} (${tag}).`
            }]);

            setIsVisTextLoading(false);
            // His opening text plays while the portrait renders.
            const opening = playOpening(merged, null, newPromptText);
            await executeGeneration(newPromptText, [{ role: 'system', text: contextMsg, type: 'text' }], {
                profileForImage: merged, forceTextOnly: true, freshCharacter: true
            });
            await opening;
        } catch (err) {
            setError(err.message);
            setIsVisTextLoading(false);
            if (!established) {
                // Nothing was created: go back to the man who was open before the roll.
                const snap = previousId ? await getCharacterSnapshot(previousId) : null;
                if (snap) {
                    applySnapshot(snap);
                    setActiveCharacterId(previousId);
                } else {
                    resetCharacterState();
                    setActiveCharacterId(null);
                }
            }
        } finally {
            setIsGlobalRolling(false);
        }
    };

    const toggleLock = (path) => {
        setLockedPaths(prev => {
            const next = prev.includes(path) ? prev.filter(p => p !== path) : [...prev, path];
            localStorage.setItem('adonis_locked_paths', JSON.stringify(next));
            return next;
        });
    };

    const handleRerollPath = (path) => {
        if (!personaProfile || lockedPaths.includes(path)) return;
        const next = rerollPath(personaProfile, MERGED_ARCHETYPES, path, { ageFilter, conflicts: CONFLICTS });
        setPersonaProfile(next);
        if (VISUAL_TRAIT_PATHS.has(path)) setPortraitStale(true);
    };

    const handleRerollPsychology = async () => {
        if (!personaProfile || !apiKey) return;
        setIsRerollingPsych(true);
        setError(null);
        try {
            const depth = await fetchLlmPersonaDepth(personaProfile, characterConcept.trim());
            setPersonaProfile({ ...personaProfile, ...depth });
        } catch (err) {
            setError(err.message);
        } finally {
            setIsRerollingPsych(false);
        }
    };

    const applyDaddyPreset = () => {
        setAgeFilter(DADDY_PRESET.ageFilter);
        setHeat(DADDY_PRESET.heat);
        setOpener(DADDY_PRESET.opener);
    };

    const TraitRow = ({ label, path, value, span }) => {
        const locked = lockedPaths.includes(path);
        const canReroll = Array.isArray(getByPath(MERGED_ARCHETYPES, path));
        return (
            <li className={`flex items-start gap-2 ${span ? 'md:col-span-2' : ''}`}>
                <span className="text-slate-500 shrink-0">{label}:</span>
                <span className="flex-1 min-w-0">{value ?? '—'}</span>
                {canReroll && (
                    <span className="flex items-center gap-0.5 shrink-0">
                        <button type="button" onClick={() => toggleLock(path)} title={locked ? 'Unlock for next roll' : 'Lock across rolls'} className={`p-1 rounded ${locked ? 'text-amber-400 bg-amber-500/10' : 'text-slate-500 hover:text-slate-300'}`}>
                            {locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        </button>
                        <button type="button" onClick={() => handleRerollPath(path)} disabled={locked || isGlobalRolling} title={locked ? 'Unlock to reroll' : 'Reroll this trait'} className="p-1 rounded text-slate-500 hover:text-emerald-400 disabled:opacity-30">
                            <Dices className="w-3 h-3" />
                        </button>
                    </span>
                )}
            </li>
        );
    };

    const fieldClass = 'w-full bg-slate-900 border border-slate-600 rounded px-3 py-2 text-sm text-white outline-none';
    const labelClass = 'block text-xs font-semibold text-slate-400 uppercase mb-2';

    return (
        <div className="flex flex-col h-screen bg-slate-900 text-slate-100 font-sans overflow-hidden relative">

            <div className="flex-none p-4 border-b border-slate-700 flex justify-between items-center bg-slate-900/90 z-30 shadow-md">
                <div className="flex items-center gap-3">
                    <Sparkles className="w-5 h-5 text-indigo-400" />
                    <h1 className="font-bold text-lg tracking-wide hidden sm:block">Adonis Engine <span className="font-normal text-slate-500">| Studio</span> <span className="text-xs font-normal text-slate-600 ml-1">v{APP_VERSION}</span></h1>
                    <div className="flex items-center gap-1 bg-slate-800 rounded-full p-0.5" role="group" aria-label="Visual style">
                        <button onClick={() => { if (visualStyle !== 'photo') handleStyleToggle(); }} disabled={isVisImageLoading || isVisTextLoading || isVisSanitizing} className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${visualStyle === 'photo' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'}`}>Photo</button>
                        <button onClick={() => { if (visualStyle !== '3d') handleStyleToggle(); }} disabled={isVisImageLoading || isVisTextLoading || isVisSanitizing} className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${visualStyle === '3d' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'}`}>3D</button>
                    </div>
                    <button onClick={() => { setShowContacts(!showContacts); setShowHistory(false); }} className={`p-2 rounded-full transition-colors flex items-center gap-2 ${showContacts ? 'bg-indigo-600 text-white' : 'hover:bg-slate-800 text-slate-400'}`} title="Everyone you have rolled">
                        <Users className="w-5 h-5" />
                        <span className="text-xs font-semibold hidden sm:block">Contacts{contacts.length ? ` (${contacts.length})` : ''}</span>
                    </button>
                    <button onClick={() => { setShowHistory(!showHistory); setShowContacts(false); }} className={`p-2 rounded-full transition-colors flex items-center gap-2 ${showHistory ? 'bg-indigo-600 text-white' : 'hover:bg-slate-800 text-slate-400'}`} title="Earlier portraits of this contact">
                        <History className="w-5 h-5" />
                        <span className="text-xs font-semibold hidden sm:block">Portraits</span>
                    </button>
                </div>
                <div className="flex items-center gap-2">
                    {personaProfile && activeMainTab === 'chat' && (
                        <button onClick={clearRpChat} disabled={isReplying} className="p-2 text-xs font-semibold rounded-md text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40 transition-colors hidden sm:block" title="Wipes the thread and his memory of it; he opens again">Clear Chat</button>
                    )}
                    <button onClick={() => setShowSettings(!showSettings)} className={`p-2 rounded-full transition-colors ${showSettings ? 'bg-slate-800 text-white' : 'text-slate-400 hover:bg-slate-800'}`}>
                        <Settings className="w-5 h-5" />
                    </button>
                </div>
            </div>

            {showSettings && (
                <div className="absolute top-16 right-4 w-[22rem] max-h-[85vh] overflow-y-auto p-5 bg-slate-800 border border-slate-700 rounded-xl z-50 shadow-2xl animate-in fade-in slide-in-from-top-4">
                    <div className="flex justify-between items-center mb-3">
                        <h3 className="font-bold text-sm uppercase text-slate-300">Studio Options</h3>
                        <button onClick={() => setShowSettings(false)} className="text-slate-400 hover:text-white"><X className="w-4 h-4" /></button>
                    </div>
                    <div className="flex bg-slate-900 rounded-lg p-0.5 mb-4 border border-slate-700">
                        {['studio', 'fantasy', 'export'].map(tab => (
                            <button key={tab} onClick={() => setSettingsTab(tab)} className={`flex-1 py-1.5 text-[11px] font-bold uppercase rounded-md ${settingsTab === tab ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'}`}>{tab}</button>
                        ))}
                    </div>

                    {storageWarning && (
                        <p className="text-[10px] text-amber-300 bg-amber-900/30 border border-amber-700/40 rounded px-2 py-1.5 mb-3">{storageWarning}</p>
                    )}

                    {settingsTab === 'studio' && (
                        <div className="space-y-4">
                            {personaProfile && (
                                <div className="flex gap-2">
                                    <button onClick={() => { setShowDossier(true); setShowSettings(false); }} className="flex-1 bg-indigo-600/20 border border-indigo-500/50 hover:bg-indigo-600/40 text-indigo-300 font-bold py-2.5 rounded-lg flex justify-center items-center gap-2 transition-all">
                                        <Fingerprint className="w-4 h-4" /> View Persona
                                    </button>
                                    <button onClick={handleExportPersona} className="bg-slate-700 hover:bg-slate-600 text-slate-300 border border-slate-600 font-bold px-3 rounded-lg flex justify-center items-center transition-all" title="Export Persona (.txt)"><FileDown className="w-4 h-4" /></button>
                                </div>
                            )}
                            <hr className="border-slate-700" />
                            <div>
                                <label className={labelClass}>Google Gemini API Key</label>
                                <input type="password" value={apiKey} onChange={(e) => updateApiKey(e.target.value)} placeholder="Paste your API key here..." className={fieldClass} />
                                <p className="text-[10px] text-slate-500 mt-1 flex items-center gap-1">
                                    {isLoadingModels && <Loader2 className="w-3 h-3 animate-spin" />}
                                    {apiKey ? 'Custom Key Active. Fetching models...' : 'Enter key to load models.'}
                                </p>
                            </div>
                            <div>
                                <label className={`${labelClass} flex items-center gap-2`}><LayoutGrid className="w-3 h-3" /> Workspace Layout</label>
                                <select value={layout} onChange={(e) => { setLayout(e.target.value); localStorage.setItem('adonis_layout', e.target.value); }} className={fieldClass}>
                                    <option value="chat-right">Image Left, Chat Right</option>
                                    <option value="chat-left">Image Right, Chat Left</option>
                                    <option value="chat-bottom">Image Top, Chat Bottom</option>
                                </select>
                            </div>
                            <div>
                                <label className={`${labelClass} flex items-center gap-2`}><Type className="w-3 h-3" /> Text Model</label>
                                <select value={selectedTextModel} onChange={(e) => setSelectedTextModel(e.target.value)} className={fieldClass}>
                                    {availableTextModels.map(m => <option key={m.id} value={m.id}>{m.displayName}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className={`${labelClass} flex items-center gap-2`}><ImageIcon className="w-3 h-3" /> Image Model</label>
                                <select value={selectedImageModel} onChange={(e) => setSelectedImageModel(e.target.value)} className={fieldClass}>
                                    {availableImageModels.map(m => <option key={m.id} value={m.id}>{m.displayName}</option>)}
                                </select>
                                {imageModelIsPredict && (
                                    <p className="text-[10px] text-amber-300/90 mt-1 leading-relaxed">This model cannot take a reference image: portrait edits re-render from text, and his chat selfies are not pinned to his portrait. Pick a Gemini image model for a consistent face.</p>
                                )}
                            </div>
                        </div>
                    )}

                    {settingsTab === 'fantasy' && (
                        <div className="space-y-4">
                            <p className="text-[11px] text-slate-400 leading-relaxed">Age lock, opener, heat, and who he’s texting steer the <span className="text-slate-200 font-semibold">next Roll</span> (dossier age, portrait, psychology) as well as Chat.</p>
                            <button type="button" onClick={applyDaddyPreset} className="w-full bg-amber-600/20 border border-amber-500/40 hover:bg-amber-600/30 text-amber-200 font-bold py-2 rounded-lg text-xs">Daddy preset (36–59, dad’s friend, filthy)</button>
                            <div>
                                <label className={labelClass}>Type</label>
                                <select value={seedChoice} onChange={(e) => setSeedChoice(e.target.value)} className={fieldClass}>
                                    <option value={SEED_ANY}>Any type (random archetype)</option>
                                    {SEEDS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                                    <option value={SEED_CHAOS}>Chaos (every trait fully random)</option>
                                </select>
                                <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">A type biases the dice so his body, job, voice and kinks fit together. Locked dossier rows still win.</p>
                            </div>
                            <div>
                                <label className={labelClass}>Age lock</label>
                                <select value={ageFilter} onChange={(e) => setAgeFilter(e.target.value)} className={fieldClass}>
                                    {AGE_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className={labelClass}>Heat</label>
                                <select value={heat} onChange={(e) => setHeat(e.target.value)} className={fieldClass}>
                                    {HEAT_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className={labelClass}>Opener</label>
                                <select value={opener} onChange={(e) => setOpener(e.target.value)} className={fieldClass}>
                                    {OPENER_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                                </select>
                            </div>
                            <hr className="border-slate-700" />
                            <p className="text-[10px] font-bold text-slate-400 uppercase">You (who he’s texting)</p>
                            <div>
                                <label className={labelClass}>Your name</label>
                                <input type="text" value={userPersona.name} onChange={(e) => setUserPersona(p => ({ ...p, name: e.target.value }))} className={fieldClass} placeholder="Optional" />
                            </div>
                            <div>
                                <label className={labelClass}>Your age</label>
                                <input type="text" value={userPersona.age} onChange={(e) => setUserPersona(p => ({ ...p, age: e.target.value }))} className={fieldClass} placeholder="Optional" />
                            </div>
                            <div>
                                <label className={labelClass}>Call you</label>
                                <input type="text" value={userPersona.addressAs} onChange={(e) => setUserPersona(p => ({ ...p, addressAs: e.target.value }))} className={fieldClass} placeholder="e.g. kid, sweetheart" />
                            </div>
                            <div>
                                <label className={labelClass}>Notes / what you want</label>
                                <textarea value={userPersona.notes} onChange={(e) => setUserPersona(p => ({ ...p, notes: e.target.value }))} className={`${fieldClass} min-h-[72px]`} placeholder="Optional canon for him" />
                            </div>
                        </div>
                    )}

                    {settingsTab === 'export' && (
                        <div className="space-y-3">
                            <p className="text-[10px] font-bold text-slate-400 uppercase">Take him elsewhere</p>
                            <div className="flex gap-2">
                                <button type="button" onClick={handleExportCardPng} disabled={!personaProfile || !generatedImage} className="flex-1 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-bold py-2 rounded-lg text-xs flex items-center justify-center gap-1" title="Portrait with the character card embedded (SillyTavern and similar)"><ImageIcon className="w-3.5 h-3.5" /> Card PNG</button>
                                <button type="button" onClick={handleExportCardJson} disabled={!personaProfile} className="flex-1 bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-white font-bold py-2 rounded-lg text-xs flex items-center justify-center gap-1" title="Character Card V2 JSON"><FileDown className="w-3.5 h-3.5" /> Card JSON</button>
                                <button type="button" onClick={handleExportPersona} disabled={!personaProfile} className="flex-1 bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-white font-bold py-2 rounded-lg text-xs flex items-center justify-center gap-1" title="Llama-3 chat template text"><FileDown className="w-3.5 h-3.5" /> .txt</button>
                            </div>
                            <p className="text-[10px] text-slate-500 leading-relaxed">Cards carry his sheet, voice, example texts and opening line. The chat itself stays here.</p>
                            <hr className="border-slate-700" />
                            <p className="text-[10px] font-bold text-slate-400 uppercase">Conversation</p>
                            <button type="button" onClick={handleExportChatPdf} disabled={!chatHasMessages} className="w-full bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-white font-bold py-2 rounded-lg text-xs flex items-center justify-center gap-1"><Printer className="w-3.5 h-3.5" /> Chat as PDF</button>
                            <p className="text-[10px] text-slate-500 leading-relaxed">Opens the print dialog with the whole chat and every photo. Choose "Save as PDF" as the printer.</p>
                            <hr className="border-slate-700" />
                            <p className="text-[10px] font-bold text-slate-400 uppercase">Backup</p>
                            <div className="flex gap-2">
                                <button type="button" onClick={handleExportJson} disabled={!personaProfile} className="flex-1 bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-white font-bold py-2 rounded-lg text-xs flex items-center justify-center gap-1"><FileDown className="w-3.5 h-3.5" /> Export backup</button>
                                <button type="button" onClick={() => jsonImportRef.current?.click()} className="flex-1 bg-slate-700 hover:bg-slate-600 text-white font-bold py-2 rounded-lg text-xs flex items-center justify-center gap-1"><Upload className="w-3.5 h-3.5" /> Import backup</button>
                                <input type="file" accept="application/json,.json" className="hidden" ref={jsonImportRef} onChange={handleImportJson} />
                            </div>
                            <p className="text-[10px] text-slate-500 leading-relaxed">Every contact autosaves in this browser, with his chat, memory and last {HISTORY_CAP} portraits. A backup holds the open contact; importing one adds it as a new contact.</p>
                        </div>
                    )}
                </div>
            )}

            {showDossier && personaProfile && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
                    <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
                        <div className="p-4 border-b border-slate-800 flex justify-between items-center bg-slate-800/50">
                            <h2 className="text-sm font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                                <Fingerprint className="w-5 h-5 text-indigo-400" /> Target Dossier: {personaProfile.core_identity.first_name}
                            </h2>
                            <div className="flex gap-2">
                                <button onClick={() => { if (window.confirm(`Re-roll ${personaProfile.core_identity.first_name} in place? His sheet, portrait and chat are replaced; locked rows are kept.`)) generateNewBase({ inPlace: true }); }} disabled={isBusy} className="bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-2" title="Replace this contact instead of adding a new one"><Dices className="w-4 h-4" /> Re-roll him</button>
                                <button onClick={handleExportCardPng} disabled={!generatedImage} className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-2" title={generatedImage ? 'Download his portrait with the character card embedded' : 'Needs a portrait: the card is embedded in his picture'}><FileDown className="w-4 h-4" /> Card</button>
                                <button onClick={() => setShowDossier(false)} className="bg-slate-700 hover:bg-red-500 text-white p-1.5 rounded-full transition-colors"><X className="w-4 h-4" /></button>
                            </div>
                        </div>
                        <div className="flex-1 overflow-y-auto p-6 scrollbar-thin scrollbar-thumb-slate-700 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-900 via-slate-900 to-slate-950">
                            {portraitStale && (
                                <p className="text-[11px] text-amber-200 bg-amber-900/30 border border-amber-600/40 rounded-lg px-3 py-2 mb-4">Portrait may be stale after a visual trait reroll. Switch to the Visualizer and describe the change, or Roll again.</p>
                            )}
                            <div className="space-y-6">
                                <div className="bg-gradient-to-br from-indigo-900/40 to-slate-800/40 p-6 rounded-xl border border-indigo-500/20 text-center shadow-inner">
                                    <div className="w-20 h-20 bg-slate-800 rounded-full mx-auto mb-4 flex items-center justify-center border-2 border-indigo-500/50 shadow-lg overflow-hidden">
                                        {generatedImage ? <img src={generatedImage} className="w-full h-full object-cover rounded-full" /> : <User className="w-10 h-10 text-slate-400" />}
                                    </div>
                                    <h3 className="text-2xl font-bold text-white mb-2">{personaProfile.core_identity.first_name}</h3>
                                    <p className="text-sm font-medium text-indigo-300 mb-3">{[personaProfile.mbti, personaProfile.enneagram].filter(Boolean).join(' · ') || '—'}</p>
                                    <p className="text-xs text-slate-400 bg-black/40 inline-block px-3 py-1.5 rounded-full border border-white/5">{personaProfile.core_identity.age_bracket} &bull; {firstBit(personaProfile.background_and_lifestyle?.current_profession)}{personaProfile.seed_label ? <> &bull; {personaProfile.seed_label}</> : null}</p>
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-slate-700/50">
                                        <h4 className="text-[11px] font-bold text-slate-400 uppercase mb-3 flex items-center gap-1.5 border-b border-slate-700/50 pb-2"><Heart className="w-3.5 h-3.5 text-pink-400" /> Identity & Romance</h4>
                                        <ul className="text-xs text-slate-300 space-y-2">
                                            <TraitRow label="Name" path="core_identity.first_name" value={personaProfile.core_identity.first_name} />
                                            <TraitRow label="Age" path="core_identity.age_bracket" value={personaProfile.core_identity.age_bracket} />
                                            <TraitRow label="Sexual" path="core_identity.sexual_orientation" value={personaProfile.core_identity.sexual_orientation} />
                                            <TraitRow label="Romantic" path="core_identity.romantic_orientation" value={personaProfile.core_identity.romantic_orientation} />
                                            <TraitRow label="Status" path="core_identity.relationship_structure" value={personaProfile.core_identity.relationship_structure} />
                                            <TraitRow label="Expression" path="core_identity.masculine_expression" value={personaProfile.core_identity.masculine_expression} />
                                        </ul>
                                    </div>
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-slate-700/50">
                                        <h4 className="text-[11px] font-bold text-slate-400 uppercase mb-3 flex items-center gap-1.5 border-b border-slate-700/50 pb-2"><User className="w-3.5 h-3.5 text-emerald-400" /> Physicality</h4>
                                        <ul className="text-xs text-slate-300 space-y-2">
                                            <TraitRow label="Height" path="physique_macro.height" value={personaProfile.physique_macro.height} />
                                            <TraitRow label="Composition" path="physique_macro.body_composition" value={personaProfile.physique_macro.body_composition} />
                                            <TraitRow label="Muscle" path="physique_macro.muscle_definition" value={personaProfile.physique_macro.muscle_definition} />
                                            <TraitRow label="Style" path="physical_and_aesthetic.style_vibe" value={personaProfile.physical_and_aesthetic.style_vibe} />
                                            <TraitRow label="Grooming" path="physical_and_aesthetic.grooming_habit" value={personaProfile.physical_and_aesthetic.grooming_habit} />
                                        </ul>
                                    </div>
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-slate-700/50">
                                        <h4 className="text-[11px] font-bold text-slate-400 uppercase mb-3 flex items-center gap-1.5 border-b border-slate-700/50 pb-2"><MessageSquare className="w-3.5 h-3.5 text-blue-400" /> Chat Style</h4>
                                        <ul className="text-xs text-slate-300 space-y-2">
                                            <TraitRow label="Habit" path="communication_style.texting_habit" value={personaProfile.communication_style.texting_habit} />
                                            <TraitRow label="Tone" path="communication_style.vocabulary_and_tone" value={personaProfile.communication_style.vocabulary_and_tone} />
                                            <TraitRow label="Emojis" path="communication_style.emoji_frequency" value={`${personaProfile.communication_style.emoji_frequency} - ${personaProfile.communication_style.emoji_usage}`} />
                                            <TraitRow label="Humor" path="communication_style.humor_style" value={personaProfile.communication_style.humor_style} />
                                        </ul>
                                    </div>
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-slate-700/50">
                                        <h4 className="text-[11px] font-bold text-slate-400 uppercase mb-3 flex items-center gap-1.5 border-b border-slate-700/50 pb-2"><Layers className="w-3.5 h-3.5 text-indigo-400" /> Background</h4>
                                        <ul className="text-xs text-slate-300 space-y-2">
                                            <TraitRow label="Job" path="background_and_lifestyle.current_profession" value={personaProfile.background_and_lifestyle.current_profession} />
                                            <TraitRow label="Class" path="background_and_lifestyle.socioeconomic_background" value={personaProfile.background_and_lifestyle.socioeconomic_background} />
                                            <TraitRow label="Hobbies" path="background_and_lifestyle.passions_hobbies" value={personaProfile.background_and_lifestyle.passions_hobbies} />
                                            <TraitRow label="Social Battery" path="background_and_lifestyle.social_battery" value={personaProfile.background_and_lifestyle.social_battery} />
                                        </ul>
                                    </div>
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-slate-700/50">
                                        <h4 className="text-[11px] font-bold text-slate-400 uppercase mb-3 flex items-center gap-1.5 border-b border-slate-700/50 pb-2"><BookOpen className="w-3.5 h-3.5 text-amber-400" /> Lore</h4>
                                        <ul className="text-xs text-slate-300 space-y-2">
                                            <TraitRow label="Origin" path="lore_origins.geographic_origin" value={personaProfile.lore_origins?.geographic_origin} />
                                            <TraitRow label="Family" path="family_architecture.structure" value={personaProfile.family_architecture?.structure} />
                                        </ul>
                                    </div>
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-rose-500/20">
                                        <h4 className="text-[11px] font-bold text-rose-300 uppercase mb-3 flex items-center gap-1.5 border-b border-rose-500/20 pb-2"><Heart className="w-3.5 h-3.5 text-rose-400" /> Wounds</h4>
                                        <ul className="text-xs text-slate-300 space-y-2">
                                            <TraitRow label="Attachment" path="psychological_profile.attachment_style" value={personaProfile.psychological_profile?.attachment_style} />
                                            <TraitRow label="Vibe" path="psychological_profile.dominant_vibe" value={personaProfile.psychological_profile?.dominant_vibe} />
                                            <TraitRow label="Flaw" path="psychological_profile.fatal_flaw" value={personaProfile.psychological_profile?.fatal_flaw} />
                                            <TraitRow label="Daddy vector" path="psychological_profile.daddy_issues_vector" value={personaProfile.psychological_profile?.daddy_issues_vector} />
                                            <TraitRow label="Secret" path="hidden_vulnerabilities.deepest_secret" value={personaProfile.hidden_vulnerabilities?.deepest_secret} />
                                            <TraitRow label="Soft spot" path="hidden_vulnerabilities.soft_spot" value={personaProfile.hidden_vulnerabilities?.soft_spot} />
                                        </ul>
                                    </div>
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-violet-500/30 md:col-span-2">
                                        <div className="flex justify-between items-center border-b border-violet-500/20 pb-2 mb-3">
                                            <h4 className="text-[11px] font-bold text-violet-300 uppercase flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5 text-violet-400" /> Deep psychology (LLM)</h4>
                                            <button type="button" onClick={handleRerollPsychology} disabled={isRerollingPsych || !apiKey} className="text-[10px] font-bold text-violet-200 bg-violet-600/30 hover:bg-violet-600/50 disabled:opacity-40 px-2 py-1 rounded flex items-center gap-1">
                                                {isRerollingPsych ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />} Reroll psychology
                                            </button>
                                        </div>
                                        <ul className="text-xs text-slate-300 space-y-2 grid grid-cols-1 md:grid-cols-2 gap-x-4">
                                            <li><span className="text-slate-500">MBTI:</span> {personaProfile.mbti ?? '—'}</li>
                                            <li><span className="text-slate-500">Enneagram:</span> {personaProfile.enneagram ?? '—'}</li>
                                            <li className="md:col-span-2"><span className="text-slate-500">Alignment:</span> {personaProfile.moral_alignment ?? '—'}</li>
                                            <li className="md:col-span-2"><span className="text-slate-500">Unconscious fear:</span> {personaProfile.unconscious_fear ?? '—'}</li>
                                            <li className="md:col-span-2"><span className="text-slate-500">The lie they believe:</span> {personaProfile.the_lie_they_believe ?? '—'}</li>
                                            <li><span className="text-slate-500">Primary vice:</span> {personaProfile.primary_vice ?? '—'}</li>
                                            <li><span className="text-slate-500">Primary virtue:</span> {personaProfile.primary_virtue ?? '—'}</li>
                                            <li className="md:col-span-2 pt-1"><span className="text-slate-500 block mb-1">Short backstory</span> <span className="text-slate-200 leading-relaxed">{personaProfile.short_backstory || '—'}</span></li>
                                            <li className="md:col-span-2"><span className="text-slate-500">Wants from you:</span> {personaProfile.wants_from_user || '—'}</li>
                                            <li className="md:col-span-2"><span className="text-slate-500">Hides:</span> {personaProfile.what_he_hides || '—'}</li>
                                        </ul>
                                        {personaProfile.voice_sheet?.length > 0 && (
                                            <div className="mt-3 pt-3 border-t border-slate-700/50">
                                                <p className="text-[10px] font-bold text-violet-400/90 uppercase mb-2">How he types</p>
                                                <ul className="text-[11px] text-slate-300 space-y-1.5 list-disc list-inside">
                                                    {personaProfile.voice_sheet.map((r, i) => <li key={i} className="leading-snug">{r}</li>)}
                                                </ul>
                                            </div>
                                        )}
                                        {personaProfile.example_texts?.length > 0 && (
                                            <div className="mt-3 pt-3 border-t border-slate-700/50">
                                                <p className="text-[10px] font-bold text-violet-400/90 uppercase mb-2">Sounds like</p>
                                                <div className="flex flex-wrap gap-1.5">
                                                    {personaProfile.example_texts.map((t, i) => <span key={i} className="text-[11px] text-slate-200 bg-slate-900/70 border border-slate-700 rounded-2xl rounded-bl-sm px-2.5 py-1">{t}</span>)}
                                                </div>
                                            </div>
                                        )}
                                        <div className="mt-3 pt-3 border-t border-slate-700/50">
                                            <p className="text-[10px] font-bold text-violet-400/90 uppercase mb-2">Behavioral rules (roleplay)</p>
                                            <ol className="text-[11px] text-slate-300 space-y-1.5 list-decimal list-inside">
                                                {(personaProfile.behavioral_rules && personaProfile.behavioral_rules.length > 0)
                                                    ? personaProfile.behavioral_rules.map((r, i) => <li key={i} className="leading-snug">{r}</li>)
                                                    : <li className="text-slate-500">—</li>}
                                            </ol>
                                        </div>
                                    </div>
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-slate-700/50 md:col-span-2">
                                        <h4 className="text-[11px] font-bold text-slate-400 uppercase mb-2 flex items-center gap-1.5 border-b border-slate-700/50 pb-2"><Brain className="w-3.5 h-3.5 text-teal-400" /> What he remembers</h4>
                                        <p className="text-[10px] text-slate-500 mb-2 leading-relaxed">Older messages are folded into these notes as the thread grows, so he keeps the story without rereading everything. Edit freely: he treats whatever is here as his memory.</p>
                                        <textarea value={memory} onChange={(e) => setMemory(e.target.value)} placeholder="Nothing yet. Fills in by itself after about 40 messages, or write facts you want him to hold on to." className="w-full bg-slate-900 border border-slate-600 rounded px-3 py-2 text-xs text-slate-200 outline-none min-h-[96px] font-mono leading-relaxed" />
                                    </div>
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-slate-700/50">
                                        <h4 className="text-[11px] font-bold text-slate-400 uppercase mb-3 flex items-center gap-1.5 border-b border-slate-700/50 pb-2"><Mic className="w-3.5 h-3.5 text-cyan-400" /> Voice &amp; Habits</h4>
                                        <ul className="text-xs text-slate-300 space-y-2">
                                            <TraitRow label="Resonance" path="voice_and_speech.vocal_resonance" value={personaProfile.voice_and_speech?.vocal_resonance} />
                                            <TraitRow label="Pattern" path="voice_and_speech.speech_patterns" value={personaProfile.voice_and_speech?.speech_patterns} />
                                            <TraitRow label="Accent" path="voice_and_speech.accent_profile" value={personaProfile.voice_and_speech?.accent_profile} />
                                            <TraitRow label="Scent" path="micro_details.scent_profile" value={personaProfile.micro_details?.scent_profile} />
                                            <TraitRow label="Nervous tic" path="quirks_and_habits.nervous_tic" value={personaProfile.quirks_and_habits?.nervous_tic} />
                                        </ul>
                                    </div>
                                    <div className="bg-slate-800/40 rounded-xl p-4 border border-slate-700/50 md:col-span-2">
                                        <h4 className="text-[11px] font-bold text-slate-400 uppercase mb-3 flex items-center gap-1.5 border-b border-slate-700/50 pb-2"><Flame className="w-3.5 h-3.5 text-orange-400" /> Intimacy Dynamics</h4>
                                        <ul className="text-xs text-slate-300 space-y-2 grid grid-cols-1 md:grid-cols-2 gap-x-4">
                                            <TraitRow label="Dynamic" path="intimacy_dynamics.power_dynamic" value={personaProfile.intimacy_dynamics.power_dynamic} />
                                            <TraitRow label="Pacing" path="intimacy_dynamics.pacing" value={personaProfile.intimacy_dynamics.pacing} />
                                            <TraitRow label="Flirting" path="intimacy_dynamics.flirting_approach" value={personaProfile.intimacy_dynamics.flirting_approach} />
                                            <TraitRow label="Role" path="intimacy_dynamics.role_preference" value={personaProfile.intimacy_dynamics.role_preference} />
                                            <TraitRow label="Kinks" path="intimacy_dynamics.kinks_interests" value={personaProfile.intimacy_dynamics.kinks_interests} span />
                                        </ul>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {showContacts && (
                <div className="absolute inset-y-0 left-0 w-full sm:w-80 bg-slate-900/95 backdrop-blur-xl border-r border-slate-700 z-40 flex flex-col shadow-2xl animate-in slide-in-from-left-4">
                    <div className="p-4 border-b border-slate-700 flex justify-between items-center">
                        <h2 className="font-bold text-slate-200">Contacts</h2>
                        <button onClick={() => setShowContacts(false)} className="p-1 hover:bg-slate-700 rounded-full"><X className="w-5 h-5 text-slate-400" /></button>
                    </div>
                    <div className="flex-1 overflow-y-auto p-3 space-y-2">
                        {contacts.length === 0 ? (
                            <p className="text-slate-500 text-sm text-center italic mt-10 px-4">No one yet. Roll Character adds a contact; each keeps his own thread.</p>
                        ) : contacts.map((c) => (
                            <div key={c.id} onClick={() => openCharacter(c.id)} className={`rounded-lg border cursor-pointer transition-all group flex items-center gap-3 p-2 ${c.id === activeCharacterId ? 'bg-indigo-600/20 border-indigo-500/60' : 'bg-slate-800 border-slate-700 hover:border-indigo-500'} ${isBusy ? 'opacity-50 cursor-not-allowed' : ''}`}>
                                <div className="w-12 h-12 rounded-full bg-slate-950 flex-shrink-0 overflow-hidden border border-slate-700 flex items-center justify-center">
                                    {c.thumb ? <img src={c.thumb} alt="" className="w-full h-full object-cover" /> : <User className="w-5 h-5 text-slate-600" />}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <p className="font-bold text-sm text-slate-200 truncate">{c.label || c.name}{c.tag ? <span className="font-normal text-[10px] text-indigo-300 ml-1.5">{c.tag}</span> : null}</p>
                                    <p className="text-[11px] text-slate-400 truncate">{c.lastMessage || 'No messages yet'}</p>
                                </div>
                                <button type="button" onClick={(e) => { e.stopPropagation(); handleDeleteCharacter(c); }} disabled={isBusy} className="p-1.5 text-slate-600 hover:text-red-400 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity" title="Delete contact"><Trash2 className="w-4 h-4" /></button>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {showHistory && (
                <div className="absolute inset-y-0 left-0 w-full sm:w-80 bg-slate-900/95 backdrop-blur-xl border-r border-slate-700 z-40 flex flex-col shadow-2xl animate-in slide-in-from-left-4">
                    <div className="p-4 border-b border-slate-700 flex justify-between items-center">
                        <h2 className="font-bold text-slate-200">Portraits{personaProfile ? ` of ${personaProfile.core_identity.first_name}` : ''}</h2>
                        <button onClick={() => setShowHistory(false)} className="p-1 hover:bg-slate-700 rounded-full"><X className="w-5 h-5 text-slate-400" /></button>
                    </div>
                    <div className="flex-1 overflow-y-auto p-4 space-y-3">
                        {generationHistory.length === 0 ? (
                            <p className="text-slate-500 text-sm text-center italic mt-10">No earlier portraits yet.</p>
                        ) : (
                            generationHistory.map((item) => (
                                <div key={item.id} onClick={() => restoreHistoryItem(item)} className="bg-slate-800 rounded-lg overflow-hidden border border-slate-700 hover:border-indigo-500 cursor-pointer transition-all group flex h-24 shadow-sm">
                                    <div className="w-24 bg-slate-950 flex-shrink-0 relative">
                                        {item.image ? <img src={(visualStyle === 'photo' && item.imagePhoto) || (visualStyle === '3d' && item.image3d) || item.image} alt="Thumbnail" className="w-full h-full object-cover opacity-80 group-hover:opacity-100 transition-opacity" /> : <User className="w-8 h-8 text-slate-600 m-auto mt-8" />}
                                    </div>
                                    <div className="p-3 flex-1 min-w-0 flex flex-col justify-center">
                                        <p className="font-bold text-sm text-slate-200 truncate">{item.profile?.core_identity?.first_name || 'Unknown'}</p>
                                        <p className="text-[11px] text-indigo-400 truncate mb-1">{(() => {
                                            const tag = [item.profile?.mbti, item.profile?.enneagram].filter(Boolean).join(' · ');
                                            if (tag) return tag;
                                            const s = item.profile?.short_backstory;
                                            if (!s) return '';
                                            return s.length > 52 ? `${s.slice(0, 52)}…` : s;
                                        })()}</p>
                                        <p className="text-[10px] text-slate-500 mt-auto">{item.timestamp}</p>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}

            <div className={`flex flex-1 min-h-0 ${layout === 'chat-bottom' ? 'flex-col' : 'flex-row'}`}>

                <div className={`flex-1 min-h-0 min-w-0 flex flex-col bg-slate-950 relative overflow-hidden ${layout === 'chat-left' ? 'order-2' : 'order-1'}`}>
                    <div className="flex-1 flex items-center justify-center p-4 overflow-hidden relative">
                        {generatedImage ? (
                            <div className="relative group h-full w-full flex items-center justify-center">
                                <div className="relative max-h-full max-w-full cursor-zoom-in shadow-2xl rounded-xl overflow-hidden border border-slate-800 bg-slate-900 transition-transform active:scale-[0.99]" onClick={() => setFullScreenImageUrl(generatedImage)}>
                                    <img src={generatedImage} alt="Generated" className="max-h-full max-w-full object-contain" />
                                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all pointer-events-none">
                                        <div className="bg-black/60 backdrop-blur px-3 py-1 rounded-full text-xs font-medium text-white flex items-center gap-1"><Maximize2 className="w-3 h-3" /> Full Screen</div>
                                    </div>
                                </div>
                                <div className="absolute top-4 left-4 z-10 flex gap-2">
                                    <button onClick={downloadImage} className="bg-black/50 hover:bg-black/70 backdrop-blur text-white p-2 rounded-lg border border-white/10 shadow-lg" title="Download"><Download className="w-4 h-4" /></button>
                                    <button onClick={() => setGeneratedImage(null)} className="bg-black/50 hover:bg-red-500/70 backdrop-blur text-white p-2 rounded-lg border border-white/10 shadow-lg" title="Clear Image"><Eraser className="w-4 h-4" /></button>
                                </div>
                                <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-2">
                                    {portraitStale && (
                                        <span className="bg-amber-900/80 backdrop-blur text-amber-100 text-[10px] px-2 py-1 rounded-full border border-amber-500/40">Portrait may be stale — edit in Visualizer</span>
                                    )}
                                    <span className="bg-black/50 backdrop-blur text-slate-300 text-[10px] px-2 py-1 rounded-full border border-white/10">Editing Enabled</span>
                                </div>
                            </div>
                        ) : (
                            <div className="text-center p-8 border-2 border-dashed border-slate-800 rounded-3xl opacity-50 select-none">
                                <User className="w-16 h-16 mx-auto mb-4 text-slate-700" />
                                <p className="text-slate-500 font-medium">{isGlobalRolling ? 'Synthesizing character...' : 'Visualization Workspace'}</p>
                            </div>
                        )}
                        {error && activeMainTab === 'visualizer' && (
                            <div className="absolute top-4 left-4 right-4 mx-auto max-w-md bg-red-900/90 text-red-100 px-4 py-3 rounded-lg flex items-start gap-3 backdrop-blur shadow-xl text-sm z-20 border border-red-700 animate-in slide-in-from-top-4">
                                <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                                <span>{error}</span>
                                <button onClick={() => setError(null)} className="ml-auto hover:bg-red-800 rounded p-1"><X className="w-4 h-4" /></button>
                            </div>
                        )}
                    </div>
                </div>

                <div className={`flex flex-col bg-slate-900 z-20 ${layout === 'chat-left' ? 'order-1' : 'order-2'} ${layout === 'chat-bottom' ? 'flex-none h-[40vh] min-h-[200px] border-t border-slate-700 shadow-[0_-4px_20px_rgba(0,0,0,0.5)]' : `flex-none w-[40%] min-w-[280px] max-w-[500px] h-full ${layout === 'chat-left' ? 'border-r border-slate-700' : 'border-l border-slate-700'}`}`}>

                    <div className={`flex-none bg-slate-900 border-b border-slate-800 px-3 py-2.5 flex flex-col gap-2 z-20 shadow-sm ${layout === 'chat-bottom' ? 'border-t' : ''}`}>
                        <div className="flex justify-between items-center gap-2">
                            <div className="flex bg-slate-800/80 rounded-lg p-1 border border-slate-700/50 shrink-0 min-w-0">
                                <button onClick={() => setActiveMainTab('visualizer')} className={`px-3 py-2 text-[12px] font-bold rounded-md flex items-center gap-1.5 transition-all ${activeMainTab === 'visualizer' ? 'bg-indigo-600 text-white shadow-md' : 'text-slate-400 hover:text-white hover:bg-slate-700/50'}`}>
                                    <Palette className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Visualizer</span>
                                </button>
                                <button onClick={() => setActiveMainTab('chat')} disabled={!personaProfile} className={`px-3 py-2 text-[12px] font-bold rounded-md flex items-center gap-1.5 transition-all disabled:opacity-40 disabled:cursor-not-allowed ${activeMainTab === 'chat' ? 'bg-purple-600 text-white shadow-md' : 'text-slate-400 hover:text-white hover:bg-slate-700/50'}`}>
                                    <MessageCircle className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Chat with {personaProfile?.core_identity?.first_name || 'Target'}</span>
                                </button>
                            </div>
                            <button type="button" onClick={() => generateNewBase()} disabled={isBusy} title="Adds a new contact" className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white px-3 sm:px-4 py-2 rounded-full font-bold text-sm shadow-lg shadow-emerald-900/30 transition-all transform hover:scale-105 active:scale-95 shrink-0">
                                {isGlobalRolling ? <Loader2 className="w-4 h-4 animate-spin" /> : <Dices className="w-4 h-4 animate-bounce" />}
                                <span className="hidden sm:inline">Roll Character</span>
                                <span className="sm:hidden">Roll</span>
                            </button>
                        </div>
                        <input
                            type="text"
                            value={characterConcept}
                            onChange={(e) => setCharacterConcept(e.target.value)}
                            placeholder="Optional character concept (e.g., 'grumpy goth librarian')..."
                            disabled={isBusy}
                            className="w-full bg-slate-800/90 text-white border border-slate-600 rounded-lg px-3 py-2 text-[11px] focus:outline-none focus:border-emerald-500/60 disabled:opacity-50"
                        />
                    </div>

                    <div className="flex-1 flex flex-col relative min-h-0">

                        {activeMainTab === 'visualizer' && (
                            <div className="absolute inset-0 flex flex-col bg-slate-900 animate-in fade-in duration-200">
                                <div className="px-4 py-2 bg-slate-800/80 border-b border-slate-700 flex items-center gap-2 backdrop-blur-sm flex-none">
                                    <MessageSquare className="w-4 h-4 text-slate-400" />
                                    <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Detail Editor</span>
                                </div>
                                <div className="flex-1 overflow-y-auto p-4 scrollbar-thin scrollbar-thumb-slate-700 space-y-3">
                                    {visChatHistory.map((msg, idx) => (
                                        <div key={idx} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                                            {msg.type === 'prompt' ? (
                                                <div className="bg-slate-800/80 border border-indigo-500/30 rounded-lg p-3 shadow-sm w-full max-w-[90%]">
                                                    <div className="flex justify-between items-center mb-2 border-b border-slate-700/50 pb-2">
                                                        <span className="text-[10px] font-bold text-indigo-400 uppercase tracking-wider flex items-center gap-1"><Sparkles className="w-3 h-3" /> Generated Prompt</span>
                                                        <button onClick={() => copyText(msg.text, idx)} className="text-slate-400 hover:text-white flex items-center gap-1 text-[10px] bg-slate-700/50 px-2 py-1 rounded">
                                                            {copyFeedback[idx] ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} {copyFeedback[idx] ? 'Copied' : 'Copy'}
                                                        </button>
                                                    </div>
                                                    <p className="text-xs font-mono text-slate-300 whitespace-pre-wrap leading-relaxed opacity-90">{msg.text}</p>
                                                </div>
                                            ) : msg.type === 'safety-recovery' ? (
                                                <div className="bg-orange-900/20 border border-orange-500/40 rounded-lg p-3 w-full max-w-[90%]">
                                                    <div className="flex items-start gap-2 mb-2">
                                                        <ShieldAlert className="w-4 h-4 text-orange-400 mt-0.5" />
                                                        <div>
                                                            <h4 className="text-xs font-bold text-orange-200">Safety Filter Triggered</h4>
                                                            <p className="text-[10px] text-orange-200/80">Proposed safe version:</p>
                                                        </div>
                                                    </div>
                                                    <p className="text-[10px] font-mono text-slate-300 italic line-clamp-3 mb-2 bg-black/30 p-2 rounded">{msg.proposedPrompt}</p>
                                                    <button onClick={() => handleRetrySafeVis(msg.proposedPrompt)} className="bg-orange-600 hover:bg-orange-500 text-white text-[10px] font-bold py-1.5 px-3 rounded flex items-center gap-1 w-fit">Retry Safe <ArrowRight className="w-3 h-3" /></button>
                                                </div>
                                            ) : (
                                                <div className={`max-w-[85%] px-4 py-2.5 rounded-2xl text-sm leading-relaxed shadow-sm ${msg.role === 'user' ? 'bg-indigo-600 text-white rounded-br-sm' : 'bg-slate-800 text-slate-200 border border-slate-700 rounded-bl-sm'}`}>
                                                    {msg.text}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                    {(isVisTextLoading || isVisImageLoading || isVisSanitizing) && (
                                        <div className="flex justify-start">
                                            <div className="bg-slate-800 border border-slate-700 text-slate-400 px-4 py-3 rounded-2xl rounded-bl-sm flex items-center gap-2">
                                                {isVisSanitizing ? <ShieldAlert className="w-4 h-4 animate-pulse text-orange-500" /> : isVisTextLoading ? <RefreshCw className="w-4 h-4 animate-spin text-indigo-500" /> : <ImageIcon className="w-4 h-4 animate-pulse text-purple-500" />}
                                                <span className="text-xs font-medium">{isVisSanitizing ? 'Rewriting prompt...' : isVisTextLoading ? 'Refining prompt...' : `Rendering with ${selectedImageModel}...`}</span>
                                            </div>
                                        </div>
                                    )}
                                    <div ref={visChatEndRef} />
                                </div>
                                <div className="p-3.5 bg-slate-800 border-t border-slate-700 flex-none">
                                    <form onSubmit={handleVisChatSubmit} className="flex gap-2">
                                        <input type="text" value={visUserInput} onChange={(e) => setVisUserInput(e.target.value)} placeholder={generatedImage ? "Describe modification (e.g., 'Make his hair silver')" : 'Type a visual edit after rolling, or use Roll Character'} className="flex-1 bg-slate-900 text-white border border-slate-600 rounded-lg px-4 py-3 focus:outline-none focus:border-indigo-500 transition-all text-sm disabled:opacity-50 shadow-inner" disabled={isVisTextLoading || isVisImageLoading || isVisSanitizing} />
                                        <button type="submit" disabled={isVisTextLoading || isVisImageLoading || isVisSanitizing || !visUserInput.trim()} className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white px-4 rounded-lg flex items-center justify-center shadow-md"><Send className="w-5 h-5" /></button>
                                    </form>
                                </div>
                            </div>
                        )}

                        {activeMainTab === 'chat' && (
                            <div className="absolute inset-0 flex flex-col bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-900 via-[#0b101a] to-[#0b101a] animate-in fade-in duration-200">
                                <div className="px-5 py-2.5 bg-slate-800/60 border-b border-slate-700/50 backdrop-blur-md flex items-center justify-between shadow-sm flex-none">
                                    <div className="flex items-center gap-3">
                                        <div className="relative">
                                            <div className="w-8 h-8 bg-slate-700 rounded-full flex items-center justify-center border border-slate-600 overflow-hidden shadow-sm">
                                                {generatedImage ? <img src={generatedImage} className="w-full h-full object-cover" /> : <User className="w-4 h-4 text-slate-400" />}
                                            </div>
                                            {personaProfile && <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 border-2 border-slate-800 rounded-full"></div>}
                                        </div>
                                        <div>
                                            <h3 className="text-sm font-bold text-white leading-none">{personaProfile?.core_identity?.first_name || 'Target'}</h3>
                                            <p className="text-[10px] text-purple-300 font-medium">{isChatTyping ? 'Typing...' : 'Active now'}</p>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-1">
                                        <button type="button" onClick={handleExportChatPdf} disabled={!chatHasMessages} className="p-2 rounded-md text-slate-400 hover:text-white hover:bg-slate-700/60 disabled:opacity-30 disabled:hover:bg-transparent transition-colors" title="Print this chat or save it as a PDF, photos included"><Printer className="w-4 h-4" /></button>
                                        <button type="button" onClick={editLastMessage} disabled={!canRewind} className="p-2 rounded-md text-slate-400 hover:text-white hover:bg-slate-700/60 disabled:opacity-30 disabled:hover:bg-transparent transition-colors" title="Edit your last message"><Pencil className="w-4 h-4" /></button>
                                        <button type="button" onClick={regenerateReply} disabled={!canRewind} className="p-2 rounded-md text-slate-400 hover:text-white hover:bg-slate-700/60 disabled:opacity-30 disabled:hover:bg-transparent transition-colors" title="Regenerate his reply"><RotateCcw className="w-4 h-4" /></button>
                                    </div>
                                </div>

                                <div className="flex-1 min-h-0 relative">
                                <div ref={rpScrollRef} onScroll={handleChatScroll} onWheel={handleChatUserScrollIntent} onTouchStart={handleChatUserScrollIntent} onPointerDown={handleChatUserScrollIntent} className="absolute inset-0 overflow-y-auto p-4 md:p-6 scrollbar-thin scrollbar-thumb-slate-700">
                                    <div className="space-y-4">
                                        {error && activeMainTab === 'chat' && (
                                            <div className="flex justify-center mb-4">
                                                <span className="bg-red-900/80 text-red-200 text-xs px-3 py-1 rounded shadow-sm flex items-center gap-1"><AlertCircle className="w-3 h-3" /> {error}</span>
                                            </div>
                                        )}
                                        {roleplayUiChat.map((msg) => {
                                            if (msg.role === 'system') {
                                                return <div key={msg.id} className="flex justify-center my-4"><span className="bg-slate-800/60 border border-slate-700/50 backdrop-blur text-slate-400 text-[10px] uppercase tracking-wider px-4 py-1 rounded-full shadow-sm">{msg.text}</span></div>;
                                            }
                                            const isUser = msg.role === 'user';
                                            return (
                                                <div key={msg.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'} chat-bubble`}>
                                                    {!isUser && (
                                                        <div className="w-6 h-6 bg-slate-800 rounded-full flex-shrink-0 mr-2 mt-auto mb-1 border border-slate-700 flex items-center justify-center overflow-hidden">
                                                            {generatedImage ? <img src={generatedImage} className="w-full h-full object-cover" /> : <User className="w-3 h-3 text-slate-500" />}
                                                        </div>
                                                    )}
                                                    <div className={`max-w-[80%] md:max-w-[70%] text-[15px] leading-relaxed shadow-sm flex flex-col overflow-hidden ${isUser ? 'bg-purple-600 text-white rounded-2xl rounded-br-sm' : 'bg-slate-800 text-slate-200 rounded-2xl rounded-bl-sm border border-slate-700'}`}>
                                                        {msg.image && <img src={msg.image} alt="Attached" title={msg.imageInfo || undefined} onLoad={handleChatImageLoad} className={`w-full h-auto object-cover max-h-64 cursor-zoom-in hover:opacity-90 transition-opacity ${msg.text ? 'border-b border-black/20' : ''}`} onClick={() => setFullScreenImageUrl(msg.image)} />}
                                                        {msg.text && <div className="px-4 py-2.5 whitespace-pre-wrap">{msg.text}</div>}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                        {isChatTyping && (
                                            <div className="flex justify-start chat-bubble">
                                                <div className="w-6 h-6 bg-slate-800 rounded-full flex-shrink-0 mr-2 mt-auto mb-1 border border-slate-700 overflow-hidden">
                                                    {generatedImage ? <img src={generatedImage} className="w-full h-full object-cover" /> : <User className="w-3 h-3 text-slate-500 m-auto mt-1" />}
                                                </div>
                                                <div className="bg-slate-800 border border-slate-700 px-4 py-3 rounded-2xl rounded-bl-sm flex items-center gap-1 shadow-sm">
                                                    <div className="w-1.5 h-1.5 bg-slate-500 rounded-full animate-bounce" style={{ animationDelay: '0ms' }}></div>
                                                    <div className="w-1.5 h-1.5 bg-slate-500 rounded-full animate-bounce" style={{ animationDelay: '150ms' }}></div>
                                                    <div className="w-1.5 h-1.5 bg-slate-500 rounded-full animate-bounce" style={{ animationDelay: '300ms' }}></div>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                                {showJumpToLatest && (
                                    <button type="button" onClick={() => scrollChatToEnd(true)} className="absolute bottom-3 right-5 w-10 h-10 rounded-full bg-slate-800 border border-slate-600 text-slate-200 shadow-lg hover:bg-purple-600 hover:border-purple-500 hover:text-white transition-colors flex items-center justify-center" title="Jump to latest messages" aria-label="Jump to latest messages">
                                        <ArrowDown className="w-5 h-5" />
                                        {hasUnseenMessages && <span className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-purple-500 border-2 border-slate-900" />}
                                    </button>
                                )}
                                </div>

                                <div className="p-4 bg-slate-900 border-t border-slate-800 flex-none flex flex-col gap-2">
                                    {pendingImage && (
                                        <div className="flex items-center gap-2 bg-slate-800 w-fit p-2 rounded-lg border border-slate-700 animate-in slide-in-from-bottom-2">
                                            <div className="w-12 h-12 rounded overflow-hidden bg-black flex-shrink-0"><img src={pendingImage} className="w-full h-full object-cover" /></div>
                                            <button onClick={() => setPendingImage(null)} className="p-1 hover:bg-slate-700 rounded-full text-slate-400 hover:text-white transition-colors"><X className="w-4 h-4" /></button>
                                        </div>
                                    )}
                                    <form onSubmit={handleRpSubmit} className="flex gap-2 relative w-full">
                                        <div className="relative flex-1 flex items-center">
                                            <button type="button" onClick={() => fileInputRef.current?.click()} disabled={!personaProfile || isReplying} className="absolute left-2 p-2 text-slate-400 hover:text-purple-400 disabled:opacity-50 transition-colors z-10"><Paperclip className="w-5 h-5" /></button>
                                            <input type="file" accept="image/*" className="hidden" ref={fileInputRef} onChange={handleImageUpload} />
                                            <input type="text" ref={rpInputRef} value={roleplayUserInput} onChange={(e) => setRoleplayUserInput(e.target.value)} placeholder={personaProfile ? 'Type a message...' : 'Roll Character to chat'} disabled={!personaProfile || isReplying} className="w-full bg-slate-800 text-white border border-slate-700 rounded-full pl-12 pr-4 py-3 focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all text-[15px] disabled:opacity-50 shadow-inner" />
                                        </div>
                                        {isReplying ? (
                                            <button type="button" onClick={stopReply} className="bg-slate-700 hover:bg-red-500/80 text-white aspect-square rounded-full flex items-center justify-center px-4 shadow-md transition-colors" title="Stop"><Square className="w-4 h-4 fill-current" /></button>
                                        ) : (
                                            <button type="submit" disabled={!personaProfile || (!roleplayUserInput.trim() && !pendingImage)} className="bg-purple-600 hover:bg-purple-500 disabled:bg-slate-700 text-white aspect-square rounded-full flex items-center justify-center px-4 shadow-md transition-colors" title="Send"><Send className="w-5 h-5 ml-0.5" /></button>
                                        )}
                                    </form>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {fullScreenImageUrl && (
                <div className="fixed inset-0 z-[60] bg-black/95 flex flex-col animate-in fade-in duration-200">
                    <div className="absolute top-4 right-4 flex gap-4 z-50">
                        <button onClick={downloadImage} className="bg-white/10 hover:bg-white/20 text-white p-3 rounded-full backdrop-blur-md"><Download className="w-6 h-6" /></button>
                        <button onClick={() => setFullScreenImageUrl(null)} className="bg-white/10 hover:bg-red-500/80 text-white p-3 rounded-full backdrop-blur-md"><X className="w-6 h-6" /></button>
                    </div>
                    <div className="flex-1 p-4 flex items-center justify-center overflow-hidden" onClick={() => setFullScreenImageUrl(null)}>
                        <img src={fullScreenImageUrl} alt="Full Screen" className="max-w-full max-h-full object-contain shadow-2xl" onClick={(e) => e.stopPropagation()} />
                    </div>
                </div>
            )}
        </div>
    );
};

const LoadingScreen = () => (
    <div className="flex items-center justify-center h-screen bg-slate-900">
        <div className="text-center">
            <Loader2 className="w-8 h-8 text-indigo-400 animate-spin mx-auto mb-4" />
            <p className="text-slate-400 text-sm">Loading Adonis Engine...</p>
        </div>
    </div>
);

const AppBootstrap = () => {
    const [appData, setAppData] = useState(null);
    const [loadError, setLoadError] = useState(null);
    const [isDataLoading, setIsDataLoading] = useState(true);

    useEffect(() => {
        setIsDataLoading(true);
        loadAppData()
            .then(setAppData)
            .catch(err => setLoadError(err.message))
            .finally(() => setIsDataLoading(false));
    }, []);

    if (loadError) {
        return (
            <div className="flex items-center justify-center h-screen bg-slate-900">
                <div className="text-center text-red-400 p-8">
                    <AlertCircle className="w-10 h-10 mx-auto mb-4" />
                    <h2 className="text-lg font-bold mb-2">Failed to load app data</h2>
                    <p className="text-sm text-slate-500">{loadError}</p>
                </div>
            </div>
        );
    }

    if (isDataLoading || !appData) return <LoadingScreen />;

    return <AdonisEngineApp appData={appData} />;
};

const root = createRoot(document.getElementById('root'));
root.render(<AppBootstrap />);
