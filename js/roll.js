import { reconcileProfile } from './physique.js';
import { ageBracketMatchesFilter, isYoutheningPerceivedAge } from './fantasy.js';

export const SKIP_ARCHETYPE_TOP_LEVEL = new Set(['psychology_and_beliefs']);

/** Never rolled: reconcileProfile computes these from the canonical fields. */
export const DERIVED_PATHS = new Set([
    'identity_lineage.chronological_age_range',
    'macro_physique.height_category',
    'macro_physique.skeletal_frame',
    'macro_physique.muscle_mass',
    'macro_physique.fat_distribution',
    'physical_and_aesthetic.body_type'
]);

/** Chance that a trait the seed has an opinion on is drawn from the seed's short list. */
export const SEED_BIAS = 0.75;

const AGE_PATH = 'core_identity.age_bracket';
const PERCEIVED_AGE_PATH = 'identity_lineage.perceived_age_modifier';
const LOVE_PRIMARY = 'intimacy_sexual_profile.love_languages.primary';
const LOVE_SECONDARY = 'intimacy_sexual_profile.love_languages.secondary';

export function getByPath(obj, path) {
    if (!obj || !path) return undefined;
    const keys = path.split('.');
    let cur = obj;
    for (const k of keys) {
        if (cur == null) return undefined;
        cur = cur[k];
    }
    return cur;
}

export function setByPath(obj, path, value) {
    const keys = path.split('.');
    let cur = obj;
    for (let i = 0; i < keys.length - 1; i++) {
        const k = keys[i];
        if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {};
        cur = cur[k];
    }
    cur[keys[keys.length - 1]] = value;
}

/** Seed files name options by a case-insensitive prefix, so they survive wording tweaks in parentheses. */
export function matchSeedOptions(options, keys) {
    if (!Array.isArray(options) || !Array.isArray(keys)) return [];
    const wanted = keys.map(k => String(k).toLowerCase());
    return options.filter(o => wanted.some(k => String(o).toLowerCase().startsWith(k)));
}

/** Options allowed for a path before any seed preference (age lock, no "looks younger" under a lock). */
function basePool(path, options, ageFilter) {
    if (path === AGE_PATH) {
        const filtered = options.filter(v => ageBracketMatchesFilter(v, ageFilter));
        return filtered.length ? filtered : options;
    }
    if (path === PERCEIVED_AGE_PATH && ageFilter && ageFilter !== 'any' && ageFilter !== 'young') {
        const filtered = options.filter(v => !isYoutheningPerceivedAge(v));
        return filtered.length ? filtered : options;
    }
    return options;
}

function shouldKeepLock(path, locked, ageFilter) {
    if (locked === undefined || locked === null) return false;
    if (path === AGE_PATH && ageFilter && ageFilter !== 'any' && !ageBracketMatchesFilter(locked, ageFilter)) {
        return false;
    }
    if (path === PERCEIVED_AGE_PATH && ageFilter && ageFilter !== 'any' && ageFilter !== 'young' && isYoutheningPerceivedAge(locked)) {
        return false;
    }
    return true;
}

function seedFitsAge(seed, archetypes, ageFilter) {
    const keys = seed?.traits?.[AGE_PATH];
    if (!keys || !ageFilter || ageFilter === 'any') return true;
    const ages = getByPath(archetypes, AGE_PATH) || [];
    return matchSeedOptions(ages, keys).some(v => ageBracketMatchesFilter(v, ageFilter));
}

/**
 * seedChoice: 'chaos' (no seed, uniform dice), a seed id, or anything else for a random seed
 * that is compatible with the age lock.
 */
export function chooseSeed(seeds, seedChoice, archetypes, ageFilter, random = Math.random) {
    const list = Array.isArray(seeds) ? seeds : [];
    if (seedChoice === 'chaos' || !list.length) return null;
    const named = list.find(s => s.id === seedChoice);
    if (named) return named;
    const fitting = list.filter(s => seedFitsAge(s, archetypes, ageFilter));
    const pool = fitting.length ? fitting : list;
    return pool[Math.floor(random() * pool.length)];
}

function makePicker({ seed, ageFilter, random }) {
    const pick = (arr) => arr[Math.floor(random() * arr.length)];
    return (path, options, exclude) => {
        let pool = basePool(path, options, ageFilter);
        if (exclude) {
            const allowed = pool.filter(v => !exclude(v));
            if (allowed.length) pool = allowed;
        }
        const keys = seed?.traits?.[path];
        if (keys) {
            const preferred = matchSeedOptions(pool, keys);
            if (preferred.length && random() < SEED_BIAS) return pick(preferred);
        }
        return pick(pool);
    };
}

/** conflicts: [[pathA, regexA, pathB, regexB], ...] — the two must not both match. */
function compileConflicts(conflicts) {
    return (conflicts || []).map(([pathA, reA, pathB, reB]) => ({
        pathA, reA: new RegExp(reA, 'i'), pathB, reB: new RegExp(reB, 'i')
    }));
}

/** Would setting `path` to `value` clash with what the rest of the profile already says? */
export function valueConflicts(profile, path, value, conflicts) {
    for (const c of compileConflicts(conflicts)) {
        if (c.pathA === path && c.reA.test(String(value)) && c.reB.test(String(getByPath(profile, c.pathB) ?? ''))) return true;
        if (c.pathB === path && c.reB.test(String(value)) && c.reA.test(String(getByPath(profile, c.pathA) ?? ''))) return true;
    }
    return false;
}

function resolveConflicts(profile, archetypes, conflicts, lockSet, picker) {
    const compiled = compileConflicts(conflicts);
    for (let pass = 0; pass < 4; pass++) {
        let changed = false;
        for (const c of compiled) {
            const a = String(getByPath(profile, c.pathA) ?? '');
            const b = String(getByPath(profile, c.pathB) ?? '');
            if (!c.reA.test(a) || !c.reB.test(b)) continue;
            // Re-pick the second trait; if it is locked, the first; if both are locked, the user wins.
            const target = !lockSet.has(c.pathB) ? ['B', c.pathB, c.reB] : !lockSet.has(c.pathA) ? ['A', c.pathA, c.reA] : null;
            if (!target) continue;
            const [, path, re] = target;
            const options = getByPath(archetypes, path);
            if (!Array.isArray(options)) continue;
            const next = picker(path, options, v => re.test(String(v)));
            if (!re.test(String(next))) {
                setByPath(profile, path, next);
                changed = true;
            }
        }
        if (!changed) break;
    }
}

export function rollCharacter(archetypes, {
    locks = [], previousProfile = null, ageFilter = 'any',
    seeds = [], seedChoice = 'any', conflicts = [], fixed = null, random = Math.random
} = {}) {
    const lockSet = new Set(locks);
    const seed = chooseSeed(seeds, seedChoice, archetypes, ageFilter, random);
    const picker = makePicker({ seed, ageFilter, random });
    const keptLocks = new Set();

    const traverse = (obj, pathParts, isRoot) => {
        const result = {};
        for (const key of Object.keys(obj)) {
            const path = [...pathParts, key].join('.');
            if (isRoot && SKIP_ARCHETYPE_TOP_LEVEL.has(key)) {
                result[key] = {};
                continue;
            }
            if (DERIVED_PATHS.has(path)) continue;
            if (Array.isArray(obj[key])) {
                // Values pinned by the concept box: the newest thing the user asked for, so they
                // beat locks and seeds. The age lock still wins over a pinned age.
                const pinned = fixed ? fixed[path] : undefined;
                if (pinned !== undefined && pinned !== null && pinned !== '' && shouldKeepLock(path, pinned, ageFilter)) {
                    result[key] = pinned;
                    keptLocks.add(path);
                    continue;
                }
                if (lockSet.has(path) && previousProfile) {
                    const locked = getByPath(previousProfile, path);
                    if (shouldKeepLock(path, locked, ageFilter)) {
                        result[key] = locked;
                        keptLocks.add(path);
                        continue;
                    }
                }
                result[key] = picker(path, obj[key]);
            } else if (typeof obj[key] === 'object' && obj[key] !== null) {
                result[key] = traverse(obj[key], [...pathParts, key], false);
            }
        }
        return result;
    };

    const profile = traverse(archetypes, [], true);
    resolveConflicts(profile, archetypes, conflicts, keptLocks, picker);

    // Two different love languages.
    const secondaryOptions = getByPath(archetypes, LOVE_SECONDARY);
    if (Array.isArray(secondaryOptions) && !keptLocks.has(LOVE_SECONDARY)
        && getByPath(profile, LOVE_PRIMARY) === getByPath(profile, LOVE_SECONDARY)) {
        const primary = getByPath(profile, LOVE_PRIMARY);
        setByPath(profile, LOVE_SECONDARY, picker(LOVE_SECONDARY, secondaryOptions, v => v === primary));
    }

    profile.seed_id = seed ? seed.id : 'chaos';
    profile.seed_label = seed ? seed.label : 'Chaos';
    return reconcileProfile(profile);
}

/** Reroll one trait to a different value that does not clash with the rest of the profile. */
export function rerollPath(profile, archetypes, path, { ageFilter = 'any', conflicts = [], random = Math.random } = {}) {
    const options = getByPath(archetypes, path);
    if (!Array.isArray(options) || options.length === 0) return profile;
    const current = getByPath(profile, path);
    const picker = makePicker({ seed: null, ageFilter, random });
    const others = options.filter(v => v !== current);
    if (!others.length) return profile;
    const next = picker(path, others, v => valueConflicts(profile, path, v, conflicts));
    const clone = JSON.parse(JSON.stringify(profile));
    setByPath(clone, path, next);
    return reconcileProfile(clone);
}
