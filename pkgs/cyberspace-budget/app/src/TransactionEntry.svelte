<script lang="ts">
import { tick, onMount, onDestroy } from 'svelte';
import { attachEntryViewport } from './entry-viewport';
export let token = '';
export let open = false;
export let initialAccountId = '';
export let accounts: {
    id: string;
    name: string;
    type: string;
    closed?: boolean;
}[] = [];
export let categories: {
    id: string;
    name: string;
    groupId?: string | null;
}[] = [];
export let groups: {
    id: string;
    name: string;
}[] = [];
export let onSave: (x: {
    type: 'cash-spend' | 'card-purchase' | 'income';
    account: string;
    category: string | null;
    amount: number;
    effectiveDate: string;
    payee?: string;
}) => Promise<void>;
export let onClose: () => void = () => { };
export let onAddAccount: () => void = () => { };
let type: 'expense' | 'income' = 'expense', account = '', category = '', payee = '', amount = '', date = localDate(), busy = false, error = '', baseline = '';
let discardOpen = false, returnFocus: HTMLElement | null = null, attemptedSave = false;
function localDate() { const d = new Date(), offset = d.getTimezoneOffset(); return new Date(d.getTime() - offset * 60000).toISOString().slice(0, 10); }
let initialized = false, opener: HTMLElement | null = null;
let amountInput: HTMLInputElement, accountInput: HTMLSelectElement, dateInput: HTMLInputElement, categoryTrigger: HTMLButtonElement, payeeTrigger: HTMLButtonElement, keepEditingButton: HTMLButtonElement;
let viewportHost: HTMLDivElement;
let mainScrollNode: HTMLElement | null = null;
let paneScrollTop = 0;
let viewportDisposer: (() => void) | null = null;
let pickerOpen = false, categorySearch = '', pickerIndex = 0, pickerInput: HTMLInputElement;
let payeeOpen = false, payeeSearch = '', payees: string[] = [], payeeLoading = false, payeeError = '', payeeInput: HTMLInputElement, lookupVersion = 0, lookupTimer: ReturnType<typeof setTimeout>, lookupController: AbortController | null = null;
function invalidatePayeeLookup() { lookupVersion++; clearTimeout(lookupTimer); lookupController?.abort(); lookupController = null; }
onDestroy(() => { invalidatePayeeLookup(); viewportDisposer?.(); viewportDisposer = null; });
async function lookupPayees(query: string) { const version = ++lookupVersion; lookupController?.abort(); const controller = new AbortController(); lookupController = controller; payeeLoading = true; payeeError = ''; try {
    const response = await fetch(`/api/payees?q=${encodeURIComponent(query)}&limit=50`, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: controller.signal });
    if (!response.ok)
        throw Error(`Payees unavailable (${response.status}).`);
    const result = await response.json();
    if (version === lookupVersion && payeeOpen && query === payeeSearch.trim())
        payees = Array.isArray(result.payees) ? result.payees.filter((name: unknown) => typeof name === 'string' && name.trim()) : [];
}
catch (e) {
    if (version === lookupVersion && payeeOpen)
        payeeError = e instanceof Error ? e.message : 'Payees unavailable.';
}
finally {
    if (version === lookupVersion)
        payeeLoading = false;
} }
function searchPayees(value: string) { invalidatePayeeLookup(); payeeSearch = value; payeeError = ''; payeeLoading = true; lookupTimer = setTimeout(() => void lookupPayees(value.trim()), 220); }
async function restorePaneScroll() { await tick(); if (mainScrollNode) mainScrollNode.scrollTop = paneScrollTop; }
function openPayeePicker() { paneScrollTop = mainScrollNode?.scrollTop ?? window.scrollY; pickerOpen = false; payeeOpen = true; payeeSearch = ''; payees = []; payeeError = ''; void lookupPayees(''); tick().then(() => payeeInput?.focus({ preventScroll: true })); }
function closePayeePicker(restoreFocus = true) { invalidatePayeeLookup(); payeeOpen = false; payeeLoading = false; if (restoreFocus)
    void restorePaneScroll().then(() => document.querySelector<HTMLElement>('.payee-picker-trigger')?.focus({ preventScroll: true })); }
function payeeKeydown(e: KeyboardEvent) { if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closePayeePicker();
    return;
} const nodes = [...document.querySelectorAll<HTMLElement>('.payee-picker button:not(:disabled),.payee-picker input:not(:disabled)')]; if (e.key === 'Tab' && nodes.length) {
    if (e.shiftKey && document.activeElement === nodes[0]) {
        e.preventDefault();
        nodes.at(-1)?.focus();
    }
    else if (!e.shiftKey && document.activeElement === nodes.at(-1)) {
        e.preventDefault();
        nodes[0].focus();
    }
    return;
} if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const choices = [...document.querySelectorAll<HTMLButtonElement>('.payee-picker .payee-choice')];
    if (choices.length) {
        e.preventDefault();
        const current = choices.findIndex(node => node === document.activeElement), next = current < 0 ? (e.key === 'ArrowDown' ? 0 : choices.length - 1) : (current + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
        choices[next].focus();
    }
}
else if (e.key === 'Enter' && e.target === payeeInput && payeeSearch.trim()) {
    e.preventDefault();
    payee = payeeSearch.trim();
    closePayeePicker();
} }
$: filteredCategories = categories.filter(c => c.name.toLocaleLowerCase().includes(categorySearch.trim().toLocaleLowerCase()));
$: groupedCategories = groups.map(g => ({ group: g, categories: filteredCategories.filter(c => c.groupId === g.id) })).filter(x => x.categories.length);
$: ungroupedCategories = filteredCategories.filter(c => !c.groupId || !groups.some(g => g.id === c.groupId));
function openPicker() { paneScrollTop = mainScrollNode?.scrollTop ?? window.scrollY; if (payeeOpen) closePayeePicker(false); pickerOpen = true; categorySearch = ''; pickerIndex = Math.max(0, filteredCategories.findIndex(c => c.id === category)); tick().then(() => pickerInput?.focus({ preventScroll: true })); }
function closePicker() { pickerOpen = false; categorySearch = ''; void restorePaneScroll().then(() => document.querySelector<HTMLElement>('.category-picker-trigger')?.focus({ preventScroll: true })); }
function chooseCategory(id: string) { category = id; pickerOpen = false; categorySearch = ''; void restorePaneScroll().then(() => document.querySelector<HTMLElement>('.category-picker-trigger')?.focus({ preventScroll: true })); }
function pickerKeydown(e: KeyboardEvent) { if (e.key === 'Escape') {
    e.preventDefault();
    closePicker();
}
else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (filteredCategories.length)
        pickerIndex = (pickerIndex + (e.key === 'ArrowDown' ? 1 : -1) + filteredCategories.length) % filteredCategories.length;
}
else if (e.key === 'Enter' && filteredCategories[pickerIndex]) {
    e.preventDefault();
    chooseCategory(filteredCategories[pickerIndex].id);
} }
onMount(() => { opener = document.activeElement instanceof HTMLElement ? document.activeElement : null; if (open && !initialized)
    initialize(); });
$: if (open && viewportHost && !viewportDisposer) viewportDisposer = attachEntryViewport(viewportHost);
$: if (!open && viewportDisposer) { viewportDisposer(); viewportDisposer = null; }
function initialize() { initialized = true; account = initialAccountId || (eligible().length === 1 ? eligible()[0].id : ''); type = 'expense'; category = ''; payee = ''; amount = ''; date = localDate(); error = ''; attemptedSave = false; discardOpen = false; baseline = snapshot(); tick().then(() => document.querySelector<HTMLInputElement>('.transaction-sheet [aria-label="Amount"]')?.focus({ preventScroll: true })); }
function eligible() { return accounts.filter(a => !a.closed && a.type !== 'tracking' && (type !== 'income' || a.type !== 'card')); }
$: if (open && !initialized)
    initialize();
function snapshot() { return JSON.stringify({ type, account, category, payee, amount, date }); }
function minorDigits(digits: string) { const n = BigInt(digits || '0'); if (n > BigInt(Number.MAX_SAFE_INTEGER)) {
    error = 'Amount is too large.';
    return;
} amount = n === 0n ? '' : `${n / 100n}.${String(n % 100n).padStart(2, '0')}`; error = ''; }
function amountBeforeInput(e: InputEvent) { if (e.inputType === 'insertText' && e.data && /^\d$/.test(e.data)) {
    e.preventDefault();
    const el = amountInput, start = el.selectionStart ?? el.value.length, end = el.selectionEnd ?? start;
    const left = el.value.slice(0, start).replace(/\D/g, ''), right = el.value.slice(end).replace(/\D/g, '');
    minorDigits(left + e.data + right);
    tick().then(() => el.setSelectionRange(el.value.length, el.value.length));
}
else if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
    e.preventDefault();
    const el = amountInput, start = el.selectionStart ?? 0, end = el.selectionEnd ?? start;
    let digits = el.value.replace(/\D/g, '');
    const before = el.value.slice(0, start).replace(/\D/g, '').length, selected = el.value.slice(start, end).replace(/\D/g, '').length;
    if (selected)
        digits = digits.slice(0, before) + digits.slice(before + selected);
    else if (e.inputType === 'deleteContentBackward' && before)
        digits = digits.slice(0, before - 1) + digits.slice(before);
    else if (e.inputType === 'deleteContentForward' && before < digits.length)
        digits = digits.slice(0, before) + digits.slice(before + 1);
    minorDigits(digits);
    tick().then(() => el.setSelectionRange(el.value.length, el.value.length));
} }
function amountInputChanged(e: Event) { const el = e.currentTarget as HTMLInputElement; if (!el.value)
    return; const raw = el.value.trim(); if (raw.startsWith('-') || !/^(?:\d+(?:[.,]\d{1,2})?)$/.test(raw)) {
    amount = raw;
    return;
} if (/[.,]/.test(raw)) {
    const [whole, fraction = ''] = raw.split(/[.,]/);
    try {
        const n = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
        minorDigits(n.toString());
    }
    catch {
        amount = raw;
    }
}
else
    minorDigits(raw); }
async function close() { if (busy || discardOpen)
    return; if (payeeOpen) {
    closePayeePicker();
    return;
} if (snapshot() !== baseline) { paneScrollTop = mainScrollNode?.scrollTop ?? 0; returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null; discardOpen = true; await tick(); keepEditingButton?.focus({ preventScroll: true }); return; } onClose(); await tick(); opener?.focus({ preventScroll: true }); }
async function keepEditing() { discardOpen = false; await restorePaneScroll(); (returnFocus?.isConnected ? returnFocus : document.querySelector<HTMLElement>('.transaction-sheet [aria-label="Amount"]'))?.focus({ preventScroll: true }); }
async function discardDraft() { if (busy) return; discardOpen = false; initialized = false; onClose(); await tick(); opener?.focus({ preventScroll: true }); }
function keydown(e: KeyboardEvent) { if (discardOpen) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void keepEditing(); } else if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === keepEditingButton ? document.querySelector<HTMLButtonElement>('.discard-draft') : keepEditingButton)?.focus({ preventScroll: true }); } return; } if (payeeOpen) {
    payeeKeydown(e);
    return;
} if (pickerOpen) {
    if (e.key === 'Escape' || e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter') {
        pickerKeydown(e);
        return;
    }
} if (e.key === 'Escape') {
    e.preventDefault();
    void close();
} if (e.key === 'Tab') {
    const n = [...document.querySelectorAll<HTMLElement>('.transaction-sheet button:not(:disabled),.transaction-sheet input:not(:disabled),.transaction-sheet select:not(:disabled)')];
    if (n.length && e.shiftKey && document.activeElement === n[0]) {
        e.preventDefault();
        n.at(-1)?.focus();
    }
    else if (n.length && !e.shiftKey && document.activeElement === n.at(-1)) {
        e.preventDefault();
        n[0].focus();
    }
} }
async function save() { error = ''; attemptedSave = true; const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/); const parsed = match ? new Date(Date.UTC(+match[1], +match[2] - 1, +match[3])) : null; let cents = 0; try {
    const [w, f = ''] = amount.split('.');
    const exact = BigInt(w) * 100n + BigInt((f + '00').slice(0, 2));
    if (exact > BigInt(Number.MAX_SAFE_INTEGER))
        throw Error();
    cents = Number(exact);
}
catch {
    error = 'Enter an amount greater than zero.';
    await focusInvalid();
    return;
} const cleanPayee = payee.trim(); if (cleanPayee.length > 500 || /[\u0000-\u001f\u007f]/.test(cleanPayee)) {
    error = 'Payee must be 500 characters or fewer and contain no control characters.';
    await focusInvalid();
    return;
} if (!/^\d+(?:\.\d{1,2})?$/.test(amount) || cents <= 0) { error = 'Enter an amount greater than zero.'; await focusInvalid(); return; }
if (!eligible().some(a => a.id === account)) { error = 'Choose an available account.'; await focusInvalid(); return; }
if (type === 'expense' && !category) { error = 'Choose a category.'; await focusInvalid(); return; }
if (!match || parsed?.toISOString().slice(0, 10) !== date) {
    error = 'Enter a valid date.';
    await focusInvalid();
    return;
} busy = true; try {
    await onSave({ type: type === 'income' ? 'income' : accounts.find(a => a.id === account)?.type === 'card' ? 'card-purchase' : 'cash-spend', account, category: type === 'expense' ? category : null, amount: cents, effectiveDate: date, ...(cleanPayee ? { payee: cleanPayee } : {}) });
    initialized = false;
    onClose();
    await tick();
    opener?.focus({ preventScroll: true });
}
catch (e) {
    error = e instanceof Error ? e.message : 'Could not save transaction.';
}
finally {
    busy = false;
} }
async function focusInvalid() { await tick(); const field = error === 'Enter an amount greater than zero.' ? amountInput : error === 'Choose an available account.' ? accountInput : error === 'Choose a category.' ? categoryTrigger : error === 'Enter a valid date.' ? dateInput : error.startsWith('Payee must be') ? payeeTrigger : null; field?.focus(); }
</script>
{#if open}<div bind:this={viewportHost} class="transaction-scrim" role="presentation" onkeydown={keydown} onclick={e=>{if(e.target===e.currentTarget)void close()}}>
<div class:payee-picker={payeeOpen} class:category-picker={pickerOpen} class="transaction-sheet" role="dialog" aria-modal="true" aria-label={discardOpen?'Discard transaction draft':payeeOpen?'Payee picker':pickerOpen?'Category picker':undefined} aria-labelledby={!payeeOpen&&!pickerOpen&&!discardOpen?'active-entry-title':undefined}>
{#if discardOpen}<header class="transaction-sheet-head"><span></span><h2>Discard draft?</h2><span></span></header><p class="discard-copy">Your transaction draft has not been saved.</p><div class="transaction-sheet-actions discard-actions"><button bind:this={keepEditingButton} class="primary" type="button" onclick={keepEditing}>Keep editing</button><button class="quiet discard-draft" type="button" onclick={discardDraft}>Discard draft</button></div>
{:else if payeeOpen}<header class="transaction-sheet-head"><button type="button" class="quiet" onclick={()=>closePayeePicker()}>Back</button><h2 id="active-entry-title">Payee</h2><span></span></header>
<label class="picker-search">Find or add a payee<span class="search-control"><input bind:this={payeeInput} aria-label="Find or add a payee" value={payeeSearch} oninput={e=>searchPayees(e.currentTarget.value)} maxlength="500"/><button type="button" class="quiet search-clear" class:search-clear-visible={!!payeeSearch} disabled={!payeeSearch} aria-label="Clear search" onclick={()=>{searchPayees('');tick().then(()=>payeeInput?.focus({preventScroll:true}));}}>×</button></span></label>
<div class="picker-status" aria-live="polite">{#if payeeLoading}<p role="status">Loading payees…</p>{:else if payeeError}<p role="alert">{payeeError}</p><button type="button" onclick={()=>void lookupPayees(payeeSearch.trim())}>Retry</button>{:else if !payees.length}<p role="status">{payeeSearch.trim()?'No matching payees. Add this name below.':'No payees yet. Enter a name to add one.'}</p>{/if}</div>
<div class="payee-results">{#each payees as name}<button type="button" class="payee-choice" onclick={()=>{payee=name;closePayeePicker();}}>{name}</button>{/each}</div>
<div class="picker-footer"><button type="button" disabled={!payeeSearch.trim()} onclick={()=>{payee=payeeSearch.trim();closePayeePicker();}}>{#if payeeSearch.trim()}{payees.some(n=>n.toLocaleLowerCase()===payeeSearch.trim().toLocaleLowerCase())?'Use':'Add'} “{payeeSearch.trim()}”{:else}Enter a payee name{/if}</button></div>
{:else if pickerOpen}<header class="transaction-sheet-head"><button type="button" class="quiet" onclick={closePicker}>Back</button><h2 id="active-entry-title">Category</h2><span></span></header>
<label class="picker-search">Search categories<span class="search-control"><input bind:this={pickerInput} aria-label="Search categories" placeholder="Search categories" bind:value={categorySearch} oninput={()=>pickerIndex=0}/><button type="button" class="quiet search-clear" class:search-clear-visible={!!categorySearch} disabled={!categorySearch} aria-label="Clear search" onclick={()=>{categorySearch='';pickerIndex=0;tick().then(()=>pickerInput?.focus({preventScroll:true}));}}>×</button></span></label>
<div class="category-results">{#if filteredCategories.length}<div role="listbox" aria-label="Categories">{#each groupedCategories as section}<h3>{section.group.name}</h3>{#each section.categories as c}<button type="button" role="option" aria-selected={category===c.id} class:highlighted={filteredCategories[pickerIndex]?.id===c.id} onclick={()=>chooseCategory(c.id)}>{c.name}{#if category===c.id}<span>Selected</span>{/if}</button>{/each}{/each}{#if ungroupedCategories.length}<h3>Categories</h3>{#each ungroupedCategories as c}<button type="button" role="option" aria-selected={category===c.id} class:highlighted={filteredCategories[pickerIndex]?.id===c.id} onclick={()=>chooseCategory(c.id)}>{c.name}{#if category===c.id}<span>Selected</span>{/if}</button>{/each}{/if}</div>{:else}<p role="status">No categories found.</p>{/if}</div>
{:else}<header class="transaction-sheet-head transaction-entry-head"><button class="quiet" type="button" aria-label="Close transaction entry" onclick={close} disabled={busy}>×</button><h2 id="active-entry-title">New transaction</h2><button class="primary save-transaction" type="button" aria-label="Save transaction" aria-busy={busy} onclick={save} disabled={busy}>{busy?'Saving…':'Save'}</button></header>
<div class="transaction-body" bind:this={mainScrollNode}>
<label class="amount-field">Amount<input bind:this={amountInput} aria-label="Amount" aria-describedby={attemptedSave&&error==='Enter an amount greater than zero.'?'amount-error':undefined} inputmode="decimal" onbeforeinput={amountBeforeInput} oninput={amountInputChanged} bind:value={amount} placeholder="0.00"/>
</label>
<fieldset class="type-toggle">
<legend>Transaction type</legend>
<label class:chosen={type==='expense'}>
<input type="radio" name="transaction-type" value="expense" checked={type==='expense'} onchange={()=>type='expense'}/>Spending</label>
<label class:chosen={type==='income'}>
<input type="radio" name="transaction-type" value="income" checked={type==='income'} onchange={()=>{type='income';if(accounts.find(a=>a.id===account)?.type==='card')account='';}}/>Income</label>
</fieldset>
<div class="transaction-fields">
<div class="payee-field">
<span>Payee</span>
{#if payee}<div class="payee-selected">
<button type="button" class="quiet" aria-label="Clear payee" onclick={()=>payee=''}>Clear</button>
</div>
{/if}<button bind:this={payeeTrigger} type="button" class="payee-picker-trigger value-row" aria-describedby={attemptedSave&&error.startsWith('Payee must be')?'payee-error':undefined} aria-haspopup="dialog" aria-expanded={payeeOpen} onclick={openPayeePicker}>{payee||'Choose payee'}<span aria-hidden="true" class="value-chevron">›</span></button>
</div>
<label>Account<select bind:this={accountInput} aria-label="Account" aria-describedby={attemptedSave&&error==='Choose an available account.'?'account-error':undefined} bind:value={account}>
<option value="">Choose account</option>
{#each eligible() as a}<option value={a.id}>{a.name}</option>
{/each}</select>
</label>
{#if type==='expense'}<div class="category-field">
<span>Category</span>
<button bind:this={categoryTrigger} type="button" class="category-picker-trigger value-row" aria-describedby={attemptedSave&&error==='Choose a category.'?'category-error':undefined} aria-haspopup="listbox" aria-expanded={pickerOpen} onclick={openPicker}>{categories.find(c=>c.id===category)?.name??'Choose category'}<span aria-hidden="true" class="value-chevron">›</span></button>
</div>{/if}<label>Date<input bind:this={dateInput} aria-label="Date" aria-describedby={attemptedSave&&error==='Enter a valid date.'?'date-error':undefined} type="date" bind:value={date}/>
</label>
</div>
{#if !eligible().length}<button onclick={onAddAccount}>Add account</button>
{/if}
{#if error}<p id={error==='Enter an amount greater than zero.'?'amount-error':error==='Choose an available account.'?'account-error':error==='Choose a category.'?'category-error':error==='Enter a valid date.'?'date-error':error.startsWith('Payee must be')?'payee-error':undefined} role="alert">{error}</p>{/if}
</div>
{/if}
</div>
</div>
{/if}
<style>
.transaction-scrim{position:fixed;
inset:0;
z-index:30;
background:#18251fc2;
display:grid;
align-items:end;
justify-items:center}
.transaction-sheet{box-sizing:border-box;width:min(100%,620px);
height:var(--entry-visual-height,100dvh);max-height:var(--entry-visual-height,100dvh);min-height:0;
overflow:auto;
background:#f6f4eb;
border-radius:24px 24px 0 0;
padding:20px 20px calc(16px + env(safe-area-inset-bottom));
display:flex;
flex-direction:column;
gap:16px}
.transaction-sheet-head{display:flex;justify-content:space-between;gap:10px}
.transaction-entry-head{align-items:center;gap:8px}
.transaction-entry-head h2{flex:1;min-width:0;margin:0;text-align:center;font-size:clamp(16px,5.5vw,20px);white-space:normal;overflow-wrap:anywhere}
.transaction-entry-head>button{box-sizing:border-box;min-width:44px;min-height:44px;padding:8px 10px}
.type-toggle{display:flex;
border:0;
padding:0;
margin:0;
gap:0;
border-radius:12px;
background:#e8e6dc}
.type-toggle legend{position:absolute;
width:1px;
height:1px;
overflow:hidden;
clip:rect(0,0,0,0)}
.type-toggle label{position:relative;
flex:1;
display:grid;
place-items:center;
min-height:48px;
border:2px solid transparent;
border-radius:12px;
font-weight:650;
cursor:pointer}
.type-toggle label.chosen{background:#fff;
color:#173f31;
box-shadow:0 1px 4px #18251f30}
.type-toggle input{position:absolute;
inset:0;
width:100%;
height:100%;
margin:0;
opacity:0;
cursor:pointer}
.type-toggle label:has(input:focus-visible){outline:3px solid #176b4c;outline-offset:2px}
.amount-field{display:grid;
text-align:center}
.amount-field input{font-size:42px;
text-align:center}
.transaction-fields label,.category-field{display:grid;
padding:10px}
.transaction-fields select,.transaction-fields input,.category-picker-trigger{min-height:48px}

@media(max-height:620px){.transaction-sheet{
gap:8px;
padding-top:10px}
.amount-field input{font-size:34px}
.transaction-fields label{padding:5px}
}

.payee-field{display:grid;
grid-template-columns:minmax(0,1fr) auto;
align-items:center;
gap:8px;
padding:10px}
.payee-field>span{grid-column:1/-1}
.payee-selected{grid-column:2;
grid-row:2}
.payee-picker-trigger{grid-column:1;
grid-row:2;
min-width:0;
min-height:48px;
white-space:normal;
overflow-wrap:anywhere;
text-align:left}
.value-row{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-height:48px;padding:10px 12px;color:var(--budget-ink,#17251e);background:var(--budget-surface,#fff);border:1px solid var(--budget-border,#dde3dd);border-radius:10px;text-align:left;white-space:normal;overflow-wrap:anywhere;font:inherit;}
.value-chevron{flex:none;color:#526159;font-size:20px;line-height:1}
.value-row:focus-visible{outline:3px solid #176b4c;outline-offset:2px}
.discard-copy{margin:auto 0;text-align:center;color:var(--budget-ink,#17251e)}
.discard-actions{display:grid;grid-template-columns:1fr;gap:8px}
.transaction-sheet .primary{color:#fff;background:#174f3b;border:1px solid #174f3b;font-weight:650}
.transaction-sheet p[role=alert]{color:var(--budget-danger,#a12d32)}

.payee-choice:focus-visible,.payee-picker-trigger:focus-visible{outline:3px solid #176b4c;
outline-offset:2px}
.transaction-scrim{inset:auto 0 auto;height:var(--entry-visual-height,100dvh);top:var(--entry-visual-top,0px);overflow:hidden;align-items:center}
.transaction-sheet{overflow:hidden;border-radius:24px;padding:16px 20px calc(12px + env(safe-area-inset-bottom));gap:8px}
.transaction-sheet.payee-picker,.transaction-sheet.category-picker{gap:0}
.transaction-sheet-head,.picker-search,.picker-status,.picker-footer{flex:none}
.transaction-body,.payee-results,.category-results{min-height:0;flex:1;overflow-y:auto;overscroll-behavior:contain}
.transaction-body{display:flex;flex-direction:column;gap:12px}
.transaction-sheet-actions,.picker-footer{margin-top:auto;background:#f6f4eb;padding-top:10px}
.picker-search{display:grid;gap:6px;padding:10px 0}
.picker-search input{min-height:52px;width:100%;font-size:16px}

.picker-status{min-height:48px;display:flex;align-items:center;gap:8px}
.picker-status p{margin:4px 0}
.payee-results button,.category-results [role=option]{display:flex;width:100%;min-width:0;min-height:52px;color:#17251e;white-space:normal;overflow-wrap:anywhere;justify-content:space-between;text-align:left;padding:12px;background:#fff;border:0;border-bottom:1px solid #dde3dd}
.category-results [role=option].highlighted,.category-results [role=option][aria-selected=true]{background:#e8e6dc;color:#173f31}
.picker-footer button{width:100%;min-height:48px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.category-results h3{font-size:13px;color:#58665e;margin:12px 4px 4px}
.search-control{display:grid;grid-template-columns:minmax(0,1fr) 44px;align-items:stretch;gap:6px}
.search-control input{min-width:0}
.search-clear{width:44px;min-height:44px;visibility:hidden}
.search-clear.search-clear-visible{visibility:visible}
@media(min-width:700px){.transaction-scrim{align-items:center}.transaction-sheet{height:min(var(--entry-visual-height,100dvh),760px);border-radius:24px}}
</style>
