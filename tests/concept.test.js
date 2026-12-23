import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildConceptPayload, parseConceptPlan, conceptRecord, buildConceptBlock, CONCEPT_PATHS } from '../js/concept.js';
import { rollCharacter, getByPath } from '../js/roll.js';
import { buildRollSeedInstruction, groundedImagePrompt, formatProfileToString } from '../js/prompts.js';
import { buildDepthPayload } from '../js/depth.js';
import { ageBracketMatchesFilter } from '../js/fantasy.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const descriptors = read('data/descriptors.json');
const { seeds, conflicts } = read('data/seeds.json');
const archetypes = descriptors.archetypes;
archetypes.core_identity.first_name = descriptors.first_names;

const CONCEPT = "'Himbo' frat bro. Short dark hair, board shorts, tank top, hairy chest, ball cap";
const MODEL_PLAN = JSON.stringify({
    seed_id: 'gym_himbo',
    picks: [
        { path: 'core_identity.age_bracket', value: 'Young Adult (22-25)' },
        { path: 'micro_details.hair_style', value: 'Short, dark, neatly cut' },
        { path: 'micro_details.hair_color', value: 'jet black' },
        { path: 'physique_micro.body_hair_density', value: 'Hairy Chest / Stomach' },
        { path: 'physique_macro.height', value: 'about six feet' },
        { path: 'psychological_profile.fatal_flaw', value: 'anything' },
        { path: 'micro_details.hair_color', value: 'Platinum' }
    ],
    must_show: ['ball cap', 'board shorts', 'tank top', 'hairy chest', 'short dark hair', 'Ball Cap', '']
});

test('every concept path exists in the trait menus', () => {
    for (const path of CONCEPT_PATHS) assert.ok(Array.isArray(getByPath(archetypes, path)), path);
});

test('concept request lists the types and trait menus', () => {
    const text = buildConceptPayload({ concept: CONCEPT, archetypes, seeds }).contents[0].parts[0].text;
    assert.ok(text.includes(CONCEPT));
    assert.ok(text.includes('gym_himbo: Gym himbo'));
    assert.ok(text.includes('micro_details.hair_style (option or own wording)'));
    assert.ok(text.includes('physique_macro.height (option only)'));
    assert.ok(text.includes('Fresh Adult (18-21)'));

    const locked = buildConceptPayload({ concept: CONCEPT, archetypes, seeds, ageFilter: 'daddy' }).contents[0].parts[0].text;
    assert.ok(!locked.includes('Fresh Adult (18-21)'), 'age lock removes ages outside the band');
});

test('concept plan is validated against the app data', () => {
    const plan = parseConceptPlan(MODEL_PLAN, { archetypes, seeds });
    assert.equal(plan.seedId, 'gym_himbo');
    assert.deepEqual(plan.fixed, {
        'core_identity.age_bracket': 'Young Adult (22-25)',
        'micro_details.hair_style': 'Short, dark, neatly cut',
        'micro_details.hair_color': 'Jet Black',
        'physique_micro.body_hair_density': 'Hairy Chest / Stomach'
    }, 'own wording only where allowed; unknown paths, bad menu values and repeats dropped');
    assert.deepEqual(plan.mustShow, ['ball cap', 'board shorts', 'tank top', 'hairy chest', 'short dark hair']);

    assert.equal(parseConceptPlan('{"seed_id":"nope","picks":[],"must_show":[]}', { archetypes, seeds }).seedId, null);
    assert.equal(parseConceptPlan('not json', { archetypes, seeds }), null);
    const fenced = parseConceptPlan('```json\n{"seed_id":"none","picks":"x","must_show":null}\n```', { archetypes, seeds });
    assert.deepEqual(fenced, { seedId: null, fixed: {}, mustShow: [] });

    const daddy = parseConceptPlan(MODEL_PLAN, { archetypes, seeds, ageFilter: 'daddy' });
    assert.equal(daddy.fixed['core_identity.age_bracket'], undefined, 'an age outside the lock is not pinned');
});

test('pinned traits survive the roll, beat locks and seeds, and yield to the age lock', () => {
    const plan = parseConceptPlan(MODEL_PLAN, { archetypes, seeds });
    const previous = rollCharacter(archetypes, { seeds, conflicts });
    for (let i = 0; i < 60; i++) {
        const profile = rollCharacter(archetypes, {
            seeds, conflicts, seedChoice: plan.seedId, fixed: plan.fixed,
            locks: ['micro_details.hair_style'], previousProfile: previous
        });
        assert.equal(profile.seed_id, 'gym_himbo');
        for (const [path, value] of Object.entries(plan.fixed)) assert.equal(getByPath(profile, path), value, path);
    }
    const locked = rollCharacter(archetypes, { seeds, conflicts, ageFilter: 'daddy', fixed: plan.fixed });
    assert.ok(ageBracketMatchesFilter(locked.core_identity.age_bracket, 'daddy'), 'age lock wins over a pinned age');
    assert.equal(locked.micro_details.hair_style, 'Short, dark, neatly cut');
});

test('the request leads the portrait prompt, the image prompt and the depth prompt', () => {
    const plan = parseConceptPlan(MODEL_PLAN, { archetypes, seeds });
    const profile = rollCharacter(archetypes, { seeds, conflicts, seedChoice: plan.seedId, fixed: plan.fixed });
    profile.concept = conceptRecord(CONCEPT, plan);

    const writer = buildRollSeedInstruction({ profile, concept: profile.concept, fantasyBlock: 'FANTASY SETTINGS' });
    assert.ok(writer.startsWith('USER REQUEST (HIGHEST PRIORITY'));
    assert.equal(writer.split('USER REQUEST (HIGHEST PRIORITY').length - 1, 2, 'stated first and repeated last');
    assert.ok(writer.includes('- board shorts') && writer.includes('- hairy chest'));
    assert.ok(!writer.includes('resolve conflicts in favor of these facts'), 'the rolled block no longer outranks the request');
    assert.ok(writer.includes('Hair: ') && writer.includes('Short, dark, neatly cut'));
    assert.ok(!formatProfileToString(profile).includes('concept >'));

    const image = groundedImagePrompt(profile, '[Attire & Pose] ...');
    assert.ok(image.startsWith('Output one single image'));
    assert.ok(image.includes('THE USER ASKED FOR THIS') && image.includes('- ball cap'));
    assert.ok(image.indexOf('THE USER ASKED FOR THIS') < image.indexOf('[Attire & Pose]'));

    const plain = rollCharacter(archetypes, { seeds, conflicts });
    assert.ok(!groundedImagePrompt(plain, 'x').includes('USER ASKED'));
    assert.ok(buildRollSeedInstruction({ profile: plain, concept: '', fantasyBlock: 'F' }).startsWith('CANONICAL PHYSIQUE'));
    assert.ok(buildRollSeedInstruction({ profile: plain, concept: 'goth librarian', fantasyBlock: 'F' }).startsWith('USER REQUEST'), 'a bare string still works when the plan call failed');

    assert.ok(buildDepthPayload(profile, CONCEPT, 'F').contents[0].parts[0].text.includes('the request wins'));
    assert.equal(buildConceptBlock(null), '');
    assert.equal(conceptRecord('   ', plan), null);
});
