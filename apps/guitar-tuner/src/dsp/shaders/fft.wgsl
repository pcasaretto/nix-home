struct Params { size:u32, width:u32, scale:f32, pad:u32 }
@group(0) @binding(0) var<storage,read> input:array<vec2<f32>>;
@group(0) @binding(1) var<storage,read_write> output:array<vec2<f32>>;
@group(0) @binding(2) var<uniform> params:Params;
@group(0) @binding(3) var<storage,read_write> magnitudes:array<f32>;

// Each dispatch is a single radix-2 stage. Separate dispatches provide the
// global storage ordering that workgroupBarrier cannot provide across groups.
@compute @workgroup_size(64)
fn stage(@builtin(global_invocation_id) id:vec3<u32>) {
  let tid=id.x;
  if(tid>=params.size/2u){return;}
  let halfWidth=params.width/2u;
  let j=tid%halfWidth;
  let a=(tid/halfWidth)*params.width+j;
  let b=a+halfWidth;
  let angle=-6.283185307179586*f32(j)/f32(params.width);
  let w=vec2<f32>(cos(angle),sin(angle));
  let v=input[b];
  let t=vec2<f32>(v.x*w.x-v.y*w.y,v.x*w.y+v.y*w.x);
  output[a]=input[a]+t;
  output[b]=input[a]-t;
}
@compute @workgroup_size(64)
fn magnitude(@builtin(global_invocation_id) id:vec3<u32>) {
  let i=id.x;
  if(i>=params.size/2u){return;}
  magnitudes[i]=length(input[i])*params.scale*select(1.0,0.5,i==0u);
}
