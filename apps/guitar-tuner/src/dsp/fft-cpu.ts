const plans = new Map<number, {reverse:Uint32Array; cos:Float64Array; sin:Float64Array; window:Float32Array; sum:number}>();
export function fftPlan(n:number) {
  if (n < 4 || n > 65536 || (n & (n-1))) throw new RangeError('FFT size must be a power of two between 4 and 65536');
  let plan = plans.get(n);
  if (!plan) {
    const bits = Math.log2(n), reverse = new Uint32Array(n), cos = new Float64Array(n/2), sin = new Float64Array(n/2), window = new Float32Array(n);
    let sum = 0;
    for (let i=0;i<n;i++) {
      let v=i,r=0; for(let j=0;j<bits;j++) {r=(r<<1)|(v&1);v>>=1;} reverse[i]=r;
      window[i]=.5-.5*Math.cos(2*Math.PI*i/(n-1));sum+=window[i];
      if(i<n/2){cos[i]=Math.cos(-2*Math.PI*i/n);sin[i]=Math.sin(-2*Math.PI*i/n);}
    }
    plan={reverse,cos,sin,window,sum}; plans.set(n,plan);
  }
  return plan;
}
/** Forward, unnormalized complex coefficients, in natural frequency order. */
export function fft(input:Float32Array): {real:Float64Array;imag:Float64Array} {
  const n=input.length, plan=fftPlan(n), real=new Float64Array(n),imag=new Float64Array(n);
  for(let i=0;i<n;i++) real[plan.reverse[i]]=input[i];
  for(let width=2;width<=n;width*=2) {
    const half=width/2,step=n/width;
    for(let start=0;start<n;start+=width) for(let j=0;j<half;j++) {
      const a=start+j,b=a+half,c=plan.cos[j*step],s=plan.sin[j*step];
      const re=real[b]*c-imag[b]*s,im=real[b]*s+imag[b]*c;
      real[b]=real[a]-re;imag[b]=imag[a]-im;real[a]+=re;imag[a]+=im;
    }
  }
  return {real,imag};
}
/** Mean removed, symmetric Hann, one-sided amplitude; excludes Nyquist. */
export function spectrum(samples:Float32Array):Float32Array {
  const p=fftPlan(samples.length);let mean=0;
  for(const x of samples) mean+=x;mean/=samples.length;
  const windowed=new Float32Array(samples.length);
  for(let i=0;i<samples.length;i++) windowed[i]=(samples[i]-mean)*p.window[i];
  const {real,imag}=fft(windowed);
  return Float32Array.from({length:samples.length/2},(_,i)=>Math.hypot(real[i],imag[i])*(i===0?1:2)/p.sum);
}
