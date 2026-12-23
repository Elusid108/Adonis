import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseReply, buildContents, foldCount, transcriptOf, lastMessagePreview, OPENING_STUB, HISTORY_SEND_MAX, HISTORY_KEEP_AFTER_FOLD } from '../js/chat.js';
import { fillTemplate, buildRoleplayPrompt, composeSystemPrompt, buildCharacterCard, buildSelfiePrompt, buildPersonaExportText } from '../js/prompts.js';
import { normalizePersonaDepth, parsePersonaDepthJson, buildDepthPayload, PERSONA_DEPTH_RESPONSE_SCHEMA } from '../js/depth.js';
import { extractImageFromResponse, isPredictImageModel, pickGenerateContentTextModel, SAFETY_BLOCK } from '../js/gemini.js';
import { callImage, callText } from '../js/api.js';
import { addPngTextChunk, readPngTextChunk, base64FromUtf8 } from '../js/png.js';
import { planLegacyMigration } from '../js/storage.js';
import { rollCharacter } from '../js/roll.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const descriptors = JSON.parse(read('data/descriptors.json'));
const { seeds, conflicts } = JSON.parse(read('data/seeds.json'));
const template = read('data/prompts/roleplay-system.txt');
descriptors.archetypes.core_identity.first_name = descriptors.first_names;

const depth = normalizePersonaDepth({
    mbti: 'ISTP', short_backstory: 'Grew up fixing engines.', wants_from_user: 'To be chosen.', what_he_hides: 'That he is lonely.',
    behavioral_rules: ['a', 'b', 'c', 'd', 'e'], voice_sheet: ['lowercase only', 'no emoji'],
    example_texts: ['you up', 'come here'], first_message: 'hey[SPLIT]you forgot your jacket'
});
const profile = { ...rollCharacter(descriptors.archetypes, { seeds, conflicts }), ...depth };
const fantasy = { opener: 'neighbor', heat: 'flirty', userPersona: { name: 'Alex', age: '', addressAs: '', notes: '' } };

const user = (text, image) => ({ role: 'user', parts: [...(text ? [{ text }] : []), ...(image ? [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }] : [])] });
const model = (text) => ({ role: 'model', parts: [{ text }] });

test('parseReply splits bubbles and reads delay and photo tags', () => {
    const blocks = parseReply('Who is this?[SPLIT][DELAY: 5]Did Dave give you my number?[split]look [SEND_PIC: a man, grey tank top] [SPLIT]   ');
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0].text, 'Who is this?');
    assert.equal(blocks[1].delayMs, 5000);
    assert.equal(blocks[1].text, 'Did Dave give you my number?');
    assert.equal(blocks[2].text, 'look');
    assert.equal(blocks[2].picDesc, 'a man, grey tank top');
    assert.equal(blocks[2].historyText, 'look [SEND_PIC: a man, grey tank top]', 'history keeps the real tag');
    assert.equal(parseReply('[DELAY: 999]late')[0].delayMs, 10000, 'delay is capped');
    assert.deepEqual(parseReply(''), []);
});

test('parseReply drops photo placeholders he copies as text', () => {
    assert.deepEqual(parseReply('*[Sent a photo]*'), [], 'a bare placeholder is not a message');
    assert.deepEqual(parseReply('[sending a photo...]'), []);
    const [withPic] = parseReply('*[Sent a photo]* [SEND_PIC: on the couch, hoodie]');
    assert.equal(withPic.text, '');
    assert.equal(withPic.picDesc, 'on the couch, hoodie');
    assert.equal(parseReply('here you go *[Sent a Photo]* lol')[0].text, 'here you go lol');
});

test('buildContents caps the window, starts on a user turn and keeps one image', () => {
    const history = [model('hey'), user('hi', true)];
    for (let i = 0; i < 30; i++) history.push(model(`m${i}`), user(`u${i}`, i % 5 === 0));
    history.push(model('last'));

    const contents = buildContents(history);
    assert.ok(contents.length <= HISTORY_SEND_MAX + 1);
    assert.equal(contents[0].role, 'user');
    const images = contents.flatMap(c => c.parts).filter(p => p.inlineData);
    assert.equal(images.length, 0, 'the newest user turn here had no image, so none are sent');
    for (let i = 1; i < contents.length; i++) assert.notEqual(contents[i].role, contents[i - 1].role, 'roles alternate');

    const withImage = buildContents([user('old', true), model('ok'), user('new', true)]);
    assert.equal(withImage.flatMap(c => c.parts).filter(p => p.inlineData).length, 1);
    assert.deepEqual(withImage[0].parts, [{ text: 'old' }, { text: '(they sent a photo earlier)' }]);

    const legacy = buildContents([user('pic?'), model('sure *[Sent a photo]*'), user('nice')]);
    assert.equal(legacy[1].parts[0].text, 'sure (you sent a photo here)', 'old marker is not shown back to him');

    const opening = buildContents([model('hey'), user('hi')]);
    assert.equal(opening[0].parts[0].text, OPENING_STUB);
    assert.equal(opening.length, 3);

    const merged = buildContents([user('a'), user('b'), model('c')]);
    assert.equal(merged.length, 2);
    assert.deepEqual(merged[0].parts, [{ text: 'a' }, { text: 'b' }]);
    assert.equal(history[1].parts.length, 2, 'stored history is not mutated');
});

test('foldCount folds down to the keep size only past the send limit', () => {
    assert.equal(foldCount(new Array(HISTORY_SEND_MAX)), 0);
    assert.equal(foldCount(new Array(HISTORY_SEND_MAX + 1)), HISTORY_SEND_MAX + 1 - HISTORY_KEEP_AFTER_FOLD);
    assert.equal(transcriptOf([user('hi', true), model('yo')], 'Max'), 'Them: hi [photo]\nMax: yo');
    assert.equal(lastMessagePreview([{ role: 'model', text: 'hey' }, { role: 'user', text: 'hi  there' }, { role: 'system', text: 'x' }]), 'You: hi there');
});

test('roleplay prompt has no unfilled placeholders and carries voice, examples and memory', () => {
    assert.equal(fillTemplate('{{a.b}} {{list}} {{missing}}', { a: { b: 'x' }, list: ['p', 'q'] }), 'x 1. p\n2. q ');
    const prompt = buildRoleplayPrompt(template, profile, { ...fantasy, memory: '- likes pizza' });
    assert.ok(!/\{\{/.test(prompt), 'unfilled placeholder left in prompt');
    assert.ok(!/undefined|\[object Object\]/.test(prompt));
    for (const needle of ['lowercase only', 'come here', 'To be chosen.', '- likes pizza', 'NEIGHBOR', 'Alex', '[SPLIT]', profile.core_identity.first_name]) {
        assert.ok(prompt.includes(needle), `prompt is missing "${needle}"`);
    }
    const noMemory = buildRoleplayPrompt(template, profile, fantasy);
    assert.ok(!noMemory.includes('WHAT YOU REMEMBER'));
    assert.ok(!/\n{3,}/.test(noMemory));
    const full = composeSystemPrompt({ template, profile, visualPrompt: '[Style] photo', fantasy, memory: '' });
    assert.ok(full.endsWith('[Style] photo'));
    assert.ok(!template.includes('taxonomy_genetics') && !template.includes('biological_sex'));
});

test('a profile from an older version still makes a clean prompt', () => {
    const old = rollCharacter(descriptors.archetypes, { seeds, conflicts });
    const prompt = buildRoleplayPrompt(template, old, fantasy);
    assert.ok(!/\{\{|undefined/.test(prompt));
    assert.ok(!prompt.includes('How you type'));
});

test('depth pass: schema, parsing and safe defaults', () => {
    assert.deepEqual(PERSONA_DEPTH_RESPONSE_SCHEMA.required.sort(), Object.keys(PERSONA_DEPTH_RESPONSE_SCHEMA.properties).sort());
    const empty = normalizePersonaDepth(null);
    assert.equal(empty.behavioral_rules.length, 5);
    assert.deepEqual(empty.voice_sheet, []);
    assert.equal(empty.first_message, '');
    assert.deepEqual(Object.keys(empty).sort(), Object.keys(PERSONA_DEPTH_RESPONSE_SCHEMA.properties).sort());
    assert.deepEqual(parsePersonaDepthJson('```json\n{"mbti":"INTJ"}\n```'), { mbti: 'INTJ' });
    assert.equal(parsePersonaDepthJson('nope'), null);
    const payload = buildDepthPayload(profile, 'grumpy librarian', 'FANTASY BLOCK');
    assert.ok(payload.contents[0].parts[0].text.includes('grumpy librarian'));
    assert.equal(payload.generationConfig.responseMimeType, 'application/json');
});

test('character card is V2-shaped and free of app-only tags', () => {
    const card = buildCharacterCard(profile, fantasy);
    assert.equal(card.spec, 'chara_card_v2');
    assert.equal(card.spec_version, '2.0');
    for (const key of ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions', 'alternate_greetings', 'tags', 'creator', 'character_version', 'extensions']) {
        assert.ok(key in card.data, `card.data.${key} missing`);
    }
    assert.equal(card.data.first_mes, 'hey\nyou forgot your jacket');
    assert.ok(card.data.mes_example.includes('<START>\n{{char}}: you up'));
    assert.ok(!/\[SPLIT\]|undefined/.test(JSON.stringify(card)));
    assert.ok(buildPersonaExportText(profile).includes('lowercase only'));
});

test('selfie prompt pins his looks to the portrait, not to the scene text', () => {
    const profile = rollCharacter(descriptors.archetypes, { seeds, conflicts });
    const appearance = '[Subject] blond braided mohawk, handlebar moustache, full chest tattoos';
    const withRef = buildSelfiePrompt({ profile, picDesc: 'leaning on a truck, denim jacket', appearance, hasReference: true });
    assert.ok(withRef.startsWith('The attached image is the reference portrait'));
    assert.ok(withRef.includes('the reference image wins'));
    assert.ok(withRef.includes('blond braided mohawk'), 'carries the portrait description');
    assert.ok(/No collage/.test(withRef) && /one single photo/i.test(withRef));
    assert.ok(withRef.lastIndexOf('[WHO HE IS]') < withRef.lastIndexOf('[THIS PHOTO]'));
    assert.ok(withRef.trimEnd().endsWith('leaning on a truck, denim jacket'));

    const textOnly = buildSelfiePrompt({ profile, picDesc: 'at the gym', appearance, hasReference: false });
    assert.ok(!/reference/i.test(textOnly.split('[WHO HE IS]')[0]), 'no reference wording without a reference');
    assert.ok(textOnly.includes('blond braided mohawk') && /No collage/.test(textOnly));
    assert.ok(buildSelfiePrompt({ picDesc: '', hasReference: false }).includes('A casual selfie.'));
});

test('PNG text chunk round-trips', () => {
    // 1x1 transparent PNG
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
    const payload = base64FromUtf8(JSON.stringify({ name: 'Zoë', note: '日本' }));
    const out = addPngTextChunk(png, 'chara', payload);
    assert.equal(out.length, png.length + 12 + 'tEXt'.length - 4 + 'chara'.length + 1 + payload.length);
    assert.equal(readPngTextChunk(out, 'chara'), payload);
    assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64').toString('utf8')), { name: 'Zoë', note: '日本' });
    assert.deepEqual([...out.subarray(out.length - 12)], [...png.subarray(png.length - 12)], 'IEND stays last');
    assert.throws(() => addPngTextChunk(new Uint8Array([1, 2, 3]), 'chara', 'x'), /Not a PNG/);
});

test('image responses: only real filters count as a safety block', () => {
    assert.equal(extractImageFromResponse({ predictions: [{ bytesBase64Encoded: 'AAA' }] }), 'AAA');
    assert.equal(extractImageFromResponse({ candidates: [{ content: { parts: [{ text: 'here' }, { inlineData: { data: 'BBB' } }] } }] }), 'BBB');
    assert.throws(() => extractImageFromResponse({ candidates: [{ finishReason: 'IMAGE_SAFETY' }] }), { message: SAFETY_BLOCK });
    assert.throws(() => extractImageFromResponse({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }), { message: SAFETY_BLOCK });
    assert.throws(() => extractImageFromResponse({ predictions: [] }), { message: SAFETY_BLOCK });
    assert.throws(() => extractImageFromResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'I cannot draw that size.' }] } }] }), /no image: I cannot draw that size/);
    assert.throws(() => extractImageFromResponse({}), (err) => err.message !== SAFETY_BLOCK);
});

test('image and text calls: routing and honest errors', async () => {
    const calls = [];
    const fake = (status, body) => async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body) });
        return { ok: status === 200, status, json: async () => body };
    };
    assert.equal(isPredictImageModel('imagen-4.0-generate-001'), true);
    assert.equal(isPredictImageModel('imagen-3.0-generate-002'), true, 'a 3 in the id no longer misroutes Imagen');
    assert.equal(isPredictImageModel('gemini-2.5-flash-image'), false);
    assert.equal(isPredictImageModel('weird-name', ['predict']), true);
    assert.equal(isPredictImageModel('imagen-next', ['generateContent', 'predict']), false);

    await callImage({ apiKey: 'k', model: 'imagen-4.0-generate-001', promptText: 'p', inputImageBase64: 'REF', fetchImpl: fake(200, { predictions: [{ bytesBase64Encoded: 'A' }] }) });
    assert.ok(calls[0].url.endsWith(':predict'));
    assert.ok(!JSON.stringify(calls[0].body).includes('REF'), 'Imagen gets no reference image');

    const url = await callImage({ apiKey: 'k', model: 'gemini-2.5-flash-image', promptText: 'p', inputImageBase64: 'REF', fetchImpl: fake(200, { candidates: [{ content: { parts: [{ inlineData: { data: 'Z' } }] } }] }) });
    assert.equal(url, 'data:image/png;base64,Z');
    assert.equal(calls[1].body.contents[0].parts[0].inlineData.data, 'REF', 'reference comes before the text');
    assert.equal(calls[1].body.contents[0].parts[0].inlineData.mimeType, 'image/png');
    assert.equal(calls[1].body.contents[0].parts[1].text, 'p');
    await callImage({ apiKey: 'k', model: 'gemini-2.5-flash-image', promptText: 'p', inputImageBase64: 'REF', inputImageMimeType: 'image/jpeg', fetchImpl: fake(200, { candidates: [{ content: { parts: [{ inlineData: { data: 'Z' } }] } }] }) });
    assert.equal(calls[2].body.contents[0].parts[0].inlineData.mimeType, 'image/jpeg');
    calls.splice(2, 1);

    await assert.rejects(callImage({ apiKey: 'k', model: 'nope', promptText: 'p', fetchImpl: fake(400, { error: { message: 'models/nope is not found' } }) }), /Image error \(nope\): models\/nope is not found/);
    await assert.rejects(callImage({ apiKey: 'k', model: 'm', promptText: 'p', fetchImpl: fake(429, { error: { message: 'Quota exceeded' } }) }), /Quota exceeded/);
    await assert.rejects(callImage({ apiKey: 'k', model: 'm', promptText: 'p', fetchImpl: fake(400, { error: { message: 'Request blocked by safety settings' } }) }), { message: SAFETY_BLOCK });
    await assert.rejects(callImage({ apiKey: '', model: 'm', promptText: 'p' }), /API Key Required/);

    let used = null;
    const seq = [[404, { error: { message: 'not found' } }], [200, { candidates: [{ content: { parts: [{ text: 'hi' }] } }] }]];
    const text = await callText({ apiKey: 'k', model: 'gemini-9-ultra', payload: {}, onModelUsed: (id) => { used = id; }, fetchImpl: async () => { const [status, body] = seq.shift(); return { ok: status === 200, status, json: async () => body }; } });
    assert.equal(text, 'hi');
    assert.equal(used, 'gemini-2.5-flash');

    const list = [{ id: 'gemini-3.5-flash' }, { id: 'gemini-2.5-flash' }];
    assert.equal(pickGenerateContentTextModel(list, 'gemini-3.5-flash'), 'gemini-3.5-flash', 'an explicit choice the list offers is kept');
    assert.equal(pickGenerateContentTextModel(list, 'gone-model'), 'gemini-2.5-flash');
});

test('legacy data becomes one contact per man', () => {
    const p = (name) => ({ core_identity: { first_name: name, age_bracket: 'Prime (30-35)' }, background_and_lifestyle: { current_profession: 'Chef' } });
    const session = { personaProfile: p('Marco'), generatedImage: 'img-now', roleplayUiChat: [{ role: 'user', text: 'hi' }, { role: 'model', text: 'ciao' }] };
    const history = [
        { id: 3, profile: p('Marco'), image: 'm2' },
        { id: 2, profile: p('Dev'), image: 'd1', prompt: 'dp', rpUiChat: [{ role: 'model', text: 'sup' }], rpApiHistory: [{ role: 'model', parts: [{ text: 'sup' }] }], rpSystemPrompt: 'sys' },
        { id: 1, profile: p('Marco'), image: 'm1' }
    ];
    const saves = [
        { id: 's1', name: 'Marco backup', snapshot: { ...session } },
        { id: 's2', name: 'Beach arc', snapshot: { personaProfile: p('Luis'), roleplayUiChat: [] } }
    ];
    const out = planLegacyMigration(session, history, saves);
    assert.deepEqual(out.map(c => c.label || c.name), ['Marco', 'Dev', 'Beach arc']);
    assert.equal(out[2].name, 'Luis');
    assert.equal(out[0].snapshot.generationHistory.length, 2);
    assert.equal(out[0].lastMessage, 'ciao');
    assert.equal(out[1].snapshot.systemPrompt, 'sys');
    assert.equal(out[1].snapshot.roleplayApiHistory.length, 1);
    assert.equal(out[2].snapshot.personaProfile.core_identity.first_name, 'Luis');
    assert.deepEqual(planLegacyMigration(null, [], []), []);
});
