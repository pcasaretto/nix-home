import { test, expect } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
let server:ViteDevServer;
if(process.env.GPU_SOFTWARE==='1') test.use({launchOptions:{executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--enable-unsafe-webgpu','--use-angle=swiftshader']}});
test.beforeAll(async()=>{server=await createServer({configFile:'./vite.config.ts',server:{host:'127.0.0.1',port:4175,strictPort:true}});server.middlewares.use('/gpu-test',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>GPU test</title>');});await server.listen();});
test.afterAll(async()=>{await server?.close();});
test('real WebGPU staged FFT matches CPU spectra and pitch, including device loss',async({page})=>{
  await page.goto('http://127.0.0.1:4175/gpu-test');
  const capability=await page.evaluate(async()=>!!(navigator.gpu&&await navigator.gpu.requestAdapter()));
  test.skip(!capability,'No WebGPU adapter on this runner; GPU parity is NOT established.');
  const result=await page.evaluate(async()=>{
    // Vite serves actual source modules; no mock GPU, no generated output.
    const { createGPUFFT }=await import(/* @vite-ignore */ '/src/dsp/fft-gpu.ts');
    const { spectrum }=await import(/* @vite-ignore */ '/src/dsp/fft-cpu.ts');
    const { analyzePitch }=await import(/* @vite-ignore */ '/src/dsp/pitch.ts');
    const { signal }=await import(/* @vite-ignore */ '/src/dsp/fixtures.ts');
    const gpu=await createGPUFFT(4096);let maxAbsolute=0,maxRelative=0,maxPitch=0;
    for(const sampleRate of [44100,48000]) for(const frequency of [73.416,82.407,110,146.832,329.628]) {
      const samples=signal({frequency,sampleRate,harmonics:[.03,1,.7,.2],noise:.002,seed:32});
      const cpu=spectrum(samples),actual=await gpu.spectrum(samples);
      for(let i=0;i<cpu.length;i++) {maxAbsolute=Math.max(maxAbsolute,Math.abs(cpu[i]-actual[i]));if(cpu[i]>.001)maxRelative=Math.max(maxRelative,Math.abs(cpu[i]-actual[i])/cpu[i]);}
      maxPitch=Math.max(maxPitch,Math.abs(analyzePitch(samples,sampleRate,cpu).frequency-analyzePitch(samples,sampleRate,actual).frequency));
    }
    gpu.device.destroy();await new Promise(resolve=>setTimeout(resolve,20));
    let lost=false;try{await gpu.spectrum(new Float32Array(4096));}catch{lost=true;}
    gpu.dispose();return {maxAbsolute,maxRelative,maxPitch,lost};
  });
  expect(result.maxAbsolute).toBeLessThan(5e-4);expect(result.maxRelative).toBeLessThan(.02);expect(result.maxPitch).toBeLessThan(.01);expect(result.lost).toBe(true);
});
