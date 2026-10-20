import { afterEach, it, expect, vi } from 'vitest';
import { createBackend } from '../../src/dsp/backend';
import { spectrum } from '../../src/dsp/fft-cpu';
import { signal } from '../../src/dsp/fixtures';
afterEach(()=>vi.unstubAllGlobals());
it('uses real CPU spectrum explicitly and rejects size mismatches',async()=>{
  const backend=await createBackend('cpu',4096); const samples=signal({frequency:110,sampleRate:48000});
  expect(backend.name).toBe('cpu');expect(await backend.spectrum(samples)).toEqual(spectrum(samples));
  await expect(backend.spectrum(new Float32Array(8))).rejects.toThrow('size');
  backend.dispose();await expect(backend.spectrum(samples)).rejects.toThrow('disposed');
});
it('falls back with a reason when WebGPU is absent or adapter unavailable',async()=>{
  for(const navigator of [{},{gpu:{requestAdapter:async()=>null}},{gpu:{requestAdapter:async()=>{throw new Error('permission denied')}}}]) {
    vi.stubGlobal('navigator',navigator);
    const backend=await createBackend('gpu',4096);
    expect(backend.name).toBe('cpu');expect(backend.reason).toMatch(/WebGPU|adapter|permission denied/);
    expect((await backend.spectrum(new Float32Array(4096))).every(x=>x===0)).toBe(true);backend.dispose();
  }
});
