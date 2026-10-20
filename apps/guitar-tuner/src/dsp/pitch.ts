import { fft } from './fft-cpu';
export interface PitchResult { frequency:number|null; confidence:number; rms:number; clipping:boolean }
/** Normalized square-difference periodicity on unwindowed, DC-removed audio.
 * FFT autocorrelation is zero-padded to avoid circular wrap; earliest near-best
 * positive peak avoids choosing an integer multiple of the actual period.
 */
export function analyzePitch(samples:Float32Array,sampleRate:number,_spectrum?:Float32Array):PitchResult {
  const n=samples.length;let mean=0,clipping=false;
  for(const x of samples){mean+=x;if(Math.abs(x)>=.995)clipping=true;}mean/=n;
  const padded=new Float32Array(n*2),prefix=new Float64Array(n+1);
  for(let i=0;i<n;i++){const x=samples[i]-mean;padded[i]=x;prefix[i+1]=prefix[i]+x*x;}
  const rms=Math.sqrt(prefix[n]/n);
  const result:PitchResult={frequency:null,confidence:0,rms,clipping};
  if(!Number.isFinite(rms)||rms<.003||!Number.isFinite(sampleRate)||sampleRate<=0)return result;
  const transformed=fft(padded),power=new Float32Array(n*2);
  for(let i=0;i<power.length;i++)power[i]=transformed.real[i]**2+transformed.imag[i]**2;
  const correlation=fft(power).real;
  const minLag=Math.max(2,Math.floor(sampleRate/1200)),maxLag=Math.min(n/2-2,Math.ceil(sampleRate/55));
  const nsdf=new Float64Array(maxLag+2);
  for(let lag=0;lag<nsdf.length;lag++) {
    const energy=prefix[n-lag]+prefix[n]-prefix[lag];
    nsdf[lag]=energy>0?2*correlation[lag]/(2*n)/energy:0;
  }
  const peaks:number[]=[];
  for(let lag=minLag;lag<=maxLag;lag++) if(nsdf[lag]>nsdf[lag-1]&&nsdf[lag]>=nsdf[lag+1])peaks.push(lag);
  const best=Math.max(0,...peaks.map(lag=>nsdf[lag]));
  const lag=peaks.find(lag=>nsdf[lag]>=Math.max(.85,best*.97));
  if(lag===undefined)return result;
  const a=nsdf[lag-1],b=nsdf[lag],c=nsdf[lag+1];
  const shift=(a-c)/(2*(a-2*b+c));
  result.frequency=sampleRate/(lag+Math.max(-.5,Math.min(.5,shift)));
  result.confidence=Math.min(1,Math.max(0,b));
  return result;
}
