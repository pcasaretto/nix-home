#!/usr/bin/env node
import { createBackup, restoreBackup } from '../src/backup.ts';

const [command, ...args] = process.argv.slice(2);
function usage() { throw new Error('Usage: backup --db PATH --destination DIR --quiescent | restore --backup DIR --target EMPTY_DIR'); }
function value(flag) { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; }
try {
  if (command === 'backup') {
    const db = value('--db'), destination = value('--destination');
    if (!db || !destination || !args.includes('--quiescent')) usage();
    const result = await createBackup(db, destination, { quiescent: true });
    console.log(`Backup created: ${result.directory}`);
  } else if (command === 'restore') {
    const backup = value('--backup'), target = value('--target');
    if (!backup || !target) usage();
    const result = await restoreBackup(backup, target);
    console.log(`Restore verified and published: ${result.target}`);
  } else usage();
} catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
