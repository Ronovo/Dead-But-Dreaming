import { vi } from 'vitest';

export const SAVE_PREFIX = 'dead-but-dreaming:save:';
export const RECORD_KEY = 'dead-but-dreaming:record';
export const STYLE_KEY = 'dead-but-dreaming:style';
export const OWNERS_KEY = 'dead-but-dreaming:save-owners';
export const DELETES_KEY = 'dead-but-dreaming:pending-deletes';

export const save = (name = 'Dagon', world = 'a') => ({ player_name: name, world_id: world.repeat(16), signature: 'signed' });
// Signed by the server over its contents, so two records with the same contents share a signature
export const record = (achievements = []) => ({ achievements, devours: [], names: [], signature: `signed ${achievements.join()}` });
// What an account that holds nothing answers a sync with
export const emptyAccount = () => ({ saves: {}, deleted: [], record: record() });

export function blockStorage() {
  vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
}
