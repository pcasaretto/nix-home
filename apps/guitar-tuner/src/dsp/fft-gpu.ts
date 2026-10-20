import shader from './shaders/fft.wgsl?raw';
import { fftPlan } from './fft-cpu';
export interface GPUFFT {device:GPUDevice; spectrum(samples:Float32Array):Promise<Float32Array>;dispose():void}
/** Real GPU butterflies; CPU does mean/window/bit-reversal, never the DFT. */
export async function createGPUFFT(size:number):Promise<GPUFFT> {
  const plan=fftPlan(size);
  if(typeof navigator==='undefined'||!navigator.gpu)throw new Error('WebGPU unavailable');
  const adapter=await navigator.gpu.requestAdapter();
  if(!adapter)throw new Error('No WebGPU adapter');
  const device=await adapter.requestDevice();
  const buffers:GPUBuffer[]=[];
  let disposed=false,lost=false,busy=false;
  device.lost.then(()=>{lost=true;});
  device.addEventListener('uncapturederror',()=>{lost=true;});
  const dispose=()=>{disposed=true;for(const buffer of buffers)buffer.destroy();device.destroy();};
  try {
    if(device.limits.maxStorageBufferBindingSize<size*8)throw new Error('WebGPU storage limit');
    device.pushErrorScope('validation');
    const module=device.createShaderModule({code:shader});
    const info=await module.getCompilationInfo();
    const errors=info.messages.filter(m=>m.type==='error');
    if(errors.length)throw new Error(errors.map(m=>m.message).join('; '));
    const layout=device.createBindGroupLayout({entries:[
      {binding:0,visibility:GPUShaderStage.COMPUTE,buffer:{type:'read-only-storage'}},
      {binding:1,visibility:GPUShaderStage.COMPUTE,buffer:{type:'storage'}},
      {binding:2,visibility:GPUShaderStage.COMPUTE,buffer:{type:'uniform'}},
      {binding:3,visibility:GPUShaderStage.COMPUTE,buffer:{type:'storage'}},
    ]});
    const pipelineLayout=device.createPipelineLayout({bindGroupLayouts:[layout]});
    const stage=await device.createComputePipelineAsync({layout:pipelineLayout,compute:{module,entryPoint:'stage'}});
    const magnitude=await device.createComputePipelineAsync({layout:pipelineLayout,compute:{module,entryPoint:'magnitude'}});
    const buffer=(bytes:number,usage:number)=>{const b=device.createBuffer({size:bytes,usage});buffers.push(b);return b;};
    const a=buffer(size*8,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),b=buffer(size*8,GPUBufferUsage.STORAGE);
    const output=buffer(size*2,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC);
    const staging=buffer(size*2,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
    const groups:GPUBindGroup[]=[];
    let current=a,next=b;
    const group=(width:number)=>{
      const params=buffer(16,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
      const data=new ArrayBuffer(16),view=new DataView(data);
      view.setUint32(0,size,true);view.setUint32(4,width,true);view.setFloat32(8,2/plan.sum,true);
      device.queue.writeBuffer(params,0,data);
      return device.createBindGroup({layout,entries:[{binding:0,resource:{buffer:current}},{binding:1,resource:{buffer:next}},{binding:2,resource:{buffer:params}},{binding:3,resource:{buffer:output}}]});
    };
    for(let width=2;width<=size;width*=2){groups.push(group(width));[current,next]=[next,current];}
    const finalGroup=group(size);
    const validation=await device.popErrorScope();if(validation)throw new Error(validation.message);
    const upload=new Float32Array(size*2);
    return {device,dispose,async spectrum(samples) {
      if(disposed||lost)throw new Error('WebGPU device lost or disposed');
      if(busy)throw new Error('WebGPU analysis already in flight');
      if(samples.length!==size)throw new Error('FFT size mismatch');
      busy=true;
      try {
        let mean=0;for(const x of samples)mean+=x;mean/=size;
        for(let i=0;i<size;i++)upload[2*plan.reverse[i]]=Math.fround((samples[i]-mean)*plan.window[i]);
        device.queue.writeBuffer(a,0,upload);
        const encoder=device.createCommandEncoder();
        for(const bindGroup of groups){const pass=encoder.beginComputePass();pass.setPipeline(stage);pass.setBindGroup(0,bindGroup);pass.dispatchWorkgroups(Math.ceil(size/128));pass.end();}
        const pass=encoder.beginComputePass();pass.setPipeline(magnitude);pass.setBindGroup(0,finalGroup);pass.dispatchWorkgroups(Math.ceil(size/128));pass.end();
        encoder.copyBufferToBuffer(output,0,staging,0,size*2);device.queue.submit([encoder.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        const result=new Float32Array(staging.getMappedRange().slice(0));staging.unmap();
        if(lost||disposed)throw new Error('WebGPU device lost or disposed');
        return result;
      } finally {busy=false;}
    }};
  } catch(error){dispose();throw error;}
}
