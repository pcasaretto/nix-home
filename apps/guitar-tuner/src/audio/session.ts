import captureUrl from './capture.worklet.ts?worker&url';
import type { AnalysisFrame } from './types';
export class AudioSession {
  private generation = 0;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private capture: AudioWorkletNode | null = null;
  private worker: Worker | null = null;
  private channel: MessageChannel | null = null;
  constructor(private onFrame: (frame: AnalysisFrame) => void, private onStatus: (status: string, message?: string) => void) {}
  async start(options: { mode: 'auto' | 'gpu' | 'cpu'; deviceId?: string }): Promise<void> {
    this.stop();
    const generation = this.generation;
    this.onStatus('requesting', 'Allow microphone access to start tuning.');
    try {
      const context = new AudioContext();
      this.context = context;
      // Resume immediately in the gesture, not after the permission promise.
      // Attach rejection handling now so a pending permission cannot cause an unhandled rejection.
      const resumed = context.resume().then(() => null, error => error);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false, ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}) } });
      if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      const resumeError = await resumed;
      if (generation !== this.generation) return;
      if (resumeError) throw resumeError;
      this.onStatus('initializing', 'Preparing audio analysis…');
      await context.audioWorklet.addModule(captureUrl);
      if (generation !== this.generation) return;
      const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
      this.worker = worker;
      const capture = new AudioWorkletNode(context, 'overtone-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1 });
      this.capture = capture;
      const channel = new MessageChannel(); this.channel = channel;
      let sequence = -1;
      let timestamp = -1;
      worker.onmessage = event => {
        if (generation !== this.generation) return;
        if (event.data.type === 'frame') {
          const frame: AnalysisFrame = event.data.frame;
          if (frame.sequence <= sequence || frame.timestamp < timestamp) return;
          sequence = frame.sequence; timestamp = frame.timestamp;
          this.onFrame(frame);
        } else if (event.data.type === 'ready') this.onStatus('listening', event.data.reason);
        else if (event.data.type === 'error') { this.stop(); this.onStatus('error', event.data.message); }
      };
      worker.onerror = event => {
        if (generation !== this.generation) return;
        this.stop(); this.onStatus('error', event.message || 'Audio analysis failed. Try again.');
      };
      worker.postMessage({ type: 'init', mode: options.mode, sampleRate: context.sampleRate, port: channel.port1 }, [channel.port1]);
      capture.port.postMessage({ type: 'connect', port: channel.port2 }, [channel.port2]);
      const source = context.createMediaStreamSource(stream); this.source = source;
      source.connect(capture); capture.connect(context.destination);
    } catch (error) {
      if (generation !== this.generation) return;
      this.stop();
      const name = error instanceof Error ? error.name : '';
      this.onStatus(name === 'NotAllowedError' ? 'denied' : 'error', error instanceof Error ? error.message : 'Could not start microphone.');
    }
  }
  stop(): void {
    this.generation++;
    this.source?.disconnect(); this.source = null;
    this.capture?.disconnect(); this.capture?.port.close(); this.capture = null;
    this.channel?.port1.close(); this.channel?.port2.close(); this.channel = null;
    this.worker?.terminate(); this.worker = null;
    this.stream?.getTracks().forEach(track => track.stop()); this.stream = null;
    if (this.context) { this.context.onstatechange = null; void this.context.close().catch(() => {}); this.context = null; }
    this.onStatus('idle');
  }
}
