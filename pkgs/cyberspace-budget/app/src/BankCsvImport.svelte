<script lang="ts">
  import { applyBankCsv, BankCsvHttpError, previewBankCsv, type BankAccount, type BankCategory, type BankCsvDecision, type BankCsvMapping, type BankCsvPreview } from './bank-csv-client';
  export let token: string;
  export let account: BankAccount;
  export let currentRevision: number;
  export let localMode = false;
  export let categories: BankCategory[] = [];
  export let onApplied: (result: unknown) => void | Promise<void>;

  let file: File | null = null;
  let csv = '';
  let headers: string[] = [];
  let dateColumn = '', descriptionColumn = '', referenceColumn = '';
  let amountMode: 'signed' | 'split' = 'signed', amountColumn = '', debitColumn = '', creditColumn = '';
  let delimiter: ',' | ';' = ',';
  let preview: BankCsvPreview | null = null;
  let decisions: Record<number, BankCsvDecision> = {};
  let error = '', busy = false, frozenBody = '', frozenAccountId = '', frozenToken = '', uncertain = false;
  $: validCategories = categories.filter((category) => !category.archived && category.resolved);
  $: ready = !!preview && preview.accountId === account.id && preview.sourceRevision === currentRevision && preview.rows.length > 0 && preview.rows.every((row) => !row.issues.length && !!row.candidate && !!decisions[row.sourceRow] && (decisions[row.sourceRow].action !== 'cash-spend' || validCategories.some((c) => c.id === (decisions[row.sourceRow] as Extract<BankCsvDecision, {action:'cash-spend'}>).category)) && (decisions[row.sourceRow].action !== 'match-existing' || row.matchCandidates.some((c) => c.eventId === (decisions[row.sourceRow] as Extract<BankCsvDecision, {action:'match-existing'}>).candidateId)));
  $: if (preview && !uncertain && (preview.accountId !== account.id || preview.sourceRevision !== currentRevision)) invalidate();
  $: applyDisabled = localMode || busy || uncertain || !ready;
  function invalidate() { preview = null; decisions = {}; frozenBody = ''; frozenAccountId = ''; frozenToken = ''; uncertain = false; error = ''; }
  async function fileBytes(source: File): Promise<Uint8Array> {
    if (typeof source.arrayBuffer === 'function') return new Uint8Array(await source.arrayBuffer());
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error ?? Error('Could not read CSV file.'));
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(new TextEncoder().encode(reader.result));
        else if (reader.result instanceof ArrayBuffer) resolve(new Uint8Array(reader.result));
        else reject(Error('Could not read CSV file.'));
      };
      reader.readAsArrayBuffer(source);
    });
  }
  function mapping(): BankCsvMapping {
    const base = { date: dateColumn, description: descriptionColumn, ...(referenceColumn ? { reference: referenceColumn } : {}), dateFormat: 'YYYY-MM-DD' as const, decimalMark: '.' as const, delimiter, zeroAmount: 'review' as const, missingAmount: 'review' as const };
    return amountMode === 'signed' ? { ...base, amount: amountColumn, positiveMeans: 'inflow' } : { ...base, debit: debitColumn, credit: creditColumn };
  }
  function headerFields(line: string, separator: string): string[] {
    const fields: string[] = []; let field = '', quoted = false;
    for (let index = 0; index < line.length; index++) {
      const char = line[index];
      if (char === '"' && quoted && line[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') quoted = !quoted;
      else if (char === separator && !quoted) { fields.push(field.trim()); field = ''; }
      else field += char;
    }
    fields.push(field.trim()); return fields.filter(Boolean);
  }
  function updateDelimiter(event: Event) {
    delimiter = (event.currentTarget as HTMLSelectElement).value as ',' | ';'; edit();
    if (!csv) return;
    headers = headerFields(csv.split(/\r\n|\n|\r/, 1)[0], delimiter);
    dateColumn = headers.includes('Date') ? 'Date' : headers[0] ?? '';
    descriptionColumn = headers.includes('Description') ? 'Description' : headers[1] ?? '';
    referenceColumn = headers.includes('Reference') ? 'Reference' : '';
    amountColumn = headers.includes('Amount') ? 'Amount' : headers[3] ?? '';
    debitColumn = headers.includes('Debit') ? 'Debit' : '';
    creditColumn = headers.includes('Credit') ? 'Credit' : '';
    amountMode = debitColumn && creditColumn ? 'split' : 'signed';
  }
  async function fileChanged(event: Event) {
    invalidate(); file = (event.currentTarget as HTMLInputElement).files?.[0] ?? null; csv = ''; headers = [];
    if (!file) return;
    if (file.size > 1_000_000) { error = 'CSV exceeds upload limit (1 MB).'; return; }
    try {
      const bytes = await fileBytes(file);
      csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (csv.charCodeAt(0) === 0xfeff) csv = csv.slice(1);
      const first = csv.split(/\r\n|\n|\r/, 1)[0];
      headers = headerFields(first, delimiter);
      dateColumn = headers.includes('Date') ? 'Date' : headers[0] ?? '';
      descriptionColumn = headers.includes('Description') ? 'Description' : headers[1] ?? '';
      referenceColumn = headers.includes('Reference') ? 'Reference' : '';
      amountColumn = headers.includes('Amount') ? 'Amount' : headers[3] ?? '';
      debitColumn = headers.includes('Debit') ? 'Debit' : '';
      creditColumn = headers.includes('Credit') ? 'Credit' : '';
      amountMode = debitColumn && creditColumn ? 'split' : 'signed';
    } catch { error = 'CSV must be valid UTF-8.'; }
  }
  async function readForPreview() {
    if (!file || file.size > 1_000_000) throw Error('Choose a CSV file no larger than 1 MB.');
    const bytes = await fileBytes(file);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  }
  async function doPreview() {
    if (localMode || !token || !account || account.closed || !['checking','savings'].includes(account.type)) return;
    invalidate(); busy = true;
    try { csv = await readForPreview(); preview = await previewBankCsv(token, account.id, { csv, mapping: mapping(), expectedRevision: currentRevision }); }
    catch (cause) { error = cause instanceof Error ? cause.message : 'Preview failed.'; }
    finally { busy = false; }
  }
  function setDecision(row: BankCsvPreview['rows'][number], action: string) {
    delete decisions[row.sourceRow];
    if (action === 'income') decisions[row.sourceRow] = { sourceRow: row.sourceRow, action: 'income' };
    if (action === 'ignore') decisions[row.sourceRow] = { sourceRow: row.sourceRow, action: 'ignore' };
    if (action === 'cash-spend') decisions[row.sourceRow] = { sourceRow: row.sourceRow, action: 'cash-spend', category: '' };
    if (action === 'match-existing') decisions[row.sourceRow] = { sourceRow: row.sourceRow, action: 'match-existing', candidateId: '' };
    decisions = { ...decisions };
  }
  function setCategory(row: number, category: string) { decisions = { ...decisions, [row]: { sourceRow: row, action: 'cash-spend', category } }; }
  function setCandidate(row: number, candidateId: string) { decisions = { ...decisions, [row]: { sourceRow: row, action: 'match-existing', candidateId } }; }
  function operationId() { return globalThis.crypto.randomUUID(); }
  async function doApply(retry = false) {
    if (localMode || busy || (!retry && (!ready || uncertain)) || (retry && !uncertain)) return;
    busy = true; error = ''; let applied = false;
    if (!retry) { frozenAccountId = account.id; frozenToken = token; frozenBody = JSON.stringify({ csv, mapping: mapping(), expectedRevision: preview!.sourceRevision, preview, decisions: preview!.rows.map((row) => decisions[row.sourceRow]), operationId: operationId() }); }
    try {
      const body = JSON.parse(frozenBody);
      const result = await applyBankCsv(frozenToken, frozenAccountId, body);
      applied = true; uncertain = false; frozenBody = ''; frozenAccountId = ''; frozenToken = ''; preview = null; decisions = {};
      await onApplied?.(result);
    } catch (cause) {
      if (applied) { error = 'Import succeeded, but refreshing account/global data failed. Refresh before beginning another import.'; }
      else if (cause instanceof TypeError || !(cause instanceof BankCsvHttpError) || cause.status >= 500) { uncertain = true; error = 'The server response is uncertain. Do not start another import; retry only the identical frozen request.'; }
      else if (cause.status === 409) { invalidate(); error = `${cause.message} Re-preview the file against the current revision before reviewing again.`; }
      else if (cause.status === 400 && /already applied/i.test(cause.message)) { invalidate(); error = `This source was already applied; no success is assumed. ${cause.message}`; }
      else { error = cause.message; }
    } finally { busy = false; }
  }
  function edit() { if (!uncertain) invalidate(); }
</script>

<section class="bank-csv panel" aria-labelledby="bank-csv-title">
  <h2 id="bank-csv-title">Review bank CSV</h2>
  <p>Registered account: <strong>{account.name}</strong> ({account.type})</p>
  <label>Bank CSV file<input aria-label="Bank CSV file" type="file" accept=".csv,text/csv" disabled={localMode || uncertain} on:change={fileChanged} /></label>
  {#if file}<p>{file.name} · {file.size.toLocaleString()} bytes {#if file.size > 1_000_000}<span role="alert">File exceeds 1 MB limit.</span>{/if}</p>{/if}
  <div class="mapping">
    <label>Date column<select aria-label="Date column" bind:value={dateColumn} disabled={uncertain} on:change={edit}>{#each headers as header}<option value={header}>{header}</option>{/each}</select></label>
    <label>Description column<select aria-label="Description column" bind:value={descriptionColumn} disabled={uncertain} on:change={edit}>{#each headers as header}<option value={header}>{header}</option>{/each}</select></label>
    <label>Reference column (optional)<select aria-label="Reference column" bind:value={referenceColumn} disabled={uncertain} on:change={edit}><option value="">None</option>{#each headers as header}<option value={header}>{header}</option>{/each}</select></label>
    <label>Delimiter<select aria-label="CSV delimiter" bind:value={delimiter} disabled={uncertain} on:change={updateDelimiter}><option value=",">Comma</option><option value=";">Semicolon</option></select></label>
    <label>Amount format<select aria-label="Amount format" bind:value={amountMode} disabled={uncertain} on:change={edit}><option value="signed">Signed amount</option><option value="split">Debit and credit</option></select></label>
    {#if amountMode === 'signed'}<label>Signed amount column<select aria-label="Signed amount column" bind:value={amountColumn} disabled={uncertain} on:change={edit}>{#each headers as header}<option value={header}>{header}</option>{/each}</select></label>
    {:else}<label>Debit column<select aria-label="Debit column" bind:value={debitColumn} disabled={uncertain} on:change={edit}><option value="">Select</option>{#each headers as header}<option value={header}>{header}</option>{/each}</select></label><label>Credit column<select aria-label="Credit column" bind:value={creditColumn} disabled={uncertain} on:change={edit}><option value="">Select</option>{#each headers as header}<option value={header}>{header}</option>{/each}</select></label>{/if}
    <p>Dates must be ISO YYYY-MM-DD. Amounts use dot decimals; positive signed amounts are inflows.</p>
  </div>
  <button type="button" disabled={localMode || busy || uncertain || !file || file.size > 1_000_000} on:click={doPreview}>Preview CSV</button>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if preview}
    <p>Source SHA-256: <code>{preview.sourceHash}</code></p><p>Source/global revision: {preview.sourceRevision}/{preview.globalRevision} · <strong>{preview.reconciliationStatus}</strong></p>
    {#each preview.rows as row (row.sourceRow)}
      <article class="bank-row" data-testid="bank-row-{row.sourceRow}">
        <h3>Source row {row.sourceRow} · {row.date ?? 'Invalid date'} · {row.description}</h3>
        <p>Signed amount (minor units): {row.amountMinor ?? 'unavailable'} · {row.direction ?? 'unresolved'}{#if row.sourceReference} · Reference: {row.sourceReference}{/if}</p>
        <details><summary>Raw source evidence</summary><pre>{JSON.stringify(row.raw, null, 2)}</pre></details>
        {#if row.issues.length}<ul>{#each row.issues as issue}<li>{issue}</li>{/each}</ul>{/if}
        {#if row.matchCandidates.length}<p>Existing match candidates (explicit choice required): {#each row.matchCandidates as candidate}<span>{candidate.eventId} ({candidate.kind}) </span>{/each}</p>{/if}
        <p>{row.question}</p>
        {#if row.knownExternalReference}<p role="note">This reference appeared in an earlier import. Match an eligible existing movement or ignore; do not post it again.</p>{/if}
        {#if row.matchCandidates.length}<p role="note">Potential existing transfer/payment or ledger match: do not post this as a second expense. Match an eligible candidate or ignore; if no candidate fits, record the transfer/payment separately first and re-preview.</p>{/if}
        <label>Decision for row {row.sourceRow}<select aria-label="Decision for row {row.sourceRow}" disabled={uncertain || !!row.issues.length || !row.candidate} value={decisions[row.sourceRow]?.action ?? ''} on:change={(event) => setDecision(row, event.currentTarget.value)}><option value="">Choose explicitly</option>{#if row.direction === 'inflow' && !row.knownExternalReference && !row.matchCandidates.length}<option value="income">Confirm external income</option>{/if}{#if row.direction === 'outflow' && !row.knownExternalReference && !row.matchCandidates.length}<option value="cash-spend">Categorize cash spending</option>{/if}{#if row.matchCandidates.length}<option value="match-existing">Match existing movement</option>{/if}<option value="ignore">Ignore this row</option></select></label>
        {#if decisions[row.sourceRow]?.action === 'cash-spend'}<label>Category for row {row.sourceRow}<select aria-label="Category for row {row.sourceRow}" disabled={uncertain} value={(decisions[row.sourceRow] as Extract<BankCsvDecision,{action:'cash-spend'}>).category} on:change={(event) => setCategory(row.sourceRow,event.currentTarget.value)}><option value="">Choose known category</option>{#each validCategories as category}<option value={category.id}>{category.name}</option>{/each}</select></label>{/if}
        {#if decisions[row.sourceRow]?.action === 'match-existing'}<label>Match candidate for row {row.sourceRow}<select aria-label="Match candidate for row {row.sourceRow}" disabled={uncertain} value={(decisions[row.sourceRow] as Extract<BankCsvDecision,{action:'match-existing'}>).candidateId} on:change={(event) => setCandidate(row.sourceRow,event.currentTarget.value)}><option value="">Choose candidate</option>{#each row.matchCandidates as candidate}<option value={candidate.eventId}>{candidate.eventId} ({candidate.kind})</option>{/each}</select></label>{/if}
      </article>
    {/each}
    {#if uncertain}<button type="button" disabled={busy} on:click={() => doApply(true)}>Retry identical import</button>{:else}<button type="button" disabled={applyDisabled} on:click={() => doApply()}>Apply reviewed import</button>{/if}
  {/if}
</section>

<style>
  .bank-csv { display:grid; gap:.75rem; }
  .mapping { display:flex; flex-wrap:wrap; gap:.75rem; align-items:end; }
  .mapping label,.bank-csv > label,.bank-row label { display:grid; gap:.25rem; }
  .bank-row { border:1px solid var(--border-color,#bbb); border-radius:.4rem; padding:.75rem; }
  .bank-row h3 { margin:.2rem 0 .6rem; }
  pre { white-space:pre-wrap; overflow-wrap:anywhere; }
</style>
