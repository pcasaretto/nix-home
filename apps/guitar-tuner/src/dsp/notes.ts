export const TUNINGS = {
  standard: [40,45,50,55,59,64],
  'drop-d': [38,45,50,55,59,64],
  'half-step': [39,44,49,54,58,63],
  dadgad: [38,45,50,55,57,62],
} as const;
export function frequencyForMidi(midi: number, a4 = 440): number {
  return Number.isFinite(midi) && Number.isFinite(a4) && a4 > 0 ? a4 * 2 ** ((midi - 69) / 12) : NaN;
}
export function noteName(midi: number): string {
  const rounded = Math.round(midi);
  return ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][((rounded % 12) + 12) % 12] + String(Math.floor(rounded / 12) - 1);
}
export function centsFromFrequency(f: number, target: number): number {
  return f > 0 && target > 0 && Number.isFinite(f) && Number.isFinite(target) ? 1200 * Math.log2(f / target) : NaN;
}
