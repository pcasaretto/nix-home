import { expect, it } from 'vitest';
import { loadPreferences, savePreferences } from '../../src/state/preferences';
it('normalizes corrupt preferences and survives unavailable storage', () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  expect(loadPreferences(broken)).toEqual({ version: 1, tuning: 'standard', a4: 440, mode: 'auto', deviceId: '' });
  expect(savePreferences(loadPreferences(broken), broken)).toBe(false);
  expect(loadPreferences({ getItem: () => '{bad' })).toEqual(loadPreferences(broken));
  const migrated = loadPreferences({ getItem: () => JSON.stringify({ tuning: 'drop-d', a4: 442, mode: 'cpu' }) });
  expect(migrated).toMatchObject({ version: 1, tuning: 'drop-d', a4: 442, mode: 'cpu' });
  expect(loadPreferences({ getItem: () => JSON.stringify({ a4: 999, tuning: 'alien', mode: 'alien' }) }).a4).toBe(440);
});
