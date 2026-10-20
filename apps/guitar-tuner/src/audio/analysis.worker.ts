import { createBackend } from '../dsp/backend';
import { analyzePitch } from '../dsp/pitch';
import { LatestAnalysis } from './transport';
import type { AnalysisFrame, CaptureBlock } from './types';
const scope = self as unknown as { onmessage: ((event: MessageEvent) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void };
let backend: Awaited<ReturnType<typeof createBackend>> | null = null;
let queue: LatestAnalysis | null = null;
let port: MessagePort | null = null;
let generation = 0;
scope.onmessage = async event => {
  if (event.data.type !== 'init') return;
  const ownGeneration = ++generation;
  queue?.dispose(); backend?.dispose(); port?.close();
  port = event.data.port;
  const capturePort = port!;
  try {
    const created = await createBackend(event.data.mode, 4096);
    if (ownGeneration !== generation) { created.dispose(); return; }
    backend = created;
    queue = new LatestAnalysis(4096, async (samples, metadata) => {
      const start = performance.now();
      const spectrum = await created.spectrum(samples);
      const pitch = analyzePitch(samples, metadata.sampleRate, spectrum);
      if (ownGeneration !== generation) return;
      const frame: AnalysisFrame = { ...metadata, ...pitch, spectrum: spectrum.slice(), backend: created.name,
        reason: created.reason, processingMs: performance.now() - start };
      scope.postMessage({ type: 'frame', frame }, [frame.spectrum.buffer]);
    }, error => scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : 'Audio analysis failed.' }));
    capturePort.onmessage = (message: MessageEvent<CaptureBlock>) => {
      const block = message.data;
      queue!.push(block);
      capturePort.postMessage({ type: 'recycle', samples: block.samples }, [block.samples.buffer]);
    };
    capturePort.start();
    scope.postMessage({ type: 'ready', reason: created.reason });
  } catch (error) {
    if (ownGeneration === generation) scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : 'Unable to initialize analysis.' });
  }
};
