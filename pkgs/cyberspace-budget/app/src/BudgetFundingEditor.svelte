<script lang="ts">
  import {onMount} from 'svelte';
  export let categoryName: string;
  export let available: number;
  export let busy = false;
  export let phase: 'draft'|'stale'|'uncertain' = 'draft';
  export let notice = '';
  export let submittedDelta: number|undefined = undefined;
  export let editable = true;
  export let onSave: (delta:number)=>void = ()=>{};
  export let onCancel: ()=>void = ()=>{};
  export let onRetry: ()=>void = ()=>{};
  export let onRefresh: ()=>void = ()=>{};
  let raw = '';
  let returning = false;
  let amountInput: HTMLInputElement;
  const money=(minor:number)=>{const n=BigInt(minor),a=n<0n?-n:n;return `${n<0n?'-':''}${(a/100n).toLocaleString('en-US')}.${String(a%100n).padStart(2,'0')}`;};
  const parse=(value:string)=>{
    const m=value.trim().match(/^(\d{1,14})(?:[.,](\d{1,2}))?$/);if(!m)return null;
    const n=BigInt(m[1])*100n+BigInt((m[2]??'').padEnd(2,'0'));
    return n>0n&&n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):null;
  };
  $: parsed=parse(raw);
  $: delta=parsed===null?null:(returning?-parsed:parsed);
  $: effectiveDelta=phase==='uncertain'?submittedDelta??null:delta;
  $: estimated=effectiveDelta!==null&&Number.isSafeInteger(available+effectiveDelta)?available+effectiveDelta:null;
  $: belowZero=returning&&estimated!==null&&estimated<0;
  $: canSave=editable&&phase==='draft'&&!busy&&estimated!==null;
  function submit(event:SubmitEvent){event.preventDefault();if(canSave&&delta!==null)onSave(delta);}
  let form:HTMLFormElement;
  onMount(()=>{
    if(phase==='draft'&&editable)amountInput?.focus();
    const keydown=(event:KeyboardEvent)=>{if(event.key==='Escape'&&phase!=='uncertain'&&!busy){event.preventDefault();onCancel();}};
    form.addEventListener('keydown',keydown);return()=>form.removeEventListener('keydown',keydown);
  });
</script>
<form class="funding-editor" aria-label={`Adjust funding for ${categoryName}`} bind:this={form} onsubmit={submit}>
  <p class="balances">Current available: <strong>{money(available)}</strong>{#if estimated!==null&&phase==='draft'} <span>Estimated available: <strong>{money(estimated)}</strong></span>{/if}</p>
  {#if phase==='uncertain'&&submittedDelta!==undefined}
    <p class="balances">Pending adjustment: <strong>{submittedDelta>0?'+':''}{money(submittedDelta)}</strong></p>
  {:else}
    <fieldset disabled={busy||phase!=='draft'||!editable} aria-label="Funding direction">
      <label><input type="radio" name="funding-direction" bind:group={returning} value={false} /> Add to category</label>
      <label><input type="radio" name="funding-direction" bind:group={returning} value={true} /> Return to Ready to Assign</label>
    </fieldset>
    <label class="amount-label">Amount<input bind:this={amountInput} aria-label="Amount" inputmode="decimal" autocomplete="off" bind:value={raw} disabled={busy||phase!=='draft'||!editable} /></label>
  {/if}
  {#if phase==='draft'&&!editable}<p class="feedback">This category is no longer editable.</p>{/if}
  {#if phase==='draft'&&belowZero}<p class="feedback" role="status">This category will be negative.</p>{/if}
  {#if notice}<p role="status">{notice}</p>{/if}
  <div class="funding-actions">
    {#if phase!=='uncertain'}<button type="button" class="quiet" onclick={onCancel} disabled={busy}>Cancel</button>{/if}
    {#if phase==='uncertain'}<button type="button" onclick={onRetry} disabled={busy}>Retry adjustment</button>{:else if phase==='stale'}<button type="button" onclick={onRefresh} disabled={busy}>Refresh budget</button>{:else}<button type="submit" disabled={!canSave}>{busy?'Saving…':'Save adjustment'}</button>{/if}
  </div>
</form>
<style>
  .funding-editor{display:grid;gap:6px;min-width:0;padding:10px 16px 12px;background:#f3f7f3;border-bottom:1px solid #dde3dd;scroll-margin-bottom:112px}
  .funding-editor p{margin:0;font-size:13px;overflow-wrap:anywhere}
  .balances{display:flex;gap:4px 12px;flex-wrap:wrap}.balances strong{font-variant-numeric:tabular-nums}
  fieldset{display:flex;gap:2px 12px;flex-wrap:wrap;border:0;padding:0;margin:0;min-width:0}
  fieldset label{display:flex;align-items:center;gap:6px;min-height:44px;margin:0;font-size:14px}
  fieldset input[type=radio]{appearance:auto;width:18px;height:18px;min-height:0;margin:0;accent-color:#174f3b}
  .amount-label{display:grid;gap:4px;margin:0;max-width:20rem}.amount-label input{box-sizing:border-box;width:100%;min-width:0;min-height:44px;padding:8px;font-size:16px}
  .funding-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}.funding-actions button{min-height:44px}.feedback{color:#7f272b}
</style>
