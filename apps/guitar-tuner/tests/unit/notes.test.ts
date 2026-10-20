import { describe, it, expect } from 'vitest';
import { TUNINGS, frequencyForMidi, noteName, centsFromFrequency } from '../../src/dsp/notes';
describe('tuning math', () => {
  it('maps presets and calibrated MIDI notes to exact targets', () => {
    expect(TUNINGS.standard).toEqual([40,45,50,55,59,64]);
    expect(TUNINGS['drop-d']).toEqual([38,45,50,55,59,64]);
    expect(TUNINGS['half-step']).toEqual([39,44,49,54,58,63]);
    expect(TUNINGS.dadgad).toEqual([38,45,50,55,57,62]);
    expect(frequencyForMidi(69,442)).toBe(442);
    expect(noteName(60)).toBe('C4'); expect(noteName(59)).toBe('B3');
    expect(centsFromFrequency(880,440)).toBe(1200);
    expect(centsFromFrequency(220,440)).toBe(-1200);
    expect(Number.isNaN(centsFromFrequency(0,440))).toBe(true);
    expect(Number.isNaN(centsFromFrequency(Infinity,440))).toBe(true);
  });
});
