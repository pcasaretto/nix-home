import type { CaptureBlock } from './types';
/** Fixed pool: no buffer allocation during render callbacks. Exhaustion drops a whole hop. */
export class CapturePool {
  private free: Float32Array[];
  private current: Float32Array | undefined;
  private offset = 0;
  private sequence = 0;
  constructor(private hop: number, private capacity: number, private send: (block: CaptureBlock) => void) {
    this.free = Array.from({ length: capacity }, () => new Float32Array(hop));
  }
  recycle(samples: Float32Array): void {
    if (samples.length === this.hop && this.free.length < this.capacity) this.free.push(samples);
  }
  push(input: Float32Array, startFrame: number, sampleRate: number): void {
    for (let i = 0; i < input.length; i++) {
      if (this.offset === 0) this.current = this.free.pop();
      if (this.current) this.current[this.offset] = input[i];
      this.offset++;
      if (this.offset === this.hop) {
        if (this.current) this.send({ samples: this.current, sequence: this.sequence,
          timestamp: (startFrame + i + 1) / sampleRate * 1000, sampleRate });
        this.sequence++;
        this.current = undefined;
        this.offset = 0;
      }
    }
  }
}
/** Ring + two fixed analysis buffers: one active, one latest pending. */
export class LatestAnalysis {
  private ring: Float32Array;
  private active: Float32Array;
  private pending: Float32Array;
  private cursor = 0;
  private filled = 0;
  private lastSequence = -1;
  private metadata: Omit<CaptureBlock, 'samples'> | null = null;
  private busy = false;
  private stopped = false;
  constructor(private size: number, private analyze: (samples: Float32Array, metadata: Omit<CaptureBlock, 'samples'>) => Promise<void>, private onError: (error: unknown) => void = () => {}) {
    this.ring = new Float32Array(size); this.active = new Float32Array(size); this.pending = new Float32Array(size);
  }
  push(block: CaptureBlock): void {
    if (this.stopped || block.sequence <= this.lastSequence) return;
    if (block.sequence !== this.lastSequence + 1) { this.filled = 0; this.cursor = 0; this.metadata = null; }
    this.lastSequence = block.sequence;
    for (const sample of block.samples) { this.ring[this.cursor] = sample; this.cursor = (this.cursor + 1) % this.size; this.filled++; }
    if (this.filled < this.size) return;
    for (let i = 0; i < this.size; i++) this.pending[i] = this.ring[(this.cursor + i) % this.size];
    this.metadata = { sequence: block.sequence, timestamp: block.timestamp, sampleRate: block.sampleRate };
    void this.drain();
  }
  private async drain(): Promise<void> {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      while (this.metadata && !this.stopped) {
        const metadata = this.metadata; this.metadata = null;
        [this.active, this.pending] = [this.pending, this.active];
        try { await this.analyze(this.active, metadata); } catch (error) { this.onError(error); }
      }
    } finally { this.busy = false; }
  }
  dispose(): void { this.stopped = true; this.metadata = null; }
}
