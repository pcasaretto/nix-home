<script lang="ts">
  export let title = '';
  export let meta = '';
  export let amount = '';
  export let register = false;
  export let identity = '';
</script>
<li data-register-id={identity}><span class="row-copy" class:register-copy={register}>{#if title}<strong class:register-title={register}>{title}</strong>{/if}<small>{meta}</small></span><strong class="row-amount">{amount}</strong></li>

<style>
  li{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:12px;min-height:54px;padding:10px 0;border-bottom:1px solid var(--budget-border,#dde3dd)}
  .row-copy{min-width:0;overflow-wrap:anywhere}
  .row-copy>strong{display:block}
  small{display:block;margin:4px 0 0;color:var(--budget-secondary,#526159);font-size:.8125rem}
  .row-amount{white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums}
</style>
