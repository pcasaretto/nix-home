import { spectrum as cpuSpectrum, fftPlan } from './fft-cpu';
import { createGPUFFT, type GPUFFT } from './fft-gpu';
export interface Backend {readonly name:'gpu'|'cpu';readonly reason:string;spectrum(samples:Float32Array):Promise<Float32Array>;dispose():void}
export async function createBackend(mode:'auto'|'gpu'|'cpu',size:number):Promise<Backend> {
  fftPlan(size);
  let gpu:GPUFFT|undefined,reason=mode==='cpu'?'CPU selected':'';
  let disposed=false;
  if(mode!=='cpu') {
    try {gpu=await createGPUFFT(size);reason='WebGPU initialized';}
    catch(error){reason=`CPU fallback: ${error instanceof Error?error.message:String(error)}`;}
  }
  return {
    get name(){return gpu?'gpu':'cpu';},get reason(){return reason;},
    async spectrum(samples) {
      if(disposed)throw new Error('Backend disposed');
      if(samples.length!==size)throw new Error('FFT size mismatch');
      if(gpu)try{return await gpu.spectrum(samples);}catch(error){gpu.dispose();gpu=undefined;reason=`CPU fallback: ${String(error)}`;}
      return cpuSpectrum(samples);
    },dispose(){disposed=true;gpu?.dispose();gpu=undefined;},
  };
}
