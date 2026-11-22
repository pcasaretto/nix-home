// @ts-ignore Node 22+ built-in; this project intentionally has no @types/node dependency.
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
// @ts-ignore Node 22+ built-in.
import { createHash, randomUUID } from 'node:crypto';
// @ts-ignore Node built-in.
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
// @ts-ignore Node built-in.
import { basename, dirname, join, resolve } from 'node:path';

const MANIFEST = 'manifest.json';
const VERSION = 1;
const optionalJobsSuffix = '.agent-jobs.sqlite';

function hash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
function dbFacts(path: string, kind: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map(row => row.name);
    let dbId: string | null = null, revision: number | null = null;
    if (kind === 'financial' && tables.includes('metadata')) dbId = (db.prepare("SELECT value FROM metadata WHERE key='database_id'").get() as {value:string}|undefined)?.value ?? null;
    if (kind === 'financial' && tables.includes('events')) revision = Number((db.prepare('SELECT COALESCE(MAX(revision),0) AS revision FROM events').get() as {revision:number}).revision);
    return { dbId, revision, tables };
  } finally { db.close(); }
}
function assertEmptyDirectory(path: string): Promise<void> {
  return stat(path).then(async info => {
    if (!info.isDirectory() || (await readdir(path)).length !== 0) throw new Error('restore target must be a new empty directory');
  });
}

export async function createBackup(dbPath: string, destination: string, options: { quiescent: boolean }) {
  if (options?.quiescent !== true) throw new Error('cross-database backup requires --quiescent attestation');
  const source = resolve(dbPath);
  const out = resolve(destination);
  const sourceInfo = await stat(source);
  if (!sourceInfo.isFile()) throw new Error('financial database path is not a file');
  await mkdir(out, { recursive: true, mode: 0o700 });
  const dir = join(out, `budget-backup-${new Date().toISOString().replaceAll(':','').replaceAll('.','-')}-${randomUUID()}`);
  await mkdir(dir, { mode: 0o700 });
  try {
    const components: any[] = [];
    for (const [kind, path, required] of [['financial', source, true], ['agent-jobs', `${source}${optionalJobsSuffix}`, false]] as const) {
      const exists = await stat(path).then(s => s.isFile()).catch(() => false);
      if (!exists) {
        if (required) throw new Error('required financial database is missing');
        components.push({ kind, status: 'missing-optional', source: basename(path) });
        continue;
      }
      const filename = kind === 'financial' ? 'financial.sqlite' : 'financial.sqlite.agent-jobs.sqlite';
      const db = new DatabaseSync(path, { readOnly: true });
      try { await sqliteBackup(db, join(dir, filename)); } finally { db.close(); }
      await chmod(join(dir, filename), 0o600);
      const bytes = await readFile(join(dir, filename));
      const facts = dbFacts(join(dir, filename), kind);
      components.push({ kind, status: 'present', source: basename(path), file: filename, sha256: hash(bytes), bytes: bytes.length, ...facts });
    }
    const manifest = { format: 'cyberspace-budget-backup', version: VERSION, createdAt: new Date().toISOString(), source: basename(source), node: process.version, sqlite: process.versions.sqlite, consistency: 'each database is an online SQLite backup; cross-database point-in-time consistency is not provided; operator attested full application quiescence', quiescentAttested: true, attachments: { status: 'none-configured' }, components };
    await writeFile(join(dir, MANIFEST), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    return { directory: dir, manifest };
  } catch (error) { /* Preserve failed evidence rather than deleting a historical directory. */ throw error; }
}

export async function restoreBackup(backupDirectory: string, targetDirectory: string) {
  const source = resolve(backupDirectory), target = resolve(targetDirectory);
  const targetInfo = await lstat(target);
  if (targetInfo.isSymbolicLink()) throw new Error('restore target must not be a symlink');
  await assertEmptyDirectory(target);
  const manifestBytes = await readFile(join(source, MANIFEST));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.format !== 'cyberspace-budget-backup' || manifest.version !== VERSION || !Array.isArray(manifest.components)) throw new Error('unsupported or invalid backup manifest');
  const allowed = new Set(['financial', 'agent-jobs']);
  const seen = new Set<string>();
  for (const c of manifest.components) {
    if (!c || !allowed.has(c.kind) || seen.has(c.kind) || !['present', 'missing-optional'].includes(c.status)) throw new Error('invalid or duplicate manifest component');
    seen.add(c.kind);
    if (c.kind === 'financial' && c.status !== 'present') throw new Error('required financial snapshot is missing');
    if (c.kind === 'agent-jobs' && c.status === 'missing-optional' && c.file !== undefined) throw new Error('invalid missing optional component');
  }
  if (!seen.has('financial')) throw new Error('required financial snapshot is missing');
  const present = manifest.components.filter((c: any) => c.status === 'present');
  const financial = present.find((c: any) => c.kind === 'financial');
  if (!financial || financial.file !== 'financial.sqlite') throw new Error('required financial snapshot is missing');
  const jobsComponent = present.find((c: any) => c.kind === 'agent-jobs');
  if (jobsComponent && jobsComponent.file !== 'financial.sqlite.agent-jobs.sqlite') throw new Error('unexpected jobs snapshot file');
  for (const c of present) {
    const expectedTables = c.kind === 'financial' ? ['events','metadata','operation_receipts'] : ['agent_job_commands','agent_job_events'];
    if (c.file !== (c.kind === 'financial' ? 'financial.sqlite' : 'financial.sqlite.agent-jobs.sqlite') || !Array.isArray(c.tables) || JSON.stringify([...c.tables].sort()) !== JSON.stringify(expectedTables)) throw new Error('unexpected snapshot schema');
    const snapshot = join(source, c.file);
    const bytes = await readFile(snapshot);
    if (bytes.length !== c.bytes || hash(bytes) !== c.sha256) throw new Error(`snapshot checksum mismatch: ${c.file}`);
    const db = new DatabaseSync(join(source, c.file), { readOnly: true });
    try {
      const result = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
      if (result.length !== 1 || result[0].integrity_check !== 'ok') throw new Error(`integrity check failed: ${c.file}`);
      const expectedColumns: Record<string, string[]> = c.kind === 'financial'
        ? { events: ['revision','event_id','operation_id','payload','stream'], metadata: ['key','value'], operation_receipts: ['operation_id','fingerprint','receipt','evidence'] }
        : { agent_job_commands: ['command_id','fingerprint','sequence'], agent_job_events: ['sequence','command_id','job_id','revision','type','payload','fingerprint'] };
      for (const [table, columns] of Object.entries(expectedColumns)) {
        const actual = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(row => row.name);
        if (JSON.stringify(actual) !== JSON.stringify(columns)) throw new Error(`unsupported database schema: ${c.file}:${table}`);
      }
      const facts = dbFacts(snapshot, c.kind);
      if (c.kind === 'financial' && (facts.dbId !== c.dbId || facts.revision !== c.revision)) throw new Error('financial identity/revision mismatch');
      if (JSON.stringify(facts.tables) !== JSON.stringify(c.tables)) throw new Error(`schema table inventory mismatch: ${c.file}`);
    } finally { db.close(); }
  }
  const stage = await mkdtemp(join(dirname(target), '.budget-restore-'));
  await chmod(stage, 0o700);
  try {
    for (const c of present) { const bytes = await readFile(join(source, c.file)); if (bytes.length !== c.bytes || hash(bytes) !== c.sha256) throw new Error(`snapshot checksum mismatch: ${c.file}`); await writeFile(join(stage, c.file), bytes, { flag: 'wx', mode: 0o600 }); await chmod(join(stage, c.file), 0o600); }
    // Hard-link publication is atomic and fails rather than replacing a concurrent target entry.
    const names = await readdir(stage);
    for (const name of names) await link(join(stage, name), join(target, name));
    return { target, dbPath: join(target, 'financial.sqlite'), files: names, manifest };
  } finally { await rm(stage, { recursive: true, force: true }); }
}
