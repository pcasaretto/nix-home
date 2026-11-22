import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {createApiServer} from '../dist/server.js';
import {chromium} from 'playwright-core';

const state='/var/lib/hermes/.local/state/budget-imports/60162aa4638fd49d';
const manifest=JSON.parse(await readFile(join(state,'candidate-manifest.json'),'utf8'));
const root=join(process.cwd(),'dist-web'), out=join(state,'browser-qa'); await mkdir(out,{recursive:true,mode:0o700});
const token=randomUUID()+randomUUID();
const api=createApiServer({dbPath:manifest.artifacts.database,token,keylessPreview:true});
await new Promise((r,j)=>{api.once('error',j);api.listen(0,'127.0.0.1',r)});
const apiPort=api.address().port;
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'};
const staticServer=createServer(async(req,res)=>{try{const pathname=new URL(req.url,'http://localhost').pathname;if(pathname.startsWith('/api/')){if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);return res.end();}const upstream=await fetch(`http://127.0.0.1:${apiPort}${req.url}`,{headers:{authorization:`Bearer ${token}`}});res.writeHead(upstream.status,Object.fromEntries(upstream.headers));return res.end(Buffer.from(await upstream.arrayBuffer()));}const path=pathname==='/'?join(root,'index.html'):join(root,decodeURIComponent(pathname.slice(1)));const data=await readFile(path);res.writeHead(200,{'content-type':types[extname(path)]??'application/octet-stream'});res.end(data);}catch{res.writeHead(404);res.end('not found');}});
await new Promise((r,j)=>{staticServer.once('error',j);staticServer.listen(0,'127.0.0.1',r)});
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});
const results=[];
try{
 for(const [name,width,height] of [['mobile',390,844],['desktop',1440,1000]]){
  const page=await browser.newPage({viewport:{width,height}}), errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${staticServer.address().port}`,{waitUntil:'networkidle'});
  await page.getByRole('heading',{name:'Opening your budget…'}).waitFor({timeout:20000}).catch(()=>{});
  await page.getByRole('navigation',{name:'Main navigation'}).waitFor({timeout:30000});
  const accounts=await (await page.evaluate(async()=>{const r=await fetch('/api/accounts');return r.json()})).accounts;
  const expected=manifest.accounts.slice().sort((a,b)=>a.id.localeCompare(b.id));
  const actual=accounts.slice().sort((a,b)=>a.id.localeCompare(b.id));
  if(actual.length!==11||JSON.stringify(actual.map(({id,name,type,balance})=>({id,name,type,balance})))!==JSON.stringify(expected))throw Error('Account identity/balance mismatch');
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);if(overflow)throw Error(`${name} horizontal overflow`);
  await page.screenshot({path:join(out,`${name}-budget.png`),fullPage:true});
  await page.getByRole('button',{name:'Activity'}).click();
  await page.locator('.activity-list li').first().waitFor({timeout:20000});
  if(await page.getByText('Imported transaction',{exact:true}).count())throw Error('Generic imported title remains');
  const geometry=await page.locator('.activity-list li').evaluateAll(rows=>rows.map(row=>{const copy=row.querySelector('.row-copy').getBoundingClientRect(), amount=row.querySelector('.row-amount').getBoundingClientRect();return {overlap:copy.right>amount.left+1,aligned:Math.abs(copy.top-amount.top)<2,right:amount.right};}));
  if(geometry.some(x=>x.overlap||!x.aligned)||Math.max(...geometry.map(x=>x.right))-Math.min(...geometry.map(x=>x.right))>2)throw Error('Activity amount column misaligned');
  await page.screenshot({path:join(out,`${name}-payee-activity.png`),fullPage:false});
  const initial=await page.locator('.activity-list li').count();
  const raw=await page.evaluate(async()=>{const a=await fetch('/api/accounts').then(r=>r.json());const account=a.accounts.find(x=>!x.closed&&x.type!=='tracking');const h=await fetch(`/api/import-history?kind=Register&account=${encodeURIComponent(account.id)}&limit=5`).then(r=>r.json());return {account,rows:h.rows};});
  if(raw.rows.length!==5||raw.rows.some(r=>r.normalized.accountId!==raw.account.id))throw Error('Register sample/account-filter mismatch');
  await page.getByRole('button',{name:'Accounts'}).click();await page.getByText('C6',{exact:true}).waitFor({timeout:15000});
  await page.getByRole('button',{name:'Budget'}).click();await page.getByRole('button',{name:'Reports'}).click();
  await page.getByRole('heading',{name:'Imported plan history'}).waitFor({timeout:20000});
  const month=page.getByLabel('Imported plan month');await month.fill('2026-11');await page.getByRole('button',{name:'Load month'}).click();
  await page.getByText('Groceries',{exact:false}).first().waitFor({timeout:20000});
  const reportRows=await page.locator('[aria-label="Imported plan history"] tbody tr').count();
  await page.screenshot({path:join(out,`${name}-history-reports.png`),fullPage:true});
  if(errors.length)throw Error(`${name} browser errors: ${errors.join('; ')}`);
  results.push({viewport:name,accounts:actual.length,registerRows:17049,filteredSample:raw.rows.length,visibleActivityRows:initial,novemberPlanRows:reportRows,horizontalOverflow:overflow,consoleErrors:errors.length});await page.close();
 }
 console.log(JSON.stringify({results,screenshots:out}));
}finally{await browser.close();await new Promise(r=>staticServer.close(r));await new Promise(r=>api.close(r));}
