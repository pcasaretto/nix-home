import { TUNINGS, frequencyForMidi, noteName, centsFromFrequency } from '../dsp/notes';
import type { Tuning } from './preferences';
export interface TunerOptions { tuning: Tuning; a4: number; selectedString: number | null }
export interface PitchFrame { sequence: number; timestamp: number; frequency: number | null; confidence: number; rms: number; clipping: boolean }
export interface TunerState {
  phase: 'idle' | 'listening' | 'quiet' | 'locked'; frequency: number | null; midi: number | null;
  note: string | null; cents: number | null; stringIndex: number | null; locked: boolean;
  confidence: number; sequence: number; timestamp: number; stableSince: number | null; lastSignal: number;
}
export function createTunerState(): TunerState {
  return { phase: 'idle', frequency: null, midi: null, note: null, cents: null, stringIndex: null,
    locked: false, confidence: 0, sequence: -1, timestamp: -1, stableSince: null, lastSignal: -Infinity };
}
export function updateTuner(state: TunerState, frame: PitchFrame, options: TunerOptions): TunerState {
  if (frame.sequence <= state.sequence || frame.timestamp < state.timestamp) return state;
  const valid = frame.frequency !== null && frame.frequency > 0 && Number.isFinite(frame.frequency) && frame.confidence >= 0.8 && frame.rms > 0.002;
  if (!valid) {
    const clear = frame.timestamp - state.lastSignal > 300;
    return { ...state, sequence: frame.sequence, timestamp: frame.timestamp, phase: 'quiet', locked: false, stableSince: null,
      confidence: frame.confidence, ...(clear ? { frequency: null, midi: null, note: null, cents: null, stringIndex: null } : {}) };
  }
  const frequency = frame.frequency!;
  const targets = options.tuning === 'chromatic' ? null : TUNINGS[options.tuning];
  const stringIndex = targets ? targets.reduce((best, midi, index) => Math.abs(centsFromFrequency(frequency, frequencyForMidi(midi, options.a4))) < Math.abs(centsFromFrequency(frequency, frequencyForMidi(targets[best], options.a4))) ? index : best, 0) : null;
  const chosen = targets && options.selectedString !== null ? options.selectedString : stringIndex;
  const midi = targets && chosen !== null ? targets[chosen] : Math.round(69 + 12 * Math.log2(frequency / options.a4));
  const cents = centsFromFrequency(frequency, frequencyForMidi(midi, options.a4));
  const same = state.midi === midi;
  const stableSince = Math.abs(cents) <= 3 ? (same ? state.stableSince ?? frame.timestamp : frame.timestamp) : null;
  const locked = same && state.locked && Math.abs(cents) <= 5 || stableSince !== null && frame.timestamp - stableSince >= 250;
  return { phase: locked ? 'locked' : 'listening', frequency, midi, note: noteName(midi).replace(/-?\d+$/, ''), cents, stringIndex: chosen,
    locked, confidence: frame.confidence, sequence: frame.sequence, timestamp: frame.timestamp, stableSince, lastSignal: frame.timestamp };
}
