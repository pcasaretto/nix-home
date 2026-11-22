import { describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { registerPwa } from '../src/pwa';

describe('production service-worker registration', () => {
  it('does not register in development', async () => {
    const register = vi.fn();
    expect(await registerPwa({ production: false, secure: true, serviceWorker: { register } })).toBeNull();
    expect(register).not.toHaveBeenCalled();
  });
  it('registers only in a secure production context', async () => {
    const register = vi.fn().mockResolvedValue({});
    expect(await registerPwa({ production: true, secure: true, serviceWorker: { register } })).toBeNull();
    expect(register).toHaveBeenCalledWith('/sw.js');
  });
  it('reports insecure context and registration failures clearly', async () => {
    const register = vi.fn().mockRejectedValue(new Error('blocked'));
    expect(await registerPwa({ production: true, secure: false, serviceWorker: { register } })).toMatch(/secure context/i);
    expect(register).not.toHaveBeenCalled();
    expect(await registerPwa({ production: true, secure: true, serviceWorker: { register } })).toMatch(/blocked/);
  });
  it('announces only an actual update, never a first-install activation', async () => {
    const worker = await readFile(new URL('../pwa-worker.js', import.meta.url), 'utf8');
    expect(worker).toMatch(/if\s*\(self\.registration\.active\)[\s\S]*BUDGET_UPDATE_AVAILABLE/);
    expect(worker).not.toMatch(/addEventListener\(['"]activate['"][\s\S]*BUDGET_UPDATE_AVAILABLE/);
    expect(worker).not.toMatch(/skipWaiting|clients\.claim/);
  });
});
