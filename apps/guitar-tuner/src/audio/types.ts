export interface AnalysisFrame {
  sequence: number;
  /** End of capture window, milliseconds on the AudioContext sample clock. */
  timestamp: number;
  sampleRate: number;
  frequency: number | null;
  confidence: number;
  rms: number;
  clipping: boolean;
  spectrum: Float32Array;
  backend: 'cpu' | 'gpu';
  reason: string;
  processingMs: number;
}
export interface CaptureBlock { sequence: number; timestamp: number; sampleRate: number; samples: Float32Array }
