import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, stat, rm, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
const webRoot=resolve(process.env.BUDGET_WEB_ROOT ?? 'dist-web');
const scratch=resolve(process.env.TMPDIR ?? join(homedir(),'.cache','cyberspace-budget-tests'));
const out=resolve(process.env.UX_POLISH_ARTIFACTS ?? join(scratch,'ux-ui-refinement-baseline'));
const apiModule=resolve(process.env.BUDGET_API_MODULE ?? 'dist/server.js');
const {createApiServer: makeApi}=await import(pathToFileURL(apiModule).href);
const pw=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE ?? resolve('node_modules/playwright-core/index.mjs')).href);
const chromiumPath=process.env.CHROMIUM_PATH;
assert(chromiumPath,'Set CHROMIUM_PATH to the nix-shell Chromium executable');
await mkdir(scratch,{recursive:true,mode:0o700}); await mkdir(out,{recursive:true,mode:0o700});
const tmp=await mkdtemp(join(scratch,'ux-polish-')), token=randomUUID()+randomUUID(), db=join(tmp,'synthetic.sqlite');
const api=makeApi({dbPath:db,token,keylessPreview:true}); let web,browser; const results=[]; let writes=0;
const delayMs=Math.max(0,Math.min(5000,Number(process.env.UX_READ_DELAY_MS)||0));
const failPaths=new Set((process.env.UX_FAIL_READ_PATHS||'').split(',').map(x=>x.trim()).filter(Boolean));
const verifyRefinement=process.env.UX_VERIFY_REFINEMENT==='1';
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'};
async function listen(s){await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r)});return s.address().port}
async function post(base,path,body){const r=await fetch(base+path,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body)});const text=await r.text();assert(r.ok,`${path}: ${r.status} ${text}`);return text?JSON.parse(text):{}}
try {
 const apiPort=await listen(api), apiBase=`http://127.0.0.1:${apiPort}`;
 await post(apiBase,'/api/unified/events',{operationId:'ux-synthetic-baseline',expectedRevision:0,events:[{id:'ux-baseline',type:'imported-baseline',effectiveDate:'2026-11-01',recordedAt:'2026-11-01T00:00:00Z',sourceHash:'a'.repeat(64),accounts:[{id:'checking',name:'Everyday Checking',type:'checking',balance:250000},{id:'savings',name:'Long-Term Savings Account',type:'savings',balance:810000},{id:'card',name:'Rewards Card',type:'card',balance:0},{id:'closed',name:'Closed Old Account',type:'checking',balance:0,closed:true}],categories:[],cardPaymentReserves:{}}]});
 let meta=await (await fetch(apiBase+'/api/category-metadata',{headers:{Authorization:`Bearer ${token}`} })).json();
 const groups=12, perGroup=8, events=[]; for(let g=0;g<groups;g++){const groupId=`group-${g}`;events.push({id:`g-${g}`,type:'group-created',groupId,name:g===0?'Household & essentials':`Synthetic Group ${g+1}`,order:g});for(let c=0;c<perGroup;c++)events.push({id:`c-${g}-${c}`,type:'category-created',categoryId:`cat-${g}-${c}`,name:g===0&&c===0?'Exceptionally Long Household Category Name':`Synthetic Category ${g+1}-${c+1}`,groupId,order:c});}
 await post(apiBase,'/api/category-metadata/events',{operationId:'ux-synthetic-metadata',expectedRevision:meta.revision,events});
 const metadataRevision=meta.revision+events.length, when='2026-11-17';
 const native = [
  {id:'ux-allocate',type:'allocation',category:'cat-0-2',delta:15499},
  {id:'ux-spend-one',type:'cash-spend',account:'checking',category:'cat-0-0',amount:4325,payee:'Native synthetic market'},
  {id:'ux-spend-two',type:'cash-spend',account:'checking',category:'cat-1-1',amount:1200,payee:'Native synthetic cafe'},
  {id:'ux-income',type:'income',account:'checking',amount:10001,payee:'Native synthetic income'},
 ];
 await post(apiBase,'/api/unified/events',{operationId:'ux-synthetic-native',expectedRevision:metadataRevision,events:native.map(event=>({...event,effectiveDate:when,recordedAt:`${when}T12:00:00Z`}))});
 const sourceHash='a'.repeat(64); await post(apiBase,'/api/import-history',{sourceHash,kind:'Register',account:'checking',rows:Array.from({length:18},(_,i)=>({sourceOrdinal:i,rawColumns:[],normalized:{date:`2026-11-${String(18-i).padStart(2,'0')}`,accountId:'checking',accountName:'Everyday Checking',payee:i===0?'Imported Long-Name Synthetic Merchant':'Archived synthetic merchant '+i,memo:'',categoryId:'cat-0-0',categoryName:'Exceptionally Long Household Category Name',inflowMinor:i%3===0?1500:0,outflowMinor:i%3===1?2500:0}}))});
 web=createServer(async(req,res)=>{try{const u=new URL(req.url,'http://localhost');if(u.pathname.startsWith('/api/')){if(!['GET','HEAD','OPTIONS'].includes(req.method)){writes++;res.writeHead(405).end();return;}if(failPaths.has(u.pathname)){res.writeHead(503,{'content-type':'application/json'}).end(JSON.stringify({error:'Synthetic bounded read failure'}));return;}if(delayMs)await new Promise(r=>setTimeout(r,delayMs));const upstream=await fetch(apiBase+u.pathname+u.search,{headers:{Authorization:`Bearer ${token}`}});res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')||'application/json','cache-control':'no-store'}).end(Buffer.from(await upstream.arrayBuffer()));return;}let file=resolve(webRoot,'.'+decodeURIComponent(u.pathname));assert(file===webRoot||file.startsWith(webRoot+'/'),'web path escaped root');try{if((await stat(file)).isDirectory())file=join(file,'index.html')}catch{file=join(webRoot,'index.html')}res.writeHead(200,{'content-type':types[extname(file)]||'application/octet-stream','cache-control':'no-store'}).end(await readFile(file));}catch(e){res.writeHead(500).end(String(e));}});
 const webPort=await listen(web), origin=`http://127.0.0.1:${webPort}`;
 browser=await pw.chromium.launch({executablePath:chromiumPath,headless:true,args:['--no-sandbox']});
 const viewports=[['phone',390,844,true],['desktop',1440,1000,false]];
 if(process.env.UX_EXTENDED_MATRIX==='1')viewports.push(['small-phone',320,700,true],['large-phone',430,932,true],['tablet',768,1024,true]);
 for(const [name,width,height,mobile] of viewports){const page=await browser.newPage({viewport:{width,height},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});const errors=[];page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));await page.goto(origin,{waitUntil:'domcontentloaded'});await page.getByRole('navigation',{name:'Main navigation'}).waitFor();const shots=[];async function capture(label){assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${name}/${label}: horizontal overflow`);await page.evaluate(()=>{const b=document.createElement('div');b.id='ux-synthetic-label';b.textContent='SYNTHETIC TEST DATA — NOT A REAL BUDGET';b.style='position:fixed;pointer-events:none;z-index:999999;top:0;left:0;right:0;background:#8b1d1d;color:white;text-align:center;font:600 12px system-ui;padding:4px';document.body.append(b)});const path=join(out,`${name}-${label}.png`);await page.screenshot({path,fullPage:false});shots.push(path);await page.evaluate(()=>document.querySelector('#ux-synthetic-label')?.remove())}
 await page.getByRole('heading',{name:'Categories',exact:true}).waitFor();await capture('budget');
 if(verifyRefinement){
   const nav=page.getByRole('navigation',{name:'Main navigation'}), launcher=page.locator('.transaction-fab');
   assert.equal(await nav.locator('[aria-current="page"]').innerText(),'Budget');
   assert.equal(await launcher.evaluate(el=>getComputedStyle(el).position==='fixed'),false,`${name}: transaction launcher must stay in its toolbar`);
   if(width<=700){const box=await launcher.boundingBox();assert(box&&box.height>=44,`${name}: compact transaction launcher must remain a 44px toolbar action`)}
   const accessibility=await page.evaluate(()=>{const nav=document.querySelector('nav[aria-label="Main navigation"]'),buttons=[...nav.querySelectorAll('button')],selected=nav.querySelector('[aria-current="page"]');const rgb=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});const ratio=(a,b)=>{const l=x=>{const c=rgb(x);return .2126*c[0]+.7152*c[1]+.0722*c[2]};const x=l(a),y=l(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};return {navTargets:buttons.map(b=>{const r=b.getBoundingClientRect();return {width:Math.round(r.width),height:Math.round(r.height)}}),selectedContrast:ratio(getComputedStyle(selected).color,getComputedStyle(selected).backgroundColor),selectedLabel:selected.innerText}});
   assert(accessibility.navTargets.every(t=>t.width>=44&&t.height>=44),`${name}: navigation targets below 44px`);
   assert(accessibility.selectedContrast>=4.5,`${name}: selected navigation contrast ${accessibility.selectedContrast.toFixed(2)}:1`);
   const last=page.locator('.category-row').last();
   await page.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
   assert(await last.evaluate(row=>{const rect=row.getBoundingClientRect(), nav=document.querySelector('.shell>nav').getBoundingClientRect();return rect.bottom<=innerHeight+1&&(innerWidth>700||rect.bottom<=nav.top+1)}),`${name}: final category must clear the fixed bottom navigation`);
   await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
   await page.emulateMedia({reducedMotion:'reduce'});
   const motion=await page.evaluate(()=>getComputedStyle(document.querySelector('.transaction-fab')).transitionDuration);
   const zoom=await page.evaluate(()=>{document.documentElement.style.fontSize='200%';return {scrollWidth:document.documentElement.scrollWidth,innerWidth,bodyHeight:document.body.scrollHeight}});
   assert(zoom.scrollWidth<=zoom.innerWidth,`${name}: horizontal overflow at 200% root text size`);
   await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
   console.error(`UX access ${name}: nav targets ${JSON.stringify(accessibility.navTargets)}, selected contrast ${accessibility.selectedContrast.toFixed(2)}:1, reduced-motion transition ${motion}, 200% root text overflow ${zoom.scrollWidth<=zoom.innerWidth?'none':'present'}`);
   for(const row of await page.locator('.category-row').all())assert(await row.evaluate(el=>el.querySelector('.category-name').getBoundingClientRect().right<=el.querySelector('strong').getBoundingClientRect().left+1),`${name}: name and money overlap`);
   const search=page.getByRole('searchbox',{name:'Search categories'});if(!(await search.isVisible()))await page.getByRole('button',{name:'Search categories',exact:true}).click();const start=performance.now();
   await search.fill('Exceptionally Long');
   assert.equal(await page.locator('.category-row').count(),1);
   const filterRoundTripMs=Math.round(performance.now()-start);
   await search.fill('');
   await page.getByRole('button',{name:/Overspent \(\d+\)/}).click();
   assert.equal(await page.locator('.category-row').count(),2);
   assert.equal(await page.getByRole('button',{name:/Overspent \(\d+\)/}).count(),1);
   assert.equal(await page.getByText('Review overspending',{exact:true}).count(),0);
   await capture('overspending');
   await page.getByRole('button',{name:'All',exact:true}).click();
   assert.equal(await page.locator('.category-row').count(),groups*perGroup);
   console.error(`UX synthetic ${width}px: local search via browser driver ${filterRoundTripMs}ms`);
 }
 await page.getByRole('button',{name:'Activity',exact:true}).click();await page.getByText('Native synthetic market',{exact:true}).waitFor();if(!failPaths.has('/api/import-history'))await page.getByText('Imported Long-Name Synthetic Merchant',{exact:true}).waitFor();await capture('activity');
 await page.getByRole('button',{name:'Accounts',exact:true}).click();const detail=page.locator('.account-list').getByText('Everyday Checking',{exact:true});await detail.waitFor();await capture('accounts');await detail.click();if(!failPaths.has('/api/import-history'))await page.getByText('Imported Long-Name Synthetic Merchant',{exact:true}).waitFor();await capture('account-detail');
 const entry=page.locator('.transaction-fab');assert.equal(await entry.count(),1);await entry.click();const dialog=page.getByRole('dialog',{name:'New transaction'});await dialog.waitFor();assert.equal(await dialog.getByLabel('Account',{exact:true}).inputValue(),'checking');assert.equal(await dialog.getByRole('button',{name:'Close transaction entry',exact:true}).count(),1);const save=dialog.getByRole('button',{name:'Save transaction',exact:true}),saveBox=await save.boundingBox(),sheetBox=await dialog.locator('.transaction-sheet').boundingBox();assert(saveBox&&sheetBox&&saveBox.width<sheetBox.width/2,'Save must be compact in the header');assert.equal(await save.innerText(),'Save');assert.equal(await dialog.getByRole('button',{name:'Cancel',exact:true}).count(),0,'Transaction entry must not render a main Cancel action');await capture('entry');await dialog.getByRole('button',{name:'Close transaction entry',exact:true}).click();await dialog.waitFor({state:'hidden'});
 if(verifyRefinement){
   assert(await entry.evaluate(el=>el===document.activeElement),`${name}: close must restore launcher focus`);
   const calls=[];page.on('request',r=>calls.push(new URL(r.url()).pathname));
   await page.getByRole('button',{name:'Reports',exact:true}).click();
   await page.getByText(/Imported register history is excluded/i).first().waitFor();
   await page.getByLabel('Report start date').fill('2026-11-01');
   await page.getByLabel('Report end date').fill('2026-11-30');
   await page.getByRole('button',{name:'Run report',exact:true}).click();
   await page.getByText('55.25',{exact:true}).waitFor();
   await page.getByText('100.01',{exact:true}).waitFor();
   assert(!calls.some(path=>path.startsWith('/api/agent-jobs')||path.endsWith('/report/status')),`${name}: default report must not open assistant requests`);
   await capture('reports');
 }
 const overflow=false;
 assert.deepEqual(errors,[],`${name} browser errors`);assert.equal(writes,0,'baseline journey must not write financial data');results.push({viewport:name,width,height,horizontalOverflow:overflow,screenshots:shots,groups,categories:groups*perGroup,accounts:4,importedRows:18,pageErrors:errors.length,financialWrites:writes});await page.close();}
 console.log(JSON.stringify({fixture:'synthetic-only',webRoot,apiModule,categoryMetadataRevision:metadataRevision,nativeTransactions:native.length-1,screenshots:out,results},null,2));
}finally{await browser?.close();if(web){web.closeAllConnections?.();await new Promise(r=>web.close(r));}await new Promise(r=>api.close(r));await rm(tmp,{recursive:true,force:true});}
