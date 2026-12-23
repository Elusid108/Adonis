import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { rollCharacter, rerollPath, getByPath, matchSeedOptions, valueConflicts, DERIVED_PATHS, chooseSeed } from '../js/roll.js';
import { migrateProfile, reconcileProfile, REMOVED_PATHS } from '../js/physique.js';
import { ageBracketMatchesFilter } from '../js/fantasy.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const descriptors = read('data/descriptors.json');
const { seeds, conflicts } = read('data/seeds.json');
const archetypes = descriptors.archetypes;
archetypes.core_identity.first_name = descriptors.first_names;

/** Small deterministic PRNG so failures reproduce. */
function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function allLeafPaths(obj, prefix = '') {
    return Object.entries(obj).flatMap(([k, v]) => {
        const path = prefix ? `${prefix}.${k}` : k;
        return Array.isArray(v) ? [path] : (v && typeof v === 'object' ? allLeafPaths(v, path) : []);
    });
}

test('descriptors no longer offer removed or derived traits', () => {
    for (const path of [...Object.keys(REMOVED_PATHS), ...DERIVED_PATHS]) {
        assert.equal(getByPath(archetypes, path), undefined, `${path} should not be rollable`);
    }
    assert.ok(!archetypes.identity_lineage.gender_identity_presentation.some(v => /woman/i.test(v)));
});

test('every seed key and conflict pattern matches a real option', () => {
    assert.ok(seeds.length >= 10);
    for (const seed of seeds) {
        for (const [path, keys] of Object.entries(seed.traits)) {
            const options = getByPath(archetypes, path);
            assert.ok(Array.isArray(options), `${seed.id}: ${path} is not a trait list`);
            assert.ok(keys.length > 0, `${seed.id}: ${path} is empty`);
            for (const key of keys) {
                assert.ok(matchSeedOptions(options, [key]).length > 0, `${seed.id}: "${key}" matches nothing in ${path}`);
            }
        }
    }
    for (const [pathA, reA, pathB, reB] of conflicts) {
        for (const [path, re] of [[pathA, reA], [pathB, reB]]) {
            const options = getByPath(archetypes, path);
            assert.ok(Array.isArray(options) && options.some(v => new RegExp(re, 'i').test(v)), `conflict pattern ${re} matches nothing in ${path}`);
        }
    }
});

test('a roll fills every trait, computes derived fields, and never produces a conflict', () => {
    const random = rng(1);
    const paths = allLeafPaths(archetypes).filter(p => !p.startsWith('psychology_and_beliefs'));
    for (let i = 0; i < 400; i++) {
        const profile = rollCharacter(archetypes, { seeds, conflicts, random });
        for (const path of paths) {
            assert.ok(getByPath(archetypes, path).includes(getByPath(profile, path)), `${path} not rolled from its list`);
        }
        for (const path of DERIVED_PATHS) assert.ok(getByPath(profile, path), `${path} was not derived`);
        for (const [pathA, reA, pathB, reB] of conflicts) {
            const clash = new RegExp(reA, 'i').test(getByPath(profile, pathA)) && new RegExp(reB, 'i').test(getByPath(profile, pathB));
            assert.ok(!clash, `conflict: ${getByPath(profile, pathA)} + ${getByPath(profile, pathB)}`);
        }
        const love = profile.intimacy_sexual_profile.love_languages;
        assert.notEqual(love.primary, love.secondary);
        assert.ok(seeds.some(s => s.id === profile.seed_id));
    }
});

test('a named seed pulls its traits toward the seed list', () => {
    const random = rng(2);
    const bear = seeds.find(s => s.id === 'blue_collar_bear');
    const preferred = matchSeedOptions(getByPath(archetypes, 'background_and_lifestyle.current_profession'), bear.traits['background_and_lifestyle.current_profession']);
    let hits = 0;
    for (let i = 0; i < 300; i++) {
        const p = rollCharacter(archetypes, { seeds, conflicts, seedChoice: bear.id, random });
        assert.equal(p.seed_id, bear.id);
        if (preferred.includes(p.background_and_lifestyle.current_profession)) hits++;
    }
    assert.ok(hits > 200, `only ${hits}/300 professions came from the seed`);
});

test('chaos uses no seed', () => {
    const p = rollCharacter(archetypes, { seeds, conflicts, seedChoice: 'chaos', random: rng(3) });
    assert.equal(p.seed_id, 'chaos');
    assert.equal(chooseSeed(seeds, 'chaos', archetypes, 'any'), null);
});

test('age lock restricts the bracket, including under a seed that prefers other ages', () => {
    const random = rng(4);
    for (const filter of ['young', 'prime', 'daddy', 'silver']) {
        for (let i = 0; i < 60; i++) {
            const p = rollCharacter(archetypes, { seeds, conflicts, ageFilter: filter, random });
            assert.ok(ageBracketMatchesFilter(p.core_identity.age_bracket, filter), `${p.core_identity.age_bracket} breaks ${filter}`);
            if (filter !== 'young') assert.ok(!/younger|baby face/i.test(p.identity_lineage.perceived_age_modifier));
        }
    }
    const jock = rollCharacter(archetypes, { seeds, conflicts, seedChoice: 'cocky_jock', ageFilter: 'silver', random });
    assert.ok(ageBracketMatchesFilter(jock.core_identity.age_bracket, 'silver'));
});

test('locked traits survive a roll', () => {
    const random = rng(5);
    const first = rollCharacter(archetypes, { seeds, conflicts, random });
    const locks = ['core_identity.first_name', 'physique_macro.body_composition', 'intimacy_dynamics.kinks_interests'];
    for (let i = 0; i < 40; i++) {
        const next = rollCharacter(archetypes, { seeds, conflicts, locks, previousProfile: first, random });
        for (const path of locks) assert.equal(getByPath(next, path), getByPath(first, path));
    }
});

test('rerolling one trait changes it and does not introduce a conflict', () => {
    const random = rng(6);
    let profile = rollCharacter(archetypes, { seeds, conflicts, random });
    for (let i = 0; i < 100; i++) {
        const before = profile.physique_macro.muscle_definition;
        profile = rerollPath(profile, archetypes, 'physique_macro.muscle_definition', { conflicts, random });
        assert.notEqual(profile.physique_macro.muscle_definition, before);
        assert.ok(!valueConflicts(profile, 'physique_macro.muscle_definition', profile.physique_macro.muscle_definition, conflicts));
    }
});

test('migrateProfile folds removed fields onto the kept ones', () => {
    const old = {
        core_identity: { first_name: 'Sam', sexual_orientation: 'Gay' },
        intimacy_sexual_profile: { orientation_sexual: 'Heterosexual', relationship_style: 'Open', libido: 'High' },
        psychological_profile: { core_love_language: 'Quality Time' },
        micro_details: { facial_hair: 'Goatee', eye_shape: 'Round', eye_color: 'Green' },
        identity_lineage: { taxonomy_genetics: 'Baseline Human', biological_sex_chromosomes: 'Male (XY)' },
        kinematics_motor_control: { fidgets_tics: 'Leg bouncing', handedness: 'Left-handed' }
    };
    const p = migrateProfile(old);
    assert.equal(p.core_identity.sexual_orientation, 'Gay', 'an existing kept value wins');
    assert.equal(p.core_identity.relationship_structure, 'Open', 'a missing kept value is filled');
    assert.equal(p.intimacy_sexual_profile.love_languages.primary, 'Quality Time');
    assert.equal(p.physique_micro.facial_hair_style, 'Goatee');
    assert.equal(p.quirks_and_habits.nervous_tic, 'Leg bouncing');
    assert.equal(p.micro_details.eye_color, 'Green');
    assert.equal(p.kinematics_motor_control.handedness, 'Left-handed');
    for (const path of Object.keys(REMOVED_PATHS)) assert.equal(getByPath(p, path), undefined, `${path} should be gone`);
    assert.doesNotThrow(() => reconcileProfile(p));
});
