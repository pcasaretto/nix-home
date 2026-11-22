import { createApiServer } from './server.js';
// @ts-ignore Node global available at runtime.
declare const process: any;

const token = process.env.API_TOKEN;
const dbPath = process.env.BUDGET_DB_PATH;
if (!token || !dbPath) throw new Error('Set API_TOKEN and BUDGET_DB_PATH explicitly');
const port = Number(process.env.PORT ?? '3000');
const server = createApiServer({ dbPath, token, keylessPreview: process.env.BUDGET_KEYLESS_PREVIEW === 'true' });
server.listen(port, '127.0.0.1', () => console.log(`Budget API listening on 127.0.0.1:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
