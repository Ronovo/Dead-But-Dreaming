// What this browser keeps between visits, in localStorage: the saves, the player's record, the chosen style and
// what a logged-in account still has to be told. Nothing here touches the page.

const SAVE_PREFIX = "dead-but-dreaming:save:";
// Deleted worlds wait here until the account has them, so a delete made while the server can't be
// reached still happens.
const DELETES_KEY = "dead-but-dreaming:pending-deletes";
// Which account each save here came from, so on a shared browser one account's saves are never
// handed to the next account that logs in. A save made while logged out has no owner and joins
// whichever account logs in next.
const OWNERS_KEY = "dead-but-dreaming:save-owners";
const RECORD_OWNER_KEY = "dead-but-dreaming:record-owner";
// Achievements and devours belong to the player, not to one save, so they survive deleting a world.
// The server signs the record and the browser sends it back with every request; a logged-in account
// keeps a copy too.
const RECORD_KEY = "dead-but-dreaming:record";
const STYLE_KEY = "dead-but-dreaming:style";

// localStorage can be missing or full; the game then runs without keeping anything in this browser.
function attempt(action, fallback = null) {
    try {
        return action();
    } catch {
        return fallback;
    }
}

const storage = {
    get: (key) => attempt(() => localStorage.getItem(key)),
    getJson: (key) => attempt(() => JSON.parse(localStorage.getItem(key))),
    set: (key, value) => attempt(() => localStorage.setItem(key, value)),
    setJson: (key, value) => attempt(() => localStorage.setItem(key, JSON.stringify(value))),
    remove: (key) => attempt(() => localStorage.removeItem(key)),
    keys: () => attempt(() => Object.keys(localStorage), []),
};

export const readSave = (name) => storage.getJson(SAVE_PREFIX + name);
export const writeSave = (save) => storage.setJson(SAVE_PREFIX + save.player_name, save);

export function listSaves() {
    return storage.keys()
        .flatMap((key) => (key.startsWith(SAVE_PREFIX) ? [key.slice(SAVE_PREFIX.length)] : []))
        .sort();
}

function readDeletes() {
    const deletes = storage.getJson(DELETES_KEY);
    return Array.isArray(deletes) ? deletes : [];
}

// A save can have any name, "constructor" and "__proto__" included, so objects keyed by save name have no
// prototype: a name is only found there when it was put there.
function readOwners() {
    const owners = storage.getJson(OWNERS_KEY);
    return Object.assign(Object.create(null), owners && typeof owners === "object" && !Array.isArray(owners) ? owners : {});
}

function forgetSave(name) {
    storage.remove(SAVE_PREFIX + name);
    const owners = readOwners();
    delete owners[name];
    storage.setJson(OWNERS_KEY, owners);
}

export function deleteSave(name) {
    const local = readSave(name);
    forgetSave(name);
    if (local?.world_id) {
        storage.setJson(DELETES_KEY, [...readDeletes(), local.world_id]);
    }
}

export function readRecord() {
    const record = storage.getJson(RECORD_KEY);
    return record && Array.isArray(record.achievements) ? record : null;
}

export const writeRecord = (record) => storage.setJson(RECORD_KEY, record);
export const readAchievements = () => readRecord()?.achievements ?? [];

export const readStyle = () => storage.get(STYLE_KEY);
export const writeStyle = (style) => storage.set(STYLE_KEY, style);

// Merges what this browser keeps with an account's copy. post sends one request to the server's sync and
// resolves to its answer: the account's saves, deleted worlds and record. Resolves to the names of the saves this
// browser gave up: another account's, and worlds the account says were deleted.
export async function sync(account, post) {
    const owners = readOwners();
    const forgotten = new Set();
    const saves = Object.create(null);
    for (const name of listSaves()) {
        if (owners[name] && owners[name] !== account) {
            forgetSave(name);
            forgotten.add(name);
            continue;
        }
        const local = readSave(name);
        if (local) {
            saves[name] = local;
        }
    }
    const recordOwner = storage.get(RECORD_OWNER_KEY);
    if (recordOwner && recordOwner !== account) {
        storage.remove(RECORD_KEY);
    }
    const deletes = readDeletes();
    const merged = await post({ saves, deleted: deletes, record: readRecord() });
    const sent = new Set(deletes);
    storage.setJson(DELETES_KEY, readDeletes().filter((id) => !sent.has(id)));
    const deleted = new Set(merged.deleted);
    for (const name of listSaves()) {
        const local = readSave(name);
        if (local && deleted.has(local.world_id)) {
            forgetSave(name);
            forgotten.add(name);
        }
    }
    const synced = readOwners();
    for (const remote of Object.values(merged.saves)) {
        writeSave(remote);
        synced[remote.player_name] = account;
    }
    storage.setJson(OWNERS_KEY, synced);
    writeRecord(merged.record);
    storage.set(RECORD_OWNER_KEY, account);
    return forgotten;
}
