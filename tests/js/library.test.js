import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteSave, listSaves, readAchievements, readRecord, readSave, readStyle, sync, writeRecord, writeSave, writeStyle,
} from '../../Game_Logic/static/js/library.js';
import { DELETES_KEY, OWNERS_KEY, SAVE_PREFIX, blockStorage, emptyAccount, record, save } from './helpers.js';

const world = (letter) => letter.repeat(16);
// The account's side of a sync, answering with what the account then holds
const answer = (holds = {}) => vi.fn(async () => ({ ...emptyAccount(), ...holds }));
const sent = (post) => post.mock.calls.at(-1)[0];

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('saves', () => {
  it('keeps saves under their names and lists them in order', () => {
    writeSave(save('Hastur', 'b'));
    writeSave(save('Dagon', 'c'));
    writeSave(save('Dagon'));
    writeStyle('dagon');
    localStorage.setItem(`${SAVE_PREFIX}Broken`, '{not json');
    expect(listSaves()).toEqual(['Broken', 'Dagon', 'Hastur']);
    expect(readSave('Dagon')).toEqual(save('Dagon'));
    expect(readSave('Broken')).toBeNull();
    expect(readSave('Nobody')).toBeNull();
  });

  it('deletes a save and tells the account about its world once', async () => {
    writeSave(save('Dagon'));
    writeSave(save('Hastur', 'b'));
    localStorage.setItem(`${SAVE_PREFIX}Broken`, '{not json');
    localStorage.setItem(`${SAVE_PREFIX}Worldless`, '{"player_name": "Worldless"}');
    for (const name of ['Dagon', 'Broken', 'Worldless']) {
      deleteSave(name);
    }
    expect(listSaves()).toEqual(['Hastur']);
    const post = answer();
    await sync('pilot', post);
    expect(sent(post).deleted).toEqual([world('a')]);
    await sync('pilot', post);
    expect(sent(post).deleted).toEqual([]);
  });

  it('keeps a delete made while a sync was under way for the next one', async () => {
    writeSave(save('Dagon'));
    writeSave(save('Hastur', 'b'));
    deleteSave('Dagon');
    const slow = vi.fn(async () => {
      deleteSave('Hastur');
      return emptyAccount();
    });
    await sync('pilot', slow);
    expect(sent(slow).deleted).toEqual([world('a')]);
    const next = answer();
    await sync('pilot', next);
    expect(sent(next).deleted).toEqual([world('b')]);
  });
});

describe('the record and the style', () => {
  it('keeps the record and reads its achievements', () => {
    expect(readRecord()).toBeNull();
    expect(readAchievements()).toEqual([]);
    writeRecord(record(['cult_leader']));
    expect(readRecord()).toEqual(record(['cult_leader']));
    expect(readAchievements()).toEqual(['cult_leader']);
    writeRecord({ achievements: 'all' });
    expect(readRecord()).toBeNull();
  });

  it('keeps the chosen style', () => {
    expect(readStyle()).toBeNull();
    writeStyle('dagon');
    expect(readStyle()).toBe('dagon');
  });
});

describe('a browser that blocks storage', () => {
  it('keeps nothing and still syncs', async () => {
    blockStorage();
    writeSave(save());
    writeRecord(record(['cult_leader']));
    writeStyle('dagon');
    deleteSave('Dagon');
    expect([listSaves(), readSave('Dagon'), readRecord(), readStyle()]).toEqual([[], null, null, null]);
    const post = answer({ saves: { Hastur: save('Hastur', 'b') } });
    await sync('pilot', post);
    expect(sent(post)).toEqual({ saves: {}, deleted: [], record: null });
  });
});

describe('syncing with an account', () => {
  it('gives what was made while logged out to the next account, and keeps other accounts out', async () => {
    writeSave(save('Loose'));
    writeRecord(record(['cult_leader']));
    const theirs = answer({ saves: { Loose: save('Loose'), Theirs: save('Theirs', 'd') },
      record: record(['cult_leader', 'endless']) });
    expect(await sync('someone-else', theirs)).toEqual(new Set());
    expect(sent(theirs)).toEqual({ saves: { Loose: save('Loose') }, deleted: [], record: record(['cult_leader']) });
    expect(listSaves()).toEqual(['Loose', 'Theirs']);
    expect(readRecord()).toEqual(record(['cult_leader', 'endless']));

    writeSave(save('Mine', 'b'));
    const mine = answer({ saves: { Mine: save('Mine', 'b'), Hastur: save('Hastur', 'c') }, record: record(['goo_manager']) });
    expect(await sync('pilot', mine)).toEqual(new Set(['Loose', 'Theirs']));
    expect(sent(mine)).toEqual({ saves: { Mine: save('Mine', 'b') }, deleted: [], record: null });
    expect(listSaves()).toEqual(['Hastur', 'Mine']);
    expect(readRecord()).toEqual(record(['goo_manager']));

    await sync('pilot', mine);
    expect(sent(mine)).toEqual({ saves: { Mine: save('Mine', 'b'), Hastur: save('Hastur', 'c') }, deleted: [],
      record: record(['goo_manager']) });
  });

  it('forgets the worlds the account says were deleted, and sends only saves it can read', async () => {
    writeSave(save('Gone', 'e'));
    writeSave(save('Kept', 'b'));
    localStorage.setItem(`${SAVE_PREFIX}Unreadable`, '{');
    const post = answer({ deleted: [world('e')] });
    expect(await sync('pilot', post)).toEqual(new Set(['Gone']));
    expect(Object.keys(sent(post).saves)).toEqual(['Gone', 'Kept']);
    expect(listSaves()).toEqual(['Kept', 'Unreadable']);
  });

  it.each(['constructor', '__proto__', 'toString'])('treats a save named %s like any other', async (name) => {
    writeSave(save(name));
    const echo = vi.fn(async (body) => JSON.parse(JSON.stringify({ saves: body.saves, deleted: [], record: record() })));
    await sync('pilot', echo);
    expect(Object.keys(sent(echo).saves)).toEqual([name]);
    await sync('pilot', echo);
    expect(Object.keys(sent(echo).saves)).toEqual([name]);
    await sync('someone-else', echo);
    expect(listSaves()).toEqual([]);
  });

  it('reads around owners and deletes it cannot use', async () => {
    writeSave(save());
    localStorage.setItem(OWNERS_KEY, '["someone-else"]');
    localStorage.setItem(DELETES_KEY, '{"deleted": true}');
    const post = answer();
    await sync('pilot', post);
    expect(sent(post)).toEqual({ saves: { Dagon: save() }, deleted: [], record: null });
  });
});
