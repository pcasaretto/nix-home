<script lang="ts">
  import {onMount,tick} from 'svelte';
  import BudgetFundingEditor from './BudgetFundingEditor.svelte';
  import { fundingHeadroom, type UnifiedProjection } from './unified-ledger';
  import type { CategoryMetadataView } from './unified-client';
  export let projection: UnifiedProjection | null = null;
  export let metadata: CategoryMetadataView | null = null;
  export let onAssign: (category: string) => void;
  export let onAdjust: (category: string) => void = onAssign;
  export let fundingEdit: {category:string;busy:boolean;phase:'draft'|'stale'|'uncertain';notice:string;delta?:number}|null = null;
  export let onSaveFunding: (delta:number)=>void = ()=>{};
  export let onCancelFunding: ()=>void = ()=>{};
  export let onRetryFunding: ()=>void = ()=>{};
  export let onRefreshFunding: ()=>void = ()=>{};
  export let onManage: () => void;
  export let onAddAccount: () => void;
  export let accountCount: number | null = null;
  type BudgetViewState = { query: string; filter: 'all' | 'overspent'; collapsedGroupIds: string[] };
  export let viewState: BudgetViewState = { query: '', filter: 'all', collapsedGroupIds: [] };
  export let onViewStateChange: ((state: BudgetViewState) => void) | undefined = undefined;
  const amount = (minor: number | bigint) => {
    const n = BigInt(minor), a = n < 0n ? -n : n;
    return `${n < 0n ? '-' : ''}${(a / 100n).toLocaleString('en-US')}.${String(a % 100n).padStart(2, '0')}`;
  };
  let searchInput: HTMLInputElement;
  let editOpener: HTMLButtonElement | null = null;
  let wasEditing = false;
  let narrowScreen = false;
  let monthlyColumn: 'assigned' | 'activity' = 'assigned';
  let summaryExpanded = false;
  let searchExpanded = viewState.query.trim().length > 0;
  onMount(() => {
    if (!window.matchMedia) return;
    const media = window.matchMedia('(max-width: 999px)');
    const update = () => { narrowScreen = media.matches; };
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  });
  function toggleSearch(){
    searchExpanded=!searchExpanded;
    if(searchExpanded)void tick().then(()=>searchInput?.focus({preventScroll:true}));
  }
  function openAdjust(category:string,opener:HTMLButtonElement){
    if(fundingEdit)return;
    editOpener=opener;
    onAdjust(category);
  }
  function restoreAfterFunding(edit:typeof fundingEdit){
    const closed=wasEditing&&!edit;
    wasEditing=!!edit;
    if(!closed)return;
    const opener=editOpener;editOpener=null;
    void tick().then(()=>{
      if(fundingEdit)return;
      if(opener?.isConnected&&!opener.disabled)opener.focus({preventScroll:true});
      else searchInput?.focus({preventScroll:true});
    });
  }
  $: restoreAfterFunding(fundingEdit);
  let query = viewState.query;
  let filter: 'all' | 'overspent' = viewState.filter;
  let collapsed = new Set(viewState.collapsedGroupIds);
  const emitState = () => { const next = { query, filter, collapsedGroupIds: [...collapsed] }; viewState = next; onViewStateChange?.(next); };
  const toggleGroup = (id: string) => { const next = new Set(collapsed); next.has(id) ? next.delete(id) : next.add(id); collapsed = next; emitState(); };
  const setQuery = (value: string) => { query = value; emitState(); };
  const setFilter = (value: 'all' | 'overspent') => { filter = value; emitState(); };
  $: byId = new Map((metadata?.categories ?? []).map(item => [item.id, item]));
  $: categories = [...(metadata?.categories ?? []).filter(item => !item.archived).map(item => ({ id:item.id, name:item.resolved?item.name:'Needs category', available:projection?.envelopes[item.id]??0, groupId:item.groupId, resolved:item.resolved })), ...Object.keys(projection?.envelopes ?? {}).filter(id=>!byId.has(id)).map(id=>({id,name:'Needs category',available:projection?.envelopes[id]??0,groupId:null,resolved:false}))];
  $: editItem = fundingEdit ? categories.find(item=>item.id===fundingEdit.category) ?? (byId.get(fundingEdit.category) ? {id:fundingEdit.category,name:byId.get(fundingEdit.category)!.name,available:projection?.envelopes[fundingEdit.category]??0,groupId:byId.get(fundingEdit.category)!.groupId,resolved:false} : {id:fundingEdit.category,name:'Archived category',available:projection?.envelopes[fundingEdit.category]??0,groupId:null,resolved:false}) : null;
  $: groups = (metadata?.groups ?? []).map(group=>({...group,categories:categories.filter(item=>item.groupId===group.id)})).filter(group=>group.categories.length);
  $: ungrouped = categories.filter(item=>!item.groupId);
  $: overspent = categories.filter(item=>item.available < 0);
  $: if (overspent.length === 0 && filter === 'overspent') { filter = 'all'; emitState(); }
  $: normalizedQuery = query.trim().toLocaleLowerCase();
  $: matches = (item: typeof categories[number]) => !normalizedQuery || item.name.toLocaleLowerCase().includes(normalizedQuery) || (metadata?.groups ?? []).find(group=>group.id===item.groupId)?.name.toLocaleLowerCase().includes(normalizedQuery);
  $: groupAvailable = (items: typeof categories) => items.reduce((sum,item)=>sum+BigInt(item.available),0n);
  $: periodValue = (id:string, key:'assigned'|'activity'):number|null => {
    const month=projection?.budgetMonth;
    if(!month)return null;
    const category=month.categories[id];
    return category ? category[key] : month.defaultKnown ? 0 : null;
  };
  $: groupPeriod = (items:typeof categories,key:'assigned'|'activity'):bigint|null => {
    let sum=0n;
    for(const item of items){const value=periodValue(item.id,key);if(value===null)return null;sum+=BigInt(value);}
    return sum;
  };
  $: monthLabel = projection?.budgetMonth ? new Date(`${projection.budgetMonth.month}-01T00:00:00Z`).toLocaleDateString('en-US',{month:'long',year:'numeric',timeZone:'UTC'}) : null;
  $: mobileMonthLabel = projection?.budgetMonth ? new Date(`${projection.budgetMonth.month}-01T00:00:00Z`).toLocaleDateString('en-US',{month:'short',year:'numeric',timeZone:'UTC'}) : null;
  $: visibleGroups = groups.map(group=>({...group,categories:group.categories.filter(item=>(matches(item)||item.id===fundingEdit?.category)&&(filter==='all'||item.available<0||item.id===fundingEdit?.category)),fullAvailable:groupAvailable(group.categories),fullAssigned:groupPeriod(group.categories,'assigned'),fullActivity:groupPeriod(group.categories,'activity')})).filter(group=>group.categories.length);
  $: visibleUngrouped = ungrouped.filter(item=>(matches(item)||item.id===fundingEdit?.category)&&(filter==='all'||item.available<0||item.id===fundingEdit?.category));
  $: noResults = normalizedQuery.length>0 && visibleGroups.length===0 && visibleUngrouped.length===0;
  $: categoryRowLabel = (item: typeof categories[number]) => item.available < 0 ? `Overspent by ${amount(-item.available)}` : item.available > 0 ? `Positive balance ${amount(item.available)}` : 'Zero balance 0.00';
  $: periodDisplay = (value:number|null|bigint) => value===null ? '—' : amount(value);
  $: periodLabel = (key:'assigned'|'activity') => monthLabel ? `${key==='assigned'?'Assigned':'Activity'} for ${monthLabel}` : `${key==='assigned'?'Assigned':'Activity'} unavailable; no budget month data`;
  $: categoryButtonLabel = (item:typeof categories[number]) => `${item.resolved?'Adjust funding for ':''}${item.name}, Assigned ${periodDisplay(periodValue(item.id,'assigned'))}, Activity ${periodDisplay(periodValue(item.id,'activity'))}, ${categoryRowLabel(item)}`;
  $: headroom = projection && Number.isSafeInteger(projection.totalBudgetAssets) ? fundingHeadroom(projection) : null;
  $: positiveBalances = projection ? Object.values(projection.envelopes).reduce((sum,value)=>sum+(value>0?BigInt(value):0n),0n) : null;
  $: overspendingShortfall = projection ? Object.values(projection.envelopes).reduce((sum,value)=>sum+(value<0?-BigInt(value):0n),0n) : null;
  $: cardReserveTotal = projection?.cardReserves && Object.keys(projection.cardReserves).length ? Object.values(projection.cardReserves).reduce((sum,value)=>sum+BigInt(value),0n) : null;
  $: expanded = (id:string, items:typeof categories) => normalizedQuery.length>0||filter==='overspent'||!collapsed.has(id)||items.some(item=>item.id===fundingEdit?.category);
  $: forcedOpen = normalizedQuery.length>0||filter==='overspent';
</script>
{#if accountCount !== 0}<section class="budget-summary" aria-label="Current budget summary">
  <button class="funding-action" aria-label="Assign money" onclick={() => onAssign('')} disabled={!!fundingEdit}><span class="ready-summary"><span>Current budget</span><strong>{headroom === null ? 'Unavailable' : headroom < 0n ? 'Funding shortfall' : 'Ready to assign'}{#if headroom !== null}<b>{amount(headroom)}</b>{/if}</strong></span><span class="funding-action-label">Assign money</span><span class="funding-chevron" aria-hidden="true">›</span></button>
</section>{/if}
{#if accountCount === 0 && !fundingEdit}
  <section class="budget-empty"><h2>Add your first account</h2><p>Your account balances make a budget possible.</p><button onclick={onAddAccount}>Add account</button></section>
{:else if categories.length === 0 && !fundingEdit}
  <section class="budget-empty"><h2>Give your money a job</h2><p>Create categories to organize your budget.</p><button class="quiet" onclick={onManage}>Set up categories</button></section>
{:else}
  <div class="budget-layout">
  <section aria-labelledby="category-heading" class="category-list">
    <header><div><h2 id="category-heading">Categories</h2><span class="period-label">Tap a category to adjust funding</span></div><button class="quiet" onclick={onManage}>Manage categories</button></header>
    <div class="worksheet-controls"><div class="search-control" class:search-open={searchExpanded}><button class="search-toggle" aria-expanded={searchExpanded} aria-controls="category-search" aria-label={searchExpanded?'Close category search':'Search categories'} onclick={toggleSearch}>{searchExpanded?'Close search':'Search'}</button><label for="category-search">Search categories<input id="category-search" type="search" aria-label="Search categories" bind:this={searchInput} value={query} oninput={event=>setQuery(event.currentTarget.value)} /></label>{#if query}<button class="quiet clear-search" aria-label="Clear category search" onclick={()=>setQuery('')}>Clear</button>{/if}</div><div class="filter-control" aria-label="Category filter"><button aria-pressed={filter==='all'} onclick={()=>setFilter('all')}>All</button>{#if overspent.length}<button aria-pressed={filter==='overspent'} onclick={()=>setFilter(filter==='overspent'?'all':'overspent')}>Overspent <span>({overspent.length})</span></button>{/if}</div></div>
    <div class="mobile-column-toolbar"><span>Month</span><select class="mobile-column-select" aria-label="Monthly column" bind:value={monthlyColumn}><option value="assigned">Assigned</option><option value="activity">Activity</option></select>{#if mobileMonthLabel}<span class="mobile-month">{mobileMonthLabel}</span>{/if}</div>
    <div class="category-columns"><span>Category</span><span class="monthly-heading"><span class="desktop-heading">Assigned{#if monthLabel}<small>{monthLabel}</small>{/if}</span></span><span class="activity-heading">Activity</span><span>Available<small>Now</small></span></div>
    {#if normalizedQuery || filter==='overspent'}<p class="subtotal-note">Group totals include every category in the group, including filtered-out categories.</p>{/if}
    {#snippet categoryRow(item: typeof categories[number])}<button class="category-row" onclick={event => item.resolved&&openAdjust(item.id,event.currentTarget)} aria-expanded={item.resolved?fundingEdit?.category===item.id:undefined} aria-label={categoryButtonLabel(item)} disabled={!item.resolved||!!fundingEdit}><span class="category-name">{item.name}</span><span class="metric assigned-value" class:mobile-hidden={monthlyColumn!=='assigned'}><strong aria-label={`${periodLabel('assigned')}: ${periodDisplay(periodValue(item.id,'assigned'))}`}>{periodDisplay(periodValue(item.id,'assigned'))}</strong></span><span class="metric activity-value" class:mobile-hidden={monthlyColumn!=='activity'}><strong aria-label={`${periodLabel('activity')}: ${periodDisplay(periodValue(item.id,'activity'))}`}>{periodDisplay(periodValue(item.id,'activity'))}</strong></span><span class="metric available-value"><strong class:positive={item.available>0} class:negative={item.available<0} class:zero={item.available===0} aria-label={categoryRowLabel(item)}>{amount(item.available)}</strong></span></button>{#if fundingEdit?.category===item.id}<BudgetFundingEditor categoryName={item.name} available={item.available} busy={fundingEdit.busy} phase={fundingEdit.phase} notice={fundingEdit.notice} submittedDelta={fundingEdit.delta} editable={item.resolved} onSave={onSaveFunding} onCancel={onCancelFunding} onRetry={onRetryFunding} onRefresh={onRefreshFunding}/>{/if}{/snippet}
    {#each visibleGroups as group (group.id)}<section class="category-group-wrap">{#if forcedOpen}<div class="category-group static-group"><span aria-hidden="true"></span><span class="group-name">{group.name}</span><strong class:mobile-hidden={monthlyColumn!=='assigned'} aria-label={`Full group assigned ${periodDisplay(group.fullAssigned)}`}>{periodDisplay(group.fullAssigned)}</strong><strong class:mobile-hidden={monthlyColumn!=='activity'} aria-label={`Full group activity ${periodDisplay(group.fullActivity)}`}>{periodDisplay(group.fullActivity)}</strong><strong aria-label={`Full group available ${amount(group.fullAvailable)}`}>{amount(group.fullAvailable)}</strong></div>{:else}<button class="category-group" aria-expanded={expanded(group.id,group.categories)} aria-label={`${expanded(group.id,group.categories)?'Collapse':'Expand'} ${group.name}`} onclick={() => toggleGroup(group.id)}><span class="chevron" aria-hidden="true">{expanded(group.id,group.categories)?'⌄':'›'}</span><span class="group-name">{group.name}</span><strong class:mobile-hidden={monthlyColumn!=='assigned'} aria-label={`Full group assigned ${periodDisplay(group.fullAssigned)}`}>{periodDisplay(group.fullAssigned)}</strong><strong class:mobile-hidden={monthlyColumn!=='activity'} aria-label={`Full group activity ${periodDisplay(group.fullActivity)}`}>{periodDisplay(group.fullActivity)}</strong><strong aria-label={`Full group available ${amount(group.fullAvailable)}`}>{amount(group.fullAvailable)}</strong></button>{/if}{#if expanded(group.id,group.categories)}{#each group.categories as item (item.id)}{@render categoryRow(item)}{/each}{/if}</section>{/each}
    {#if visibleUngrouped.length}<section class="category-group-wrap">{#if forcedOpen}<div class="category-group static-group"><span aria-hidden="true"></span><span class="group-name">Other</span><strong class:mobile-hidden={monthlyColumn!=='assigned'} aria-label={`Full group assigned ${periodDisplay(groupPeriod(ungrouped,'assigned'))}`}>{periodDisplay(groupPeriod(ungrouped,'assigned'))}</strong><strong class:mobile-hidden={monthlyColumn!=='activity'} aria-label={`Full group activity ${periodDisplay(groupPeriod(ungrouped,'activity'))}`}>{periodDisplay(groupPeriod(ungrouped,'activity'))}</strong><strong aria-label={`Full group available ${amount(groupAvailable(ungrouped))}`}>{amount(groupAvailable(ungrouped))}</strong></div>{:else}<button class="category-group" aria-expanded={expanded('__other__',visibleUngrouped)} aria-label={`${expanded('__other__',visibleUngrouped)?'Collapse':'Expand'} Other`} onclick={() => toggleGroup('__other__')}><span class="chevron" aria-hidden="true">{expanded('__other__',visibleUngrouped)?'⌄':'›'}</span><span class="group-name">Other</span><strong class:mobile-hidden={monthlyColumn!=='assigned'} aria-label={`Full group assigned ${periodDisplay(groupPeriod(ungrouped,'assigned'))}`}>{periodDisplay(groupPeriod(ungrouped,'assigned'))}</strong><strong class:mobile-hidden={monthlyColumn!=='activity'} aria-label={`Full group activity ${periodDisplay(groupPeriod(ungrouped,'activity'))}`}>{periodDisplay(groupPeriod(ungrouped,'activity'))}</strong><strong aria-label={`Full group available ${amount(groupAvailable(ungrouped))}`}>{amount(groupAvailable(ungrouped))}</strong></button>{/if}{#if expanded('__other__',visibleUngrouped)}{#each visibleUngrouped as item (item.id)}{@render categoryRow(item)}{/each}{/if}</section>{/if}
    {#if noResults}<p role="status" class="no-results">No categories match your search.</p>{/if}
    {#if fundingEdit && editItem && !categories.some(item=>item.id===fundingEdit?.category)}<BudgetFundingEditor categoryName={editItem.name} available={editItem.available} busy={fundingEdit.busy} phase={fundingEdit.phase} notice={fundingEdit.notice} submittedDelta={fundingEdit.delta} editable={false} onSave={onSaveFunding} onCancel={onCancelFunding} onRetry={onRetryFunding} onRefresh={onRefreshFunding}/>{/if}
  </section>
  {#if projection}<section class="context-summary"><button class="context-summary-toggle" aria-expanded={!narrowScreen||summaryExpanded} aria-controls="budget-context-summary" onclick={()=>summaryExpanded=!summaryExpanded}>Budget summary</button><div id="budget-context-summary" class="context-summary-content" hidden={narrowScreen&&!summaryExpanded} role="region" aria-label="Budget summary"><h2>Budget summary</h2><dl><div><dt>Positive category balances</dt><dd>{amount(positiveBalances ?? 0n)}</dd></div><div><dt>Category overspending shortfall</dt><dd>{amount(overspendingShortfall ?? 0n)}</dd></div>{#if cardReserveTotal !== null}<div><dt>Card payment reserves</dt><dd>{amount(cardReserveTotal)}</dd></div>{/if}</dl><p>Positive balances exclude categories at or below zero. Overspending is separate from Ready to assign.</p></div></section>{/if}
  </div>
{/if}
<style>
.budget-summary{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0 12px;border-bottom:1px solid #DDE3DD;margin:0 0 12px}.funding-action{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:44px;padding:0;background:transparent;color:#17251E;border:0;border-radius:0;text-align:left}.funding-action:hover{background:transparent}.ready-summary{display:grid;gap:2px}.ready-summary>span,.category-columns,.period-label{font-size:12px;color:#526159}.ready-summary strong{display:flex;gap:8px;align-items:baseline;font-size:14px;font-weight:500}.ready-summary b{font-size:21px;line-height:26px;font-variant-numeric:tabular-nums}.funding-action-label{margin-left:auto;background:#174F3B;color:#fff;border-radius:8px;padding:11px 17px;font-weight:650}.funding-chevron{display:none}.budget-layout{display:grid;grid-template-columns:minmax(0,1fr);gap:20px}.category-list{min-width:0;margin:0}.category-list>header{display:flex;align-items:center;justify-content:space-between;padding:0 8px 6px}.category-list h2,.budget-empty h2,.context-summary h2{font-size:16px;margin:0}.period-label{display:block;margin-top:2px}.category-list .quiet{min-height:40px;padding:6px 9px}.category-columns,.category-row{display:grid;grid-template-columns:minmax(0,1fr) repeat(3,minmax(82px,1fr));align-items:center;gap:8px}.category-columns{padding:5px 10px;background:#f6f4ed}.category-columns>span:not(:first-child){text-align:right}.category-columns small{display:block;font-size:10px;font-weight:400}.category-group{position:relative;display:grid;grid-template-columns:minmax(0,1fr) repeat(3,minmax(82px,1fr));align-items:center;gap:8px;width:100%;min-height:42px;text-align:left;background:#f6f4ed;color:#17251E;border:0;border-radius:0;padding:5px 10px 5px 32px;font:inherit;font-weight:650}.category-group .chevron{position:absolute;left:8px;top:50%;transform:translateY(-50%);font-size:19px;line-height:1;width:18px;text-align:center}.category-group>strong,.category-columns>span:not(:first-child){text-align:right}.category-group .group-name,.category-row .category-name{min-width:0}.static-group{cursor:default}.static-group>span[aria-hidden="true"]{display:none}.category-row{width:100%;min-height:44px;text-align:left;background:#fff;color:#17251E;border:0;border-top:1px solid #DDE3DD;border-radius:0;padding:5px 10px;font:inherit;font-weight:450}.category-row:hover{background:#f8faf8}.category-row .category-name{max-width:32ch;line-height:1.25;overflow-wrap:anywhere}.category-row .metric{display:grid;justify-items:end;min-width:0}.category-row strong,.category-group strong{justify-self:end;text-align:right;font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap}.category-row strong{border-radius:999px;padding:4px 8px;min-width:68px}.category-row strong.positive{background:#e7f3e5;color:#225b32}.category-row strong.negative{background:#fbe4e1;color:#8a292d}.category-row strong.zero{background:#eeede7;color:#54564f}.category-row:focus-visible,.category-group:focus-visible{position:relative;z-index:1;outline:3px solid #235C42;outline-offset:-3px}.budget-empty{padding:24px 16px;border-top:1px solid #DDE3DD}.budget-empty p{margin-bottom:18px}.worksheet-controls{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:8px;padding:0 8px 8px}.search-control{display:flex;align-items:end;gap:6px;min-width:0}.search-control label{display:grid;flex:1;min-width:0;gap:3px;font-size:12px;color:#526159}.worksheet-controls input{box-sizing:border-box;width:100%;min-height:40px;border:1px solid #DDE3DD;border-radius:6px;padding:7px 9px;font:inherit}.filter-control{display:flex;gap:4px;flex-wrap:wrap}.filter-control button{min-height:40px;padding:6px 9px;border:1px solid #DDE3DD;border-radius:6px;background:#fff;color:#17251E}.filter-control button[aria-pressed="true"]{background:#E9F1EB;border-color:#174F3B}.clear-search{flex:none;min-height:40px}.mobile-column-toolbar{display:none}.subtotal-note,.no-results{padding:4px 10px;color:#526159;font-size:12px}.no-results{margin:0}.context-summary{align-self:start;padding:12px;background:#f7f8f5;border:1px solid #e3e8e1;border-radius:8px}.context-summary h2{margin-bottom:10px}.context-summary dl{display:grid;gap:9px;margin:0}.context-summary dl>div{display:flex;justify-content:space-between;gap:12px}.context-summary dt,.context-summary p{color:#526159;font-size:12px}.context-summary dd{margin:0;font-size:13px;font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap}.context-summary p{margin:10px 0 0}.category-row[aria-expanded="true"]{background:#e9f1eb;color:#173b2f;opacity:1}.context-summary-toggle{display:none}@media(min-width:1000px){.budget-layout{grid-template-columns:minmax(0,1fr) minmax(230px,280px);align-items:start}.category-list>header{padding-inline:0}.category-columns,.category-group,.category-row{padding-inline:10px}.category-list{max-width:900px}}@media(max-width:999px){.context-summary{padding:0;border:0;background:transparent}.context-summary-toggle{display:block;width:100%;min-height:44px;padding:8px 12px;text-align:left;background:#f7f8f5;border:1px solid #e3e8e1;border-radius:8px;color:#17251e;font:inherit;font-weight:650}.context-summary-content{margin-top:8px}}.search-toggle,.mobile-column-select,.mobile-month{display:none}@media(max-width:600px){.budget-summary{gap:8px;padding:7px 0 9px;margin-bottom:8px}.funding-action{min-height:44px;padding:6px 8px;background:#174F3B;color:#fff;border-radius:8px}.funding-action:hover{background:#174F3B}.funding-action .ready-summary>span{display:none}.funding-action .ready-summary strong{font-size:14px;color:#fff}.funding-action .ready-summary b{font-size:18px;line-height:22px;color:#fff}.funding-action-label{display:none}.funding-chevron{display:block;font-size:25px;line-height:1;font-weight:400}.ready-summary>span{display:none}.ready-summary strong{font-size:14px}.ready-summary b{font-size:18px;line-height:22px}.category-list>header{padding:0 4px 5px}.period-label{display:none}.category-list .quiet{min-height:44px}.worksheet-controls{grid-template-columns:minmax(0,1fr);align-items:stretch;gap:6px;padding:0 4px 6px}.search-control{display:flex;align-items:center;width:100%;min-width:0}.search-control label{display:none}.search-control.search-open{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"input input" "clear close";align-items:center;gap:6px}.search-control.search-open label{display:grid;grid-area:input;min-width:0}.search-control.search-open .clear-search{grid-area:clear;justify-self:start}.search-control.search-open .search-toggle{grid-area:close;justify-self:end}.search-toggle{display:block;flex:none;min-height:44px;padding:6px 10px;border:1px solid #DDE3DD;border-radius:6px;background:#fff;color:#17251E;font:inherit}.filter-control{justify-content:flex-start;flex-wrap:nowrap}.filter-control button{min-height:44px}.mobile-column-toolbar{display:flex;align-items:center;gap:8px;min-height:44px;padding:0 8px;color:#526159;font-size:12px}.mobile-column-toolbar .mobile-column-select{display:block;flex:0 0 136px;width:136px;box-sizing:border-box;min-height:44px;margin:0;padding:4px 22px 4px 7px;font:inherit;font-size:14px;color:#17251E;background:#fff;border:1px solid #9aa79f;border-radius:5px}.mobile-column-toolbar .mobile-month{display:block;white-space:nowrap}.category-columns{grid-template-columns:minmax(0,1fr) 80px;gap:8px;padding:5px 8px}.category-columns .monthly-heading,.category-columns .activity-heading{display:none}.category-columns>span:not(:first-child){font-size:14px}.category-columns small{font-size:14px;line-height:1.2}.category-row{grid-template-columns:minmax(0,1fr) 80px 80px;gap:8px;min-height:44px;padding:6px 8px}.category-row .category-name{max-width:none;line-height:1.3}.category-row .metric{min-width:0;justify-items:end;align-content:center}.category-row .metric strong{min-width:0;max-width:100%;padding:0;font-size:13px;line-height:1.2;white-space:nowrap;overflow-wrap:normal}.category-row .available-value strong{border-radius:999px}.mobile-hidden{display:none!important}.category-group{grid-template-columns:minmax(0,1fr) 80px 80px;gap:8px;padding:6px 8px;min-height:44px}.category-group .group-name{grid-column:auto;padding-left:24px}.category-group>strong{min-width:0;font-size:13px;line-height:1.2;white-space:nowrap;overflow-wrap:normal}.category-group .chevron{left:7px}}
.category-row .category-name,.category-group .group-name{overflow-wrap:normal;word-break:normal}
</style>
