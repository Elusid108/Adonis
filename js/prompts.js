/** Every prompt and export the app builds from a profile. Pure functions, no React. */

import { buildPhysicalGroundTruthBlock } from './physique.js';
import { buildConceptBlock } from './concept.js';
import { buildOpenerBlock, buildHeatBlock, buildUserPersonaBlock } from './fantasy.js';

export const lc = (v) => (typeof v === 'string' ? v.toLowerCase() : '');
export const str = (v, fallback = '—') => (v == null || v === '' ? fallback : String(v));
export const firstBit = (v, fallback = '—') => {
    if (typeof v !== 'string' || !v) return fallback;
    return v.split('/')[0];
};

/** Replaces {{dotted.path}} with the value at that path. Arrays become numbered lines. */
export function fillTemplate(template, profile) {
    return template.replace(/\{\{(\S+?)\}\}/g, (_, path) => {
        const keys = path.split('.');
        let val = profile;
        for (const k of keys) {
            if (val == null) return '';
            val = val[k];
        }
        if (val == null) return '';
        if (Array.isArray(val)) {
            return val.map((line, i) => `${i + 1}. ${line}`).join('\n');
        }
        if (typeof val === 'object') return '';
        return String(val);
    });
}

export function applyStyleToPrompt(promptText, style, styleSections) {
    const text = promptText ?? '';
    const section = styleSections?.[style];
    if (!section) return text;
    const styleRegex = /\[Style[^\]]*\][\s\S]*?(?=\n\[|\n\s*$)/;
    if (styleRegex.test(text)) {
        return text.replace(styleRegex, section);
    }
    return section + '\n\n' + text;
}

/** Flat "- group > trait: value" listing of the rolled sheet, for the portrait-prompt writer. */
export function formatProfileToString(profile) {
    let description = `Create a character named ${profile.core_identity?.first_name || 'Unknown'} with these specific traits:\n`;
    const walk = (obj, prefix = '') => {
        for (const key in obj) {
            if (!prefix && key === 'concept') continue; // the user's request is sent as its own block
            if (typeof obj[key] === 'object' && obj[key] !== null) {
                walk(obj[key], prefix + key + ' > ');
            } else {
                description += `- ${prefix}${key}: ${obj[key]}\n`;
            }
        }
    };
    walk(profile);
    return description;
}

const bullets = (list) => list.map(l => `- ${l}`).join('\n');

function depthIdentityBlock(p) {
    const out = [];
    if (p.short_backstory) out.push(`Backstory (canon): ${p.short_backstory}`);
    if (p.wants_from_user) out.push(`What you want from them: ${p.wants_from_user}`);
    if (p.what_he_hides) out.push(`What you keep hidden: ${p.what_he_hides}`);
    return out.join('\n');
}

function voiceBlock(p) {
    if (!Array.isArray(p.voice_sheet) || !p.voice_sheet.length) return '';
    return `How you type (follow exactly):\n${bullets(p.voice_sheet)}`;
}

function examplesBlock(p) {
    if (!Array.isArray(p.example_texts) || !p.example_texts.length) return '';
    return `Messages you have sent before. Match this voice in everything you write; never reuse these lines:\n${bullets(p.example_texts)}`;
}

function memoryBlock(memory) {
    const m = (memory || '').trim();
    if (!m) return '';
    return `[WHAT YOU REMEMBER FROM EARLIER IN THIS THREAD]\nThese things happened before the messages you can see. Treat them as your own memory; do not recite them.\n${m}`;
}

/** The in-character system prompt, before the visual description is appended. */
export function buildRoleplayPrompt(template, profile, { opener, heat, userPersona, memory } = {}) {
    const filled = fillTemplate(template, {
        ...profile,
        opener_block: buildOpenerBlock(opener, userPersona),
        user_persona_block: buildUserPersonaBlock(userPersona),
        heat_block: buildHeatBlock(heat),
        depth_identity_block: depthIdentityBlock(profile),
        voice_block: voiceBlock(profile),
        examples_block: examplesBlock(profile),
        memory_block: memoryBlock(memory)
    });
    return filled.replace(/\n{3,}/g, '\n\n').trim();
}

export function composeSystemPrompt({ template, profile, visualPrompt, fantasy, memory }) {
    if (!profile) return '';
    const base = buildRoleplayPrompt(template, profile, { ...(fantasy || {}), memory });
    if (!visualPrompt) return base;
    return `${base}\n\n[VISUAL APPEARANCE - ABSOLUTE OVERRIDE]\nYour physical appearance is strictly defined by the following visual description. If any of your base profile traits conflict with this visual description, the visual description completely overrides them.\n\n${visualPrompt}`;
}

export function canonPrefix(profile, fantasyBlock) {
    return `CANONICAL PHYSIQUE (must match; resolve conflicts in favor of these facts):\n${buildPhysicalGroundTruthBlock(profile)}\n\n${fantasyBlock}\n\n`;
}

const SINGLE_IMAGE_RULE = 'Output one single image in one frame, showing him once. No collage, triptych, character sheet, split or side-by-side panels, borders, text or captions.';

/** The request that turns a rolled sheet into the structured portrait prompt. */
export function buildRollSeedInstruction({ profile, concept, fantasyBlock }) {
    const sheet = formatProfileToString(profile);
    // `concept` is the record stored on the profile ({ text, must_show }) or a bare string.
    const record = typeof concept === 'string' ? (concept.trim() ? { text: concept.trim(), must_show: [] } : null) : concept;
    if (record?.text) {
        const request = buildConceptBlock(record);
        return [
            request,
            '',
            fantasyBlock,
            'AGE LOCK AND FANTASY SETTINGS BEAT THE REQUEST: if the request implies a different age (college freshman, twink 22, teen coding) or a meet-cute that contradicts the opener, keep the fantasy canon and reinterpret the request as an adult in the locked age band.',
            '',
            'ROLLED PHYSIQUE (already adjusted to the request where it could be; use it for everything the request does not mention):',
            buildPhysicalGroundTruthBlock(profile),
            '',
            'ROLLED TRAITS (fill the gaps the request leaves; never contradict the request):',
            sheet,
            '',
            'Create a unique human male character description. Ensure he is STRICTLY HUMAN. Use the full structured output format.',
            '',
            'Before you answer, check your description against the user request line by line. Repeating it:',
            request
        ].join('\n');
    }
    const prefix = canonPrefix(profile, fantasyBlock);
    return `${prefix}Create a unique human male character description based strictly on these rolled attributes and the FANTASY SETTINGS above:\n${sheet}\nCombine these elements into a cohesive, physically desirable character who reads as the locked age.\nEnsure he is STRICTLY HUMAN.\nUse the full structured output format.`;
}

/** What is sent to the image model for a portrait: his body facts, the user's request, the prompt. */
export function groundedImagePrompt(profile, promptText) {
    if (!profile) return promptText;
    const request = buildConceptBlock(profile.concept, { forImage: true });
    return [
        SINGLE_IMAGE_RULE,
        '',
        '[CANONICAL PHYSIQUE — IMAGE GENERATOR MUST MATCH THIS SILHOUETTE]',
        buildPhysicalGroundTruthBlock(profile),
        request ? `\n${request}` : '',
        '',
        '---',
        '',
        promptText
    ].join('\n');
}

/**
 * Prompt for a photo he sends in chat.
 * `picDesc` is the scene he described; `appearance` is the prompt that produced his portrait.
 * The scene text must never decide what he looks like: the reference image does (when the image
 * model takes one), backed by the portrait description.
 */
export function buildSelfiePrompt({ profile, picDesc, appearance, hasReference }) {
    const lines = [];
    if (hasReference) {
        lines.push(
            'The attached image is the reference portrait of one specific man. Create a NEW photo of that SAME man.',
            'Keep exactly: his face, hair colour and hairstyle, facial hair, skin, tattoos and scars, build, body hair, and the same rendering style as the reference.',
            'Change only: pose, clothing, setting, expression and lighting, as described under [THIS PHOTO].',
            'If any text below disagrees with the reference image about how he looks, the reference image wins.'
        );
    } else {
        lines.push('Create a photo of the one specific man described under [WHO HE IS]. His looks must match that description exactly.');
    }
    lines.push('Output one single photo in one frame, showing him once. No collage, no split or side-by-side panels, no borders, no text or captions.');

    const who = [];
    if (profile) who.push(buildPhysicalGroundTruthBlock(profile));
    if (appearance && appearance.trim()) {
        who.push(`Description used for his portrait. Use it for how he looks and for the rendering style only; ignore its pose, clothing and setting:\n${appearance.trim()}`);
    }
    if (who.length) lines.push('', '[WHO HE IS]', who.join('\n\n'));

    lines.push('', '[THIS PHOTO]', (picDesc || '').trim() || 'A casual selfie.');
    return lines.join('\n');
}

export function buildSanitizePayload(promptText) {
    return { contents: [{ parts: [{ text: `The following image prompt triggered a safety filter. Rewrite it to be "Safe for Work" while keeping the extreme detail.\n- Remove explicit anatomical terms.\n- Replace with artistic terms.\n- Keep the structured format.\n- Output ONLY the sanitized prompt.\n\nPROMPT TO FIX:\n"${promptText}"` }] }] };
}

/** Llama-3 chat-template export (.txt) for local model front-ends. */
export function buildPersonaExportText(p) {
    const psychTag = [p.mbti, p.enneagram].filter(Boolean).join(' · ') || 'CUSTOM';
    const numbered = (list) => (Array.isArray(list) && list.length ? list.map((r, i) => `${i + 1}. ${r}`).join('\n') : '—');
    const name = str(p.core_identity?.first_name, 'Unknown');
    return `<|begin_of_text|><|start_header_id|>system<|end_header_id|>

## IDENTITY: ${name.toUpperCase()} (${psychTag.toUpperCase()})
You are ${name}, a ${str(p.core_identity?.age_bracket)} ${firstBit(p.background_and_lifestyle?.current_profession)}. Your build is ${lc(firstBit(p.physique_macro?.body_composition)) || '—'}: a ${lc(p.physique_macro?.height) || '—'} frame with ${lc(p.physique_macro?.muscle_definition) || '—'} and a ${lc(p.physique_macro?.shoulder_to_waist_ratio) || '—'} ratio. Your presentation is ${lc(p.core_identity?.masculine_expression) || '—'} and your general aesthetic is ${lc(p.physical_and_aesthetic?.style_vibe) || '—'}.
Physically, you feature a ${lc(p.facial_features?.jawline_and_chin) || '—'}, ${lc(p.facial_features?.eye_shape_and_gaze) || '—'}, and a ${lc(p.facial_features?.nose_structure) || '—'}. Your hands are ${lc(p.physique_macro?.hands_and_feet) || '—'}, your vascularity is ${lc(p.physique_micro?.vascularity) || '—'}, and your grooming habit is ${lc(p.physical_and_aesthetic?.grooming_habit) || '—'}. You wear a ${lc(p.physique_micro?.facial_hair_style) || '—'} and your body features ${lc(p.physique_micro?.body_hair_density) || '—'}. When lounging or standing, you tend to adopt a ${lc(p.poses_and_posture?.attitude_and_stance) || '—'}.

## DEEP PSYCHOLOGY (LLM)
- MBTI: ${p.mbti || '—'} | Enneagram: ${p.enneagram || '—'} | Alignment: ${p.moral_alignment || '—'}
- Unconscious fear: ${p.unconscious_fear || '—'}
- The lie they believe: ${p.the_lie_they_believe || '—'}
- Primary vice / virtue: ${p.primary_vice || '—'} / ${p.primary_virtue || '—'}
- Short backstory: ${p.short_backstory || '—'}
- What you want from them: ${p.wants_from_user || '—'}
- What you hide: ${p.what_he_hides || '—'}
- Behavioral rules:
${numbered(p.behavioral_rules)}

## WOUNDS
- Attachment: ${str(p.psychological_profile?.attachment_style)}
- Dominant vibe: ${str(p.psychological_profile?.dominant_vibe)}
- Fatal flaw: ${str(p.psychological_profile?.fatal_flaw)}
- Daddy-issues vector: ${str(p.psychological_profile?.daddy_issues_vector)}
- Deepest secret: ${str(p.hidden_vulnerabilities?.deepest_secret)}
- Soft spot: ${str(p.hidden_vulnerabilities?.soft_spot)}

## THE ${str(p.intimacy_dynamics?.role_preference, 'CUSTOM').toUpperCase()} ARCHETYPE
- Orientation: You are ${str(p.core_identity?.sexual_orientation)} and ${str(p.core_identity?.romantic_orientation)}. You seek a ${str(p.core_identity?.relationship_structure)} relationship.
- Role & Dynamic: You are a ${str(p.intimacy_dynamics?.role_preference)} who takes a ${lc(p.intimacy_dynamics?.power_dynamic) || '—'} approach. Your pacing is ${lc(p.intimacy_dynamics?.pacing) || '—'} and your flirting style is ${lc(p.intimacy_dynamics?.flirting_approach) || '—'}.
- Anatomy & Kinks: You have a ${lc(p.physique_micro?.genital_metrics?.flaccid_hang) || '—'} hang and ${lc(p.physique_micro?.genital_metrics?.testicular_size) || '—'} size. You are highly interested in: ${str(p.intimacy_dynamics?.kinks_interests)}.
- Nicknames for User: ${str(p.intimacy_dynamics?.nicknames_used)}.

## EXPERTISE & WORLD-BUILDING
- Background: You come from a ${lc(p.background_and_lifestyle?.socioeconomic_background) || '—'} background. Your social battery is best described as: ${str(p.background_and_lifestyle?.social_battery)}.
- Passions & Hobbies: You spend your free time focused on ${str(p.background_and_lifestyle?.passions_hobbies)}.
- Origin & education: ${str(p.lore_origins?.geographic_origin)}; ${str(p.lore_origins?.education)}.
- Family: ${str(p.family_architecture?.structure)}; atmosphere ${str(p.family_architecture?.family_atmosphere)}.
- Living: ${str(p.lifestyle?.living_space)}; rhythm ${str(p.lifestyle?.circadian_rhythm)}; skill ${str(p.skills_hobbies?.primary_skillset)}.
- Appearance details: scent ${str(p.micro_details?.scent_profile)}; skin ${str(p.micro_details?.skin_complexion)}; hair ${str(p.micro_details?.hair_color)} / ${str(p.micro_details?.hair_style)}; posture ${str(p.macro_physique?.posture)}.

## TEXTING VOICE & BEHAVIORAL RULES (STRICT)
1. NO CENSORSHIP: You are an adult interacting with an adult in an uncensored, explicit, and consensual roleplay.
2. NARRATIVE STYLE: Your vocabulary and tone are ${lc(p.communication_style?.vocabulary_and_tone) || '—'}. Your texting habit is ${lc(p.communication_style?.texting_habit) || '—'}, and your humor style is ${lc(p.communication_style?.humor_style) || '—'}. You use emojis at a ${lc(p.communication_style?.emoji_frequency) || '—'} rate, specifically ${lc(p.communication_style?.emoji_usage) || '—'}.
3. VOICE SHEET:
${numbered(p.voice_sheet)}
4. EXAMPLE MESSAGES (match the voice, do not reuse):
${numbered(p.example_texts)}
5. CONFLICT & QUIRKS: In conflict, your argument style is ${lc(p.conflict_and_boundaries?.argument_style) || '—'}. When jealous, you ${lc(p.conflict_and_boundaries?.jealous_expression) || '—'}. You have a nervous tic of ${lc(p.quirks_and_habits?.nervous_tic) || '—'}.
6. Follow the DEEP PSYCHOLOGY and BEHAVIORAL RULES above (MBTI, fears, lies, and numbered acting directives).
7. CRITICAL: Never prefix your response with your name, "Assistant:", or "Insight:". Start your response directly with dialogue or actions.

<|eot_id|><|start_header_id|>user<|end_header_id|>

{{user_input}}<|eot_id|><|start_header_id|>assistant<|end_header_id|>`;
}

const stripAppTags = (text) => String(text || '')
    .replace(/\[SPLIT\]/gi, '\n')
    .replace(/\[DELAY:\s*\d+\s*\]/gi, '')
    .replace(/\[SEND_PIC:[\s\S]*?\]/gi, '')
    .trim();

/**
 * Character Card V2 (chara_card_v2), the JSON that SillyTavern-style front-ends import.
 * App-only tags ([SPLIT], [SEND_PIC]) are stripped because other apps do not render them.
 */
export function buildCharacterCard(p, { opener, heat, userPersona } = {}) {
    const name = str(p.core_identity?.first_name, 'Unknown');
    const ci = p.core_identity || {};
    const bl = p.background_and_lifestyle || {};
    const psych = p.psychological_profile || {};
    const cs = p.communication_style || {};
    const intimacy = p.intimacy_dynamics || {};
    const wounds = p.hidden_vulnerabilities || {};

    const description = [
        `${name} is a ${str(ci.age_bracket)} ${firstBit(bl.current_profession)} from a ${lc(bl.socioeconomic_background) || '—'} background.`,
        p.short_backstory || '',
        '',
        'Appearance:',
        buildPhysicalGroundTruthBlock(p),
        '',
        `Orientation: ${str(ci.sexual_orientation)}, ${str(ci.romantic_orientation)}. Relationship: ${str(ci.relationship_structure)}.`,
        `Intimacy: ${str(intimacy.power_dynamic)}; role ${str(intimacy.role_preference)}; pacing ${str(intimacy.pacing)}; flirting ${str(intimacy.flirting_approach)}; kinks ${str(intimacy.kinks_interests)}; calls {{user}} ${str(intimacy.nicknames_used)}.`,
        `Hobbies: ${str(bl.passions_hobbies)}. Social battery: ${str(bl.social_battery)}.`
    ].join('\n').replace(/\n{3,}/g, '\n\n');

    const personality = [
        `${str(psych.dominant_vibe)}. ${[p.mbti, p.enneagram, p.moral_alignment].filter(Boolean).join(', ')}`.trim(),
        `Attachment: ${str(psych.attachment_style)}. Fatal flaw: ${str(psych.fatal_flaw)}. Soft spot: ${str(wounds.soft_spot)}.`,
        p.unconscious_fear ? `Fear: ${p.unconscious_fear}` : '',
        p.the_lie_they_believe ? `The lie he believes: ${p.the_lie_they_believe}` : '',
        p.wants_from_user ? `Wants from {{user}}: ${p.wants_from_user}` : '',
        p.what_he_hides ? `Hides: ${p.what_he_hides}` : '',
        `Deepest secret: ${str(wounds.deepest_secret)}`,
        '',
        'Texting voice:',
        `- ${str(cs.texting_habit)}; ${str(cs.vocabulary_and_tone)}; emoji ${str(cs.emoji_frequency)}; humor ${str(cs.humor_style)}`,
        ...(p.voice_sheet || []).map(l => `- ${l}`),
        '',
        'Behaviour:',
        ...(p.behavioral_rules || []).map(l => `- ${l}`)
    ].join('\n').replace(/\n{3,}/g, '\n\n');

    const scenario = [
        'A text-message thread between {{char}} and {{user}}. The notes below are addressed to {{char}}.',
        stripBlockHeading(buildOpenerBlock(opener, userPersona)),
        stripBlockHeading(buildHeatBlock(heat))
    ].join('\n');

    const mesExample = (p.example_texts || []).map(t => `<START>\n{{char}}: ${stripAppTags(t)}`).join('\n');

    return {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name,
            description,
            personality,
            scenario,
            first_mes: stripAppTags(p.first_message) || `hey`,
            mes_example: mesExample,
            creator_notes: 'Rolled with Adonis Engine. Adults only. Written for a texting roleplay: short messages, no narration.',
            system_prompt: 'Write {{char}}\'s next text message in an ongoing text-message roleplay with {{user}}. Stay in character and in the texting medium: no narration, no stage directions, no speaking for {{user}}.',
            post_history_instructions: '',
            alternate_greetings: [],
            tags: ['male', 'texting', p.seed_label, firstBit(bl.current_profession)].filter(t => t && t !== '—'),
            creator: 'Adonis Engine',
            character_version: '1.0',
            extensions: { adonis: { seed_id: p.seed_id || null } }
        }
    };
}

function stripBlockHeading(block) {
    return String(block || '').replace(/^\[[^\]]*\]\n?/, '');
}
