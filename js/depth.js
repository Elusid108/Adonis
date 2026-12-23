/** The LLM "depth" pass: psychology, backstory, and how he sounds over text. */

import { buildPhysicalGroundTruthBlock } from './physique.js';

const s = { type: 'string' };

export const PERSONA_DEPTH_RESPONSE_SCHEMA = {
    type: 'object',
    properties: {
        mbti: s,
        enneagram: s,
        moral_alignment: s,
        unconscious_fear: s,
        the_lie_they_believe: s,
        primary_vice: s,
        primary_virtue: s,
        short_backstory: s,
        wants_from_user: s,
        what_he_hides: s,
        behavioral_rules: { type: 'array', items: s, minItems: 5, maxItems: 7 },
        voice_sheet: { type: 'array', items: s, minItems: 4, maxItems: 6 },
        example_texts: { type: 'array', items: s, minItems: 8, maxItems: 8 },
        first_message: s
    },
    required: [
        'mbti', 'enneagram', 'moral_alignment', 'unconscious_fear', 'the_lie_they_believe',
        'primary_vice', 'primary_virtue', 'short_backstory', 'wants_from_user', 'what_he_hides',
        'behavioral_rules', 'voice_sheet', 'example_texts', 'first_message'
    ]
};

export function parsePersonaDepthJson(text) {
    if (!text || typeof text !== 'string') return null;
    let body = text.trim();
    const fence = body.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
    if (fence) body = fence[1].trim();
    try {
        return JSON.parse(body);
    } catch {
        return null;
    }
}

const text = (v) => (typeof v === 'string' ? v.trim() : '');
const lines = (v, max) => (Array.isArray(v) ? v.filter(r => typeof r === 'string' && r.trim()).map(r => r.trim()).slice(0, max) : []);

/** Always returns a complete object, so a failed or partial pass still yields a usable man. */
export function normalizePersonaDepth(raw) {
    const d = raw && typeof raw === 'object' ? raw : {};
    const rules = lines(d.behavioral_rules, 7);
    while (rules.length < 5) {
        rules.push('Stay consistent with the established physical and social context.');
    }
    return {
        mbti: text(d.mbti),
        enneagram: text(d.enneagram),
        moral_alignment: text(d.moral_alignment),
        unconscious_fear: text(d.unconscious_fear),
        the_lie_they_believe: text(d.the_lie_they_believe),
        primary_vice: text(d.primary_vice),
        primary_virtue: text(d.primary_virtue),
        short_backstory: text(d.short_backstory),
        wants_from_user: text(d.wants_from_user),
        what_he_hides: text(d.what_he_hides),
        behavioral_rules: rules,
        voice_sheet: lines(d.voice_sheet, 6),
        example_texts: lines(d.example_texts, 8),
        first_message: text(d.first_message)
    };
}

export function buildDepthPayload(profile, conceptFilter, fantasyBlock) {
    const ci = profile.core_identity || {};
    const bl = profile.background_and_lifestyle || {};
    const psych = profile.psychological_profile || {};
    const wounds = profile.hidden_vulnerabilities || {};
    const cs = profile.communication_style || {};
    const intimacy = profile.intimacy_dynamics || {};
    const prompt = [
        'You are an expert character writer for immersive text-message roleplay.',
        'Infer deep psychology, backstory beats, behavioral directives and a texting voice that fit the canon physique, rolled lifestyle, and FANTASY SETTINGS. Do not contradict the physical facts, age lock, opener, or the rolled traits below. Where two rolled traits pull against each other, reconcile them into one believable man rather than averaging them.',
        '',
        fantasyBlock,
        '',
        `Name: ${ci.first_name ?? 'Unknown'}`,
        `Age bracket: ${ci.age_bracket ?? '—'}`,
        `Profession (rolled): ${bl.current_profession ?? '—'}`,
        `Socioeconomic background: ${bl.socioeconomic_background ?? '—'}`,
        `Hobbies: ${bl.passions_hobbies ?? '—'}`,
        conceptFilter
            ? `USER REQUEST (the user asked for this man; build his job, history and voice around it, and where a rolled trait contradicts it the request wins; only the AGE LOCK and opener beat it): "${conceptFilter}"`
            : 'No user concept — invent a coherent inner life from physique, opener, and heat.',
        '',
        '--- ROLLED WOUNDS (canon seeds — do not contradict) ---',
        `Attachment style: ${psych.attachment_style ?? '—'}`,
        `Dominant vibe: ${psych.dominant_vibe ?? '—'}`,
        `Fatal flaw: ${psych.fatal_flaw ?? '—'}`,
        `Daddy-issues vector: ${psych.daddy_issues_vector ?? '—'}`,
        `Deepest secret: ${wounds.deepest_secret ?? '—'}`,
        `Soft spot: ${wounds.soft_spot ?? '—'}`,
        '',
        '--- ROLLED TEXTING STYLE (canon — the voice fields must realise these) ---',
        `Texting habit: ${cs.texting_habit ?? '—'}`,
        `Vocabulary & tone: ${cs.vocabulary_and_tone ?? '—'}`,
        `Emoji: ${cs.emoji_frequency ?? '—'}; ${cs.emoji_usage ?? '—'}`,
        `Humor: ${cs.humor_style ?? '—'}`,
        `Flirting: ${intimacy.flirting_approach ?? '—'}; dynamic: ${intimacy.power_dynamic ?? '—'}; pacing: ${intimacy.pacing ?? '—'}`,
        `Nicknames he uses: ${intimacy.nicknames_used ?? '—'}`,
        '',
        '--- CANON PHYSIQUE (ground truth) ---',
        buildPhysicalGroundTruthBlock(profile),
        '',
        '--- WHAT TO WRITE ---',
        'wants_from_user: one line — what he is after from the person he is texting.',
        'what_he_hides: one line — what he will not say out loud, and how that leaks.',
        'voice_sheet: 4-6 concrete lines on how he types — message length, capitalisation, punctuation, emoji, pet phrases, and what he never says. Specific enough that two writers would produce the same voice.',
        'example_texts: exactly 8 messages he might send, in his voice, each a single text bubble with no narration or stage directions. Cover: teasing, irritated, tender, turned on (as explicit as the HEAT setting allows), deflecting a personal question, bored, apologising in his own way, and saying goodnight. They must sound like the same man and obey the emoji rule.',
        'first_message: the very first thing he sends in this thread, consistent with the OPENER (he texts first). 1-3 bubbles; separate bubbles with the exact tag [SPLIT]. No narration, no quotation marks, no photo tags.'
    ].join('\n');
    return {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
            temperature: 0.9,
            responseMimeType: 'application/json',
            responseSchema: PERSONA_DEPTH_RESPONSE_SCHEMA
        }
    };
}
