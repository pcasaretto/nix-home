export interface SignalOptions {
  frequency: number; sampleRate: number; size?: number; amplitude?: number;
  harmonics?: readonly number[]; noise?: number; seed?: number; decay?: number;
  secondFrequency?: number; clip?: boolean; offset?: number;
}
/** Deterministic synthetic fixtures; never represented as recorded guitar audio. */
export function signal({frequency, sampleRate, size = 4096, amplitude = 0.5,
  harmonics = [1], noise = 0, seed = 1, decay = 0, secondFrequency = 0,
  clip = false, offset = 0}: SignalOptions): Float32Array {
  let state = seed >>> 0;
  return Float32Array.from({length:size}, (_,i) => {
    const t = (i + offset) / sampleRate;
    let value = 0;
    for (let h = 0; h < harmonics.length; h++) value += harmonics[h] * Math.sin(2 * Math.PI * frequency * (h+1) * t);
    value *= amplitude * Math.exp(-decay*t);
    if (secondFrequency) value += amplitude * Math.sin(2 * Math.PI * secondFrequency * t);
    state = (Math.imul(state,1664525) + 1013904223) >>> 0;
    value += noise * (state / 2147483648 - 1);
    return clip ? Math.max(-1, Math.min(1,value)) : value;
  });
}
