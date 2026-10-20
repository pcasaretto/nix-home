import { it, expect } from 'vitest';
import { signal } from '../../src/dsp/fixtures';
it('synthesizes deterministic signals, harmonics, decay, noise, clipping and mixtures', () => {
  for (const sampleRate of [44100,48000]) {
    const options = {frequency:110, sampleRate, size:4096, noise:0.03, seed:42, harmonics:[0.03,1,0.6], decay:3};
    const a = signal(options);
    expect(a).toEqual(signal(options)); expect(a.length).toBe(4096);
    expect(signal({frequency:0, sampleRate, size:16})).toEqual(new Float32Array(16));
    const sine = signal({frequency:sampleRate/4,sampleRate,size:8,amplitude:1});
    expect(sine[1]).toBeCloseTo(1); expect(sine[3]).toBeCloseTo(-1);
    expect(Math.max(...signal({frequency:110,sampleRate,size:4096,amplitude:3,clip:true}))).toBe(1);
    const mix = signal({frequency:110,secondFrequency:147,sampleRate,size:4096});
    expect(mix).not.toEqual(signal({frequency:110,sampleRate,size:4096}));
  }
});
