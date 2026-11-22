<script lang="ts">
 import {loadReport} from './unified-client';
 import ImportedPlanHistory from './ImportedPlanHistory.svelte';
 export let token='';
 export let accounts:{id:string;name:string}[]=[];
 export let categories:{id:string;name:string}[]=[];
 export let onOpenAssistant:(()=>void)|undefined=undefined;
 export let assistantAvailable=false;
 let mode:'spending'|'history'|'assistant'='spending';
 let startDate=new Date().toISOString().slice(0,10),endDate=new Date().toISOString().slice(0,10),groupBy:'category'|'month'='category',resultGroupBy:'category'|'month'='category',account='',category='';
 let report:any=null,error='',busy=false,details='';
 const money=(n:number)=>{const value=BigInt(n),absolute=value<0n?-value:value;return `${value<0n?'−':''}${absolute/100n}.${String(absolute%100n).padStart(2,'0')}`;};
 const accountName=(id:string)=>accounts.find(x=>x.id===id)?.name??'Unknown account';
 const categoryName=(id:string|null)=>id===null||id==='Uncategorized'?'Uncategorized':categories.find(x=>x.id===id)?.name??'Unknown category';
 async function run(){busy=true;error='';report=null;details='';const requestedGroupBy=groupBy;try{const result=await loadReport(token,{startDate,endDate,groupBy:requestedGroupBy,...(account?{account}:{}),...(category?{category}:{})});report=result;resultGroupBy=requestedGroupBy;}catch(e){error=e instanceof Error?e.message:'Could not load spending report.';}finally{busy=false;}}
 function openAssistant(){onOpenAssistant?.();}
</script>
<section aria-label="Reports">
 <nav aria-label="Report modes"><button class:active={mode==='spending'} onclick={()=>mode='spending'}>Spending</button><button class:active={mode==='history'} onclick={()=>mode='history'}>Imported budget history</button>{#if onOpenAssistant || assistantAvailable}<button class:active={mode==='assistant'} onclick={()=>{mode='assistant';openAssistant();}}>Ask assistant</button>{/if}</nav>
 {#if mode==='spending'}
 <h2>Spending</h2>
 <p>Spending recorded in this app. Imported register history is excluded. Card payments are transfers, not expenses.</p>
 <div class="filters"><label>Report start date<input aria-label="Report start date" type="date" bind:value={startDate}/></label><label>Report end date<input aria-label="Report end date" type="date" bind:value={endDate}/></label>
 <label>Account<select aria-label="Account" bind:value={account}><option value="">All accounts</option>{#each accounts as item (item.id)}<option value={item.id}>{item.name}</option>{/each}</select></label>
 <label>Category<select aria-label="Category" bind:value={category}><option value="">All categories</option>{#each categories as item (item.id)}<option value={item.id}>{item.name}</option>{/each}</select></label>
 <label>Report grouping<select aria-label="Report grouping" bind:value={groupBy}><option value="category">Category</option><option value="month">Month</option></select></label><button onclick={run} disabled={busy}>Run report</button></div>
 {#if busy}<p role="status">Loading spending report…</p>{/if}
 {#if error}<p role="alert">{error}{#if /report exceeds 500 transactions/i.test(error)} Try a narrower date range or fewer filters.{/if}</p>{/if}
 {#if report}
 <div class="totals"><div><h2>Expenses</h2><strong>{money(report.expenseMinor)}</strong></div><div><h2>Income</h2><strong>{money(report.incomeMinor)}</strong></div><p>Spending recorded in this app; imported register history is excluded.</p></div>
 <h2>Breakdown</h2>{#if report.groups?.length}<ul>{#each report.groups as group (group.key)}<li><span>{resultGroupBy==='category'?categoryName(group.key):group.key}</span><strong>{money(group.amount)}</strong><button class="quiet" aria-label="Show transactions for {resultGroupBy==='category'?categoryName(group.key):group.key}" onclick={()=>details=details===group.key?'':group.key}>Transactions ({group.transactionIds.length})</button>{#if details===group.key}<ul>{#each report.transactions.filter((t:any)=>t.group===group.key) as transaction (transaction.id)}<li><span>{transaction.date} · {categoryName(transaction.category)} · {accountName(transaction.account)}</span><strong>{money(transaction.amount)}</strong></li>{/each}</ul>{/if}</li>{/each}</ul>{:else}<p>No spending results for these dates and filters.</p>{/if}
 {/if}
 {:else if mode==='history'}<h2>Imported budget history</h2><ImportedPlanHistory {token}/>
 {:else}<h2>Ask assistant</h2>{#if assistantAvailable}<slot name="assistant"/>{:else}<p>Assistant reporting is an optional, separate view. Opening reports does not contact a provider.</p>{/if}{/if}
</section>
<style>section{max-width:1000px;margin:auto;padding:20px}nav,.filters{display:flex;flex-wrap:wrap;gap:12px;align-items:end}nav{margin-bottom:20px}button,select,input{min-height:44px}button{cursor:pointer}.active{font-weight:700}label{display:grid;gap:6px}.totals{display:flex;flex-wrap:wrap;gap:24px;align-items:center;margin:20px 0;padding:16px;background:#fff;border:1px solid #dde3dd;border-radius:12px}.totals h2{font-size:1rem}.totals strong,li strong{font-variant-numeric:tabular-nums}ul{list-style:none;padding:0}li{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:12px;border-bottom:1px solid #dde3dd}li>span{flex:1;min-width:180px}li ul{flex-basis:100%}@media(max-width:600px){.filters label{width:100%}.filters input,.filters select{width:100%}}</style>
