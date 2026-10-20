import { it, expect } from 'vitest';
import { fft, spectrum } from '../../src/dsp/fft-cpu';
import { signal } from '../../src/dsp/fixtures';
it('matches direct complex DFT for impulse, DC and arbitrary input without mutation', () => {
  for (const input of [new Float32Array([1,0,0,0,0,0,0,0]),new Float32Array(8).fill(2),new Float32Array([.2,.8,-.3,.1,.4,-.7,.9,-.1])]) {
    const copy = input.slice(); const result = fft(input);
    for (let k=0;k<input.length;k++) {
      let re=0,im=0;
      for (let j=0;j<input.length;j++) { re+= input[j]*Math.cos(-2*Math.PI*j*k/input.length); im+=input[j]*Math.sin(-2*Math.PI*j*k/input.length); }
      expect(result.real[k]).toBeCloseTo(re,5); expect(result.imag[k]).toBeCloseTo(im,5);
    }
    expect(input).toEqual(copy);
  }
  expect(() => fft(new Float32Array(7))).toThrow();
});
it('removes DC and Hann-normalizes a bin-centred sine to its amplitude', () => {
  const input = signal({frequency:48000*40/4096,sampleRate:48000,amplitude:.4});
  const shifted = input.map(x=>x+0.3); const result=spectrum(shifted);
  expect(result.length).toBe(2048); expect(result[40]).toBeCloseTo(.4,4);
  expect(Math.max(...spectrum(new Float32Array(4096).fill(.7)))).toBe(0);
  expect(input).toEqual(signal({frequency:48000*40/4096,sampleRate:48000,amplitude:.4}));
});
