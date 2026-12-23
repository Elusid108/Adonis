/**
 * The concept box ("himbo frat bro, short dark hair, board shorts...").
 *
 * The dice are local and cannot read English, so before a roll one model call turns the concept
 * into a plan: which type to roll, which traits to pin, and a list of things the portrait must
 * show. The plan steers the dice, so the sheet, the dossier, the chat prompt and the portrait all
 * describe the man that was asked for.
 */

import { getByPath } from './roll.js';
import { ageBracketMatchesFilter } from './fantasy.js';

const AGE_PATH = 'core_identity.age_bracket';

/** Traits the rest of the app derives things from: the concept may only choose a listed option. */
const MENU_ONLY_PATHS = [
    AGE_PATH,
    'physique_macro.height',
    'physique_macro.body_composition',
    'physique_macro.muscle_definition'
];

/** Cosmetic traits: a listed option, or the concept's own short wording when no option fits. */
const FREE_TEXT_PATHS = [
    'micro_details.hair_style',
    'micro_details.hair_color',
    'micro_details.hair_texture',
    'micro_details.skin_complexion',
    'micro_details.skin_markings',
    'micro_details.eye_color',
    'physique_micro.facial_hair_style',
    'physique_micro.body_hair_density',
    'physical_and_aesthetic.style_vibe',
    'physical_and_aesthetic.grooming_habit',
    'core_identity.masculine_expression',
    'background_and_lifestyle.current_profession',
    'background_and_lifestyle.passions_hobbies'
];

export const CONCEPT_PATHS = [...MENU_ONLY_PATHS, ...FREE_TEXT_PATHS];

const MAX_MUST_SHOW = 10;
const MAX_ITEM_CHARS = 120;
const MAX_VALUE_CHARS = 80;

export const CONCEPT_PLAN_SCHEMA = {
    type: 'object',
    properties: {
        seed_id: { type: 'string' },
        picks: {
            type: 'array',
            items: {
                type: 'object',
                properties: { path: { type: 'string' }, value: { type: 'string' } },
                required: ['path', 'value']
            }
        },
        must_show: { type: 'array', items: { type: 'string' } }
    },
    required: ['seed_id', 'picks', 'must_show']
};

function optionsFor(archetypes, path, ageFilter) {
    const options = getByPath(archetypes, path);
    if (!Array.isArray(options)) return [];
    if (path === AGE_PATH && ageFilter && ageFilter !== 'any') {
        return options.filter(v => ageBracketMatchesFilter(v, ageFilter));
    }
    return options;
}

/** The request that turns the concept into a plan. */
export function buildConceptPayload({ concept, archetypes, seeds, ageFilter = 'any' }) {
    const ageLocked = ageFilter && ageFilter !== 'any';
    const menu = CONCEPT_PATHS
        .map(path => ({ path, options: optionsFor(archetypes, path, ageFilter) }))
        .filter(m => m.options.length)
        .map(m => `${m.path}${FREE_TEXT_PATHS.includes(m.path) ? ' (option or own wording)' : ' (option only)'}:\n${m.options.map(o => `  - ${o}`).join('\n')}`)
        .join('\n');
    const types = (seeds || []).map(s => `  - ${s.id}: ${s.label}`).join('\n');

    const text = [
        'A user is generating a male character for a texting roleplay app. They typed a short concept. A random trait sheet is about to be rolled; your job is to pin the traits their concept specifies so the roll cannot contradict it.',
        '',
        `CONCEPT: "${concept}"`,
        '',
        'Return JSON with three fields.',
        '',
        '1. seed_id: the one type below that best fits the concept, or "none" if nothing fits.',
        types || '  (no types available)',
        '',
        '2. picks: one entry for every trait below that the concept states or clearly implies. Leave out traits the concept says nothing about; they stay random.',
        '   - "path" is the trait path exactly as written.',
        '   - "value" is one of the listed options, copied exactly. For traits marked "option or own wording", if no option says what the user asked for, write their own wording instead, short and literal (for example "Short, dark, neatly cut").',
        '   - Read the concept generously: a "frat bro" is college-aged, a "himbo" is muscular, "hairy chest" is a body hair trait, "short dark hair" is both a hair style and a hair colour.',
        ageLocked
            ? '   - The age options are already restricted by the user\'s age lock. Choose only from the ages listed.'
            : '   - Set the age when the concept implies one.',
        menu,
        '',
        `3. must_show: up to ${MAX_MUST_SHOW} short phrases, each one concrete thing the concept asks to SEE in his portrait, in the user's own words: clothing, headwear, accessories, hair, body hair, props, setting. One item per phrase ("ball cap", "board shorts", "tank top", "hairy chest", "short dark hair"). Do not invent items the concept does not mention. Empty list if the concept names nothing visual.`
    ].join('\n');

    return {
        contents: [{ parts: [{ text }] }],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json', responseSchema: CONCEPT_PLAN_SCHEMA }
    };
}

function parseJson(text) {
    if (!text || typeof text !== 'string') return null;
    let t = text.trim();
    const fence = t.match(/^```(?:json)?\s*([\s\S]*?)```$/m);
    if (fence) t = fence[1].trim();
    try {
        const parsed = JSON.parse(t);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
        return null;
    }
}

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Validate the model's plan against what the app actually has.
 * @returns {{ seedId: string|null, fixed: Record<string,string>, mustShow: string[] } | null}
 */
export function parseConceptPlan(text, { archetypes, seeds, ageFilter = 'any' }) {
    const raw = parseJson(text);
    if (!raw) return null;

    const seedId = (seeds || []).some(s => s.id === raw.seed_id) ? raw.seed_id : null;

    const fixed = {};
    for (const pick of Array.isArray(raw.picks) ? raw.picks : []) {
        const path = clean(pick?.path, 80);
        const value = clean(pick?.value, MAX_VALUE_CHARS);
        if (!CONCEPT_PATHS.includes(path) || !value || fixed[path] !== undefined) continue;
        const options = optionsFor(archetypes, path, ageFilter);
        const lower = value.toLowerCase();
        const match = options.find(o => String(o).toLowerCase() === lower)
            || options.find(o => String(o).toLowerCase().startsWith(lower) || lower.startsWith(String(o).toLowerCase()));
        if (match) fixed[path] = match;
        else if (FREE_TEXT_PATHS.includes(path)) fixed[path] = value;
    }

    const seen = new Set();
    const mustShow = [];
    for (const item of Array.isArray(raw.must_show) ? raw.must_show : []) {
        const phrase = clean(item, MAX_ITEM_CHARS);
        const key = phrase.toLowerCase();
        if (!phrase || seen.has(key)) continue;
        seen.add(key);
        mustShow.push(phrase);
        if (mustShow.length >= MAX_MUST_SHOW) break;
    }

    return { seedId, fixed, mustShow };
}

/** What gets stored on the profile, so later prompts can repeat the request. */
export function conceptRecord(concept, plan) {
    const text = clean(concept, 500);
    if (!text) return null;
    return { text, must_show: plan?.mustShow || [] };
}

/**
 * The user's request as a prompt block. `forImage` is the terse form for the image model;
 * the long form tells the prompt writer what the request overrides.
 */
export function buildConceptBlock(concept, { forImage = false } = {}) {
    if (!concept?.text) return '';
    const items = (concept.must_show || []).map(m => `- ${m}`).join('\n');
    if (forImage) {
        return [
            '[THE USER ASKED FOR THIS — it must be visible, and it wins over any other line about his looks or clothes]',
            `"${concept.text}"`,
            items
        ].filter(Boolean).join('\n');
    }
    return [
        'USER REQUEST (HIGHEST PRIORITY after the age lock):',
        `"${concept.text}"`,
        items ? `Every item below must appear in your description, in the section where it belongs, in these words or plainer ones:\n${items}` : '',
        'This request beats the rolled sheet and the canonical physique block wherever they disagree: hair, facial hair, body hair, clothing, accessories, job, vibe and build. If a rolled trait contradicts it, drop the rolled trait. Requested clothing goes in [Attire & Pose] and replaces any clothing the sheet suggests. Do not add garments that cover something the user asked to see.'
    ].filter(Boolean).join('\n');
}
