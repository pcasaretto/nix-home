import { CapturePool } from './transport';
declare const currentFrame: number;
declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;
class CaptureProcessor extends AudioWorkletProcessor {
  private analysisPort: MessagePort | null = null;
  private pool = new CapturePool(1024, 3, block => {
    this.analysisPort?.postMessage(block, [block.samples.buffer]);
  });
  constructor() {
    super();
    this.port.onmessage = event => {
      if (event.data.type !== 'connect') return;
      this.analysisPort = event.data.port;
      this.analysisPort!.onmessage = message => {
        if (message.data.type === 'recycle') this.pool.recycle(message.data.samples);
      };
      this.analysisPort!.start();
    };
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    for (const output of outputs) for (const channel of output) channel.fill(0);
    const input = inputs[0]?.[0];
    if (input && this.analysisPort) this.pool.push(input, currentFrame, sampleRate);
    return true;
  }
}
registerProcessor('overtone-capture', CaptureProcessor);
