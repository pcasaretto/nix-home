export type Tuning = 'standard' | 'drop-d' | 'half-step' | 'dadgad' | 'chromatic';
export type BackendMode = 'auto' | 'gpu' | 'cpu';
export interface Preferences { version: 1; tuning: Tuning; a4: number; mode: BackendMode; deviceId: string }
const defaults: Preferences = { version: 1, tuning: 'standard', a4: 440, mode: 'auto', deviceId: '' };
const key = 'overtone.preferences';
export function loadPreferences(storage?: Pick<Storage, 'getItem'>): Preferences {
  try {
    const value = JSON.parse((storage ?? localStorage).getItem(key) ?? '{}');
    return { version: 1,
      tuning: ['standard', 'drop-d', 'half-step', 'dadgad', 'chromatic'].includes(value.tuning) ? value.tuning : defaults.tuning,
      a4: Number.isFinite(value.a4) && value.a4 >= 420 && value.a4 <= 460 ? value.a4 : 440,
      mode: ['auto', 'gpu', 'cpu'].includes(value.mode) ? value.mode : 'auto',
      deviceId: typeof value.deviceId === 'string' ? value.deviceId : '' };
  } catch { return { ...defaults }; }
}
export function savePreferences(value: Preferences, storage?: Pick<Storage, 'setItem'>): boolean {
  try { (storage ?? localStorage).setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
