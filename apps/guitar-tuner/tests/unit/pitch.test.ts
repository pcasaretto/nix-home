import { it, expect } from 'vitest';
import { analyzePitch } from '../../src/dsp/pitch';
import { signal } from '../../src/dsp/fixtures';
import { TUNINGS, frequencyForMidi, centsFromFrequency } from '../../src/dsp/notes';
import { spectrum } from '../../src/dsp/fft-cpu';
it('rejects silence, DC, white noise, nonfinite and ambiguous mixtures; reports clipping', () => {
  for(const sampleRate of [44100,48000]) {
    for(const samples of [new Float32Array(4096),new Float32Array(4096).fill(.2),new Float32Array(4096).fill(NaN),signal({frequency:0,sampleRate,noise:.3,seed:902}),signal({frequency:110,secondFrequency:147,sampleRate}),signal({frequency:82.4,secondFrequency:123.7,sampleRate})]) {
      const result=analyzePitch(samples,sampleRate);
      expect(result.frequency,JSON.stringify(result)).toBeNull();expect(result.confidence).toBeLessThan(.85);
    }
    expect(analyzePitch(signal({frequency:110,sampleRate,amplitude:3,clip:true}),sampleRate).clipping).toBe(true);
    const noisy=analyzePitch(signal({frequency:73.416,sampleRate,harmonics:[.05,1,.7],noise:.035,seed:23}),sampleRate);
    expect(noisy.frequency).not.toBeNull();expect(Math.abs(centsFromFrequency(noisy.frequency!,73.416))).toBeLessThan(3);
  }
});
it('resolves clean and weak fundamentals across every tuning and both sample rates without octaves', () => {
  const errors:number[]=[];const times:number[]=[];
  for(const sampleRate of [44100,48000]) for(const midi of new Set(Object.values(TUNINGS).flat())) for(const cents of [-31,0,27]) for(const harmonics of [[1],[1,.6,.3,.2],[.025,1,.7,.3],[0,1,.7,.3]]) {
    const frequency=frequencyForMidi(midi)*2**(cents/1200);
    const samples=signal({frequency,sampleRate,harmonics,amplitude:.35,decay:2,offset:2048});
    const start=performance.now();const result=analyzePitch(samples,sampleRate,spectrum(samples));times.push(performance.now()-start);
    expect(result.frequency,JSON.stringify({sampleRate,midi,cents,harmonics,result})).not.toBeNull();
    const error=Math.abs(centsFromFrequency(result.frequency!,frequency));errors.push(error);
    expect(error).toBeLessThan(3); expect(result.confidence).toBeGreaterThan(.85);
  }
  errors.sort((a,b)=>a-b);times.sort((a,b)=>a-b);
  expect(errors[Math.floor(errors.length*.5)]).toBeLessThan(1);
  console.log('DSP_BENCHMARK',JSON.stringify({frames:errors.length,medianCents:errors[Math.floor(errors.length*.5)],p95Cents:errors[Math.floor(errors.length*.95)],maxCents:errors.at(-1),p50Ms:times[Math.floor(times.length*.5)],p95Ms:times[Math.floor(times.length*.95)]}));
});
