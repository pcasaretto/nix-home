import { describe, expect, it } from 'vitest';
// @ts-ignore Node built-in SQLite is available at runtime.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';

describe('keyless preview API mode', () => {
  it('advertises mode without exposing credentials and allows same-origin API reads', async () => {
    const dir=mkdtempSync(join(tmpdir(),'budget-keyless-'));
    const api=createApiServer({dbPath:join(dir,'db.sqlite'),token:'synthetic-token',keylessPreview:true});
    await new Promise<void>(resolve=>api.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${(api.address() as any).port}`;
    try {
      const bootstrap=await fetch(base+'/api/ui-bootstrap');
      expect(bootstrap.status).toBe(200);
      expect(bootstrap.headers.get('cache-control')).toMatch(/no-store/);
      expect(await bootstrap.json()).toEqual({mode:'network'});
      expect((await fetch(base+'/api/unified/projection')).status).toBe(401);
      expect((await fetch(base+'/api/unified/projection',{headers:{Authorization:'Bearer synthetic-token'}})).status).toBe(200);
      expect((await fetch(base+'/api/unified/events',{method:'POST',headers:{Authorization:'Bearer synthetic-token',Origin:'https://evil.example','Content-Type':'application/json'},body:'{}'})).status).toBe(403);
    } finally { await new Promise<void>(resolve=>api.close(()=>resolve())); rmSync(dir,{recursive:true,force:true}); }
  });
  it('retains bearer authentication when keyless mode is off', async () => {
    const dir=mkdtempSync(join(tmpdir(),'budget-token-'));
    const api=createApiServer({dbPath:join(dir,'db.sqlite'),token:'synthetic-token'});
    await new Promise<void>(resolve=>api.listen(0,'127.0.0.1',resolve));
    try { const base=`http://127.0.0.1:${(api.address() as any).port}`; expect((await fetch(base+'/api/unified/projection')).status).toBe(401); }
    finally { await new Promise<void>(resolve=>api.close(()=>resolve())); rmSync(dir,{recursive:true,force:true}); }
  });
});
