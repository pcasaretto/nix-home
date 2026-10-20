import { describe, expect, it } from 'vitest';
import { createTunerState, updateTuner } from '../../src/state/tuner';
const options = { tuning: 'standard' as const, a4: 440, selectedString: null };
const frame = (timestamp: number, frequency: number | null = 110, confidence = 0.98) => ({ sequence: timestamp + 1, timestamp, frequency, confidence, rms: frequency ? 0.1 : 0, clipping: false });
describe('tuning state', () => {
  it('rejects stale frames without reviving certainty', () => {
    const state = updateTuner(createTunerState(), frame(500), options);
    expect(updateTuner(state, frame(200, 220), options)).toBe(state);
  });
  it('uses calibrated chromatic and exact manual targets with lock hysteresis', () => {
    const manual = updateTuner(createTunerState(), frame(0, 220), { ...options, selectedString: 1 });
    expect(manual.cents).toBeCloseTo(1200);
    const chromatic = updateTuner(createTunerState(), frame(0, 442), { ...options, tuning: 'chromatic', a4: 442 });
    expect(chromatic.midi).toBe(69);
    expect(chromatic.cents).toBeCloseTo(0);
    let state = updateTuner(createTunerState(), frame(0), options);
    state = updateTuner(state, frame(260), options);
    state = updateTuner(state, frame(300, 110 * 2 ** (4 / 1200)), options);
    expect(state.locked).toBe(true);
    state = updateTuner(state, frame(330, 110 * 2 ** (6 / 1200)), options);
    expect(state.locked).toBe(false);
  });
  it('requires sustained evidence before locking and never locks silence', () => {
    let state = createTunerState();
    state = updateTuner(state, frame(0), options);
    expect(state.locked).toBe(false);
    state = updateTuner(state, frame(260), options);
    expect(state.locked).toBe(true);
    expect(state.note).toBe('A');
    state = updateTuner(state, frame(300, null), options);
    expect(state.locked).toBe(false);
    state = updateTuner(state, frame(700, null), options);
    expect(state.frequency).toBe(null);
    expect(state.phase).toBe('quiet');
  });
});
