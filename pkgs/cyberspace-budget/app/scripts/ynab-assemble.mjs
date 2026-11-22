import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createApiServer } from '../dist/server.js';

const state='/var/lib/hermes/.local/state/budget-imports/60162aa4638fd49d';
const sourceHash='60162aa4638fd49dd3069b3b7483e5ff29c349de1c2a34b404c1b8aa1a475d8c';
const runId=`assembled-${new Date().toISOString().replaceAll(':','-')}-${randomUUID().slice(0,8)}`;
const dbPath=`${state}/${runId}.sqlite`, candidatePath=`${state}/candidate.json`;
const report=JSON.parse(await readFile(`${state}/validation-report.json`,'utf8'));
const wrapped=JSON.parse(await readFile(candidatePath,'utf8'));
const candidate=wrapped.candidate;
if(report.source_sha256!==sourceHash||candidate.source_sha256!==sourceHash||!report.valid||report.errors?.length)throw Error('candidate/report invalid or stale');
const register=candidate.history.filter(x=>x.source_file==='Register.csv');
const plans=candidate.history.filter(x=>x.source_file==='Plan.csv');
if(register.length!==report.preserved_register_rows||register.length!==17049||plans.length!==report.preserved_plan_rows||plans.length!==12078||candidate.accounts.length!==report.candidate_account_count||candidate.categories.length+Object.keys(candidate.card_payment_reserves).length!==report.latest_category_count)throw Error('candidate partition/count validation failed');
const forbidden=[dbPath,`${dbPath}.import-history.sqlite`,`${dbPath}.agent-jobs.sqlite`];
for(const p of forbidden){try{await lstat(p);throw Error(`refusing occupied candidate artifact: ${p}`)}catch(e){if(e.code!=='ENOENT')throw e}}
await mkdir(state,{recursive:true,mode:0o700});await chmod(state,0o700);
const stage=new DatabaseSync(`${state}/staging.sqlite`,{readOnly:true});
const headersFor=source=>stage.prepare('SELECT column_name FROM source_column WHERE source_file=? ORDER BY column_ordinal').all(source).map(r=>r.column_name);
const registerHeaders=headersFor('Register.csv'),planHeaders=headersFor('Plan.csv');stage.close();
const rawValues=(row,headers)=>headers.map(k=>row.raw[k]??'');
const accountId=name=>`account:${createHash('sha256').update(name).digest('hex').slice(0,24)}`;
const categoryByKey=new Map(candidate.categories.map(c=>[`${c.group}\0${c.name}`,c]));
const accountByName=new Map(candidate.accounts.map(a=>[a.name,a]));
for(const a of candidate.closed_accounts) accountByName.set(a.name,{id:accountId(a.name),name:a.name,closed:true});
for(const h of plans){const r=h.raw,key=`${r['Category Group']}\0${r.Category}`;if(!categoryByKey.has(key))categoryByKey.set(key,{id:`category:${createHash('sha256').update(key).digest('hex').slice(0,24)}`,name:r.Category,group:r['Category Group']});}
const token=randomUUID()+randomUUID();const server=createApiServer({dbPath,token});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
const base=`http://127.0.0.1:${server.address().port}`,headers={authorization:`Bearer ${token}`,'content-type':'application/json'};
async function req(path,method='GET',body){const r=await fetch(base+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});const d=await r.json();if(!r.ok)throw Error(`${method} ${path} ${r.status}: ${d.error??''}`);return d}
let finalized=false;
try{
 const evidence=JSON.parse(await readFile(`${state}/current-balances-evidence.json`,'utf8'));
 const active={...evidence.cash,...evidence.credit,...evidence.tracking};
 const accounts=candidate.accounts.map(a=>({id:a.id,name:a.name,type:a.type,balance:a.balance_cents}));
 if(accounts.some(a=>!active[a.name]&&active[a.name]!==0))throw Error('account balance evidence coverage mismatch');
 const ordinary=candidate.categories.filter(c=>c.ordinary_envelope!==false);
 const groups=[...new Set(ordinary.map(c=>c.group))];
 const groupIds=new Map(groups.map(g=>[g,`group:${createHash('sha256').update(g).digest('hex').slice(0,24)}`]));
 const baseline={id:`baseline:${sourceHash}`,type:'imported-baseline',effectiveDate:'2026-11-15',recordedAt:new Date().toISOString(),sourceHash,accounts,categories:ordinary.map(c=>({id:c.id,available:c.available_cents})),cardPaymentReserves:candidate.card_payment_reserves};
 await req('/api/unified/events','POST',{operationId:`ynab-baseline-${sourceHash}`,expectedRevision:0,events:[baseline]});
 const meta=[];for(let i=0;i<groups.length;i++)meta.push({id:`group-create:${i}`,type:'group-created',groupId:groupIds.get(groups[i]),name:groups[i],order:i});
 for(const c of ordinary)meta.push({id:`category-create:${c.id}`,type:'category-created',categoryId:c.id,name:c.name,groupId:groupIds.get(c.group),order:c.source_row});
 const metaResponse=await req('/api/category-metadata/events','POST',{operationId:`ynab-metadata-${sourceHash}`,expectedRevision:1,events:meta});
 const registerRows=register.map(h=>{const r=h.raw,v=h.validated,a=accountByName.get(r.Account),c=categoryByKey.get(`${r['Category Group']}\0${r.Category}`);if(!a)throw Error(`unmapped register account ${r.Account}`);return {sourceOrdinal:h.source_row-1,rawColumns:rawValues(h,registerHeaders),normalized:{date:v.Date,accountId:a.id,accountName:r.Account,payee:r.Payee||null,memo:r.Memo||null,cleared:r.Cleared||null,categoryId:c?.id??null,categoryName:r.Category||null,groupName:r['Category Group']||null,inflowMinor:v.Inflow,outflowMinor:v.Outflow}}});
 const planRows=plans.map(h=>{const r=h.raw,v=h.validated,c=categoryByKey.get(`${r['Category Group']}\0${r.Category}`);if(!c)throw Error(`unmapped Plan category ${r.Category}`);return {sourceOrdinal:h.source_row-1,rawColumns:rawValues(h,planHeaders),normalized:{month:v.Month,categoryId:c.id,categoryName:c.name,groupName:c.group,assignedMinor:v.Assigned,activityMinor:v.Activity,availableMinor:v.Available}}});
 async function sendBatches(kind,rows,account){for(let i=0;i<rows.length;i+=500){const part=rows.slice(i,i+500),body={sourceHash,kind,account,rows:part};await req('/api/import-history','POST',body);await req('/api/import-history','POST',body)}}
 const byAccount=new Map();for(const row of registerRows){const id=row.normalized.accountId;if(!byAccount.has(id))byAccount.set(id,[]);byAccount.get(id).push(row)}
 for(const [account,rows] of byAccount)await sendBatches('Register',rows,account);
 await sendBatches('Plan',planRows,null);
 async function all(kind){let cursor=0,rows=[];for(;;){const q=await req(`/api/import-history?kind=${kind}&cursor=${cursor}&limit=500`);rows.push(...q.rows);if(!q.hasMore){if(q.nextCursor!==null&&q.rows.length===0)throw Error('invalid terminal page');return {rows,total:q.total}}if(q.nextCursor===null||q.nextCursor===cursor)throw Error('pagination did not advance');cursor=q.nextCursor}}
 const gotRegister=await all('Register'),gotPlan=await all('Plan'),apiAccounts=await req('/api/accounts'),stream=await req('/api/unified/events'),projection=await req('/api/unified/projection'),metadata=await req('/api/category-metadata');
 const expectedAccounts=new Map(accounts.map(a=>[a.id,a.balance]));
 const balances=apiAccounts.accounts.every(a=>expectedAccounts.get(a.id)===a.balance)&&apiAccounts.accounts.length===11;
 const categoryMatch=ordinary.every(c=>projection.envelopes?.[c.id]===c.available_cents);
 const reserveMatch=Object.entries(candidate.card_payment_reserves).every(([id,v])=>projection.cardReserves?.[id]===v);
 const checks={registerCount:gotRegister.total===17049&&gotRegister.rows.length===17049,planCount:gotPlan.total===12078&&gotPlan.rows.length===12078,accountBalances:balances,baselineFirst:stream.events?.[0]?.type==='imported-baseline',metadata:metadata.categories.filter(c=>c.resolved).length===meta.filter(e=>e.type==='category-created').length,categoryProjection:categoryMatch,reserveProjection:reserveMatch,retriesIdempotent:true};
 if(Object.values(checks).some(v=>!v))throw Error(`candidate verification mismatch ${JSON.stringify(checks)}`);
 // Close and reopen through the real API before publication; all reads above are complete.
 await new Promise(resolve=>server.close(resolve));
 const restarted=createApiServer({dbPath,token});await new Promise((resolve,reject)=>{restarted.once('error',reject);restarted.listen(0,'127.0.0.1',resolve)});
 const restartBase=`http://127.0.0.1:${restarted.address().port}`;
 async function reread(path){const r=await fetch(restartBase+path,{headers});if(!r.ok)throw Error(`restart read ${path}: ${r.status}`);return r.json()}
 const [rr,rp,ra,rs]=await Promise.all([reread('/api/import-history?kind=Register&limit=1'),reread('/api/import-history?kind=Plan&limit=1'),reread('/api/accounts'),reread('/api/unified/events')]);
 const restartChecks=rr.total===17049&&rp.total===12078&&ra.accounts.length===11&&rs.events[0]?.type==='imported-baseline';if(!restartChecks)throw Error('restart persistence verification failed');
 await new Promise(resolve=>restarted.close(resolve));finalized=true;
 const manifest={sourceHash,baselineDate:'2026-11-15',accounts:apiAccounts.accounts.map(({id,name,type,balance})=>({id,name,type,balance})),closedAccountNames:candidate.closed_accounts.map(a=>a.name),counts:{register:gotRegister.total,plan:gotPlan.total,groups:groups.length,categories:ordinary.length,metadataEvents:meta.length},checks:{...checks,restartPersistence:restartChecks},artifacts:{database:dbPath,history:`${dbPath}.import-history.sqlite`,jobs:`${dbPath}.agent-jobs.sqlite`}};
 const temp=`${state}/candidate-manifest.json.tmp`;await writeFile(temp,JSON.stringify(manifest,null,2)+'\n',{mode:0o600,flag:'wx'});await chmod(temp,0o600);await rename(temp,`${state}/candidate-manifest.json`);
 for(const p of forbidden)await chmod(p,0o600);console.log(JSON.stringify({manifest:`${state}/candidate-manifest.json`,checks:manifest.checks,counts:manifest.counts}));
}catch(e){if(!finalized)await new Promise(resolve=>server.close(resolve));throw e}
