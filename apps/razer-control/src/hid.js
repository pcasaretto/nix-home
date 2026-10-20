// SPDX-License-Identifier: GPL-3.0-or-later
import { buildCommand, parseResponse } from './protocol.js';
export const FILTERS = [0x006e, 0x0071, 0x0098].map(productId => ({ vendorId: 0x1532, productId }));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export class EssentialSession {
  #queue = Promise.resolve();
  #ready = false;
  #closed = false;
  constructor(device, { delayMs = 10, timeoutMs = 2500 } = {}) {
    this.descriptor = inspectDevice(device);
    this.device = device;
    this.delayMs = delayMs;
    this.timeoutMs = timeoutMs;
  }
  get ready() { return this.#ready && !this.#closed; }
  #enqueue(operation) {
    const next = this.#queue.then(async () => {
      if (this.#closed) throw new Error('Session closed. Reconnect to read the device again.');
      try { return await operation(); } catch (error) {
        await this.disconnect();
        throw error;
      }
    });
    this.#queue = next.catch(() => {});
    return next;
  }
  async #bounded(promise) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('HID operation timed out. Session closed; unplug/replug before reconnecting if it remains busy.')), this.timeoutMs);
      })]);
    } finally { clearTimeout(timer); }
  }
  async #exchange(kind, values) {
    if (this.#closed) throw new Error('Session closed.');
    const request = buildCommand(kind, values);
    await this.#bounded(this.device.sendFeatureReport(0, request));
    await sleep(this.delayMs);
    if (this.#closed) throw new Error('Session closed.');
    const response = await this.#bounded(this.device.receiveFeatureReport(0));
    if (this.#closed) throw new Error('Session closed during transfer. No success confirmed.');
    const result = parseResponse(response, request);
    await sleep(this.delayMs);
    if (this.#closed) throw new Error('Session closed during transfer.');
    return result;
  }
  connect() {
    return this.#enqueue(async () => {
      if (this.ready) throw new Error('Already connected.');
      const opening = this.device.open();
      void opening.then(() => { if (this.#closed) return this.device.close(); }).catch(() => {});
      await this.#bounded(opening);
      if (this.#closed) throw new Error('Session closed during open.');
      const result = { ...await this.#exchange('getDpi'), ...await this.#exchange('getPolling') };
      this.#ready = true;
      return result;
    });
  }
  read() {
    if (!this.ready) return Promise.reject(new Error('Connect and verify the device first.'));
    return this.#enqueue(async () => ({ ...await this.#exchange('getDpi'), ...await this.#exchange('getPolling') }));
  }
  applyDpi(x, y) { return this.#apply('setDpi', 'getDpi', { x, y }); }
  applyPolling(hz) { return this.#apply('setPolling', 'getPolling', { hz }); }
  #apply(set, get, values) {
    if (!this.ready) return Promise.reject(new Error('Connect and verify the device first.'));
    try { buildCommand(set, values); } catch (error) { return Promise.reject(error); }
    return this.#enqueue(async () => {
      await this.#exchange(set, values);
      const actual = await this.#exchange(get);
      if (Object.entries(values).some(([key, value]) => actual[key] !== value)) {
        throw new Error('Readback mismatch. The device may have changed or rounded the setting; success is not confirmed. Reconnect to inspect it.');
      }
      return actual;
    });
  }
  async disconnect() {
    this.#ready = false;
    this.#closed = true;
    if (this.device.opened) {
      try { await this.#bounded(this.device.close()); } catch { /* Retired session cannot issue further commands. */ }
    }
  }
}

export function inspectDevice(device) {
  if (!FILTERS.some(f => f.vendorId === device.vendorId && f.productId === device.productId)) {
    throw new Error('Only Razer DeathAdder Essential 1532:006e / 0071 / 0098 is allowed.');
  }
  const roots = device.collections ?? [];
  const reports = [];
  function walk(collection, protectedRoot, vendorRoot) {
    const collectionProtected = protectedRoot || (collection.usagePage === 1 && [1, 2, 6, 7].includes(collection.usage));
    for (const report of collection.featureReports ?? []) reports.push({ report, protectedRoot: collectionProtected, vendorRoot });
    for (const child of collection.children ?? []) walk(child, collectionProtected, vendorRoot);
  }
  for (const root of roots) {
    const protectedRoot = (root.usagePage === 1 && [1, 2, 6, 7].includes(root.usage));
    walk(root, protectedRoot, root.usagePage >= 0xff00);
  }
  const zero = reports.filter(({ report }) => report.reportId === 0);
  if (zero.some(r => r.protectedRoot)) throw new Error('Feature report 0 belongs to a protected mouse/keyboard collection. Browser protection is not bypassed.');
  if (zero.length === 1 && zero[0].vendorRoot) {
    const bits = zero[0].report.items?.reduce((n, item) => n + item.reportSize * item.reportCount, 0);
    if (bits === 720) return { mode: 'advertised', reportId: 0, description: '90-byte vendor feature report 0' };
  }
  // Razer control reports may be absent from its descriptor. Never substitute a
  // numbered report or retry a protected report. A known, mouse-only interface
  // may attempt read commands on undeclared report 0; the browser remains arbiter.
  if (reports.length === 0 && roots.length === 1 && roots[0].usagePage === 1 && roots[0].usage === 2) {
    return { mode: 'undeclared-probe', reportId: 0, description: 'Undeclared report 0: experimental read-only handshake' };
  }
  throw new Error('Unsupported HID descriptor: no compatible 90-byte report 0 or mouse-only undeclared control channel. Try the other interface, if offered.');
}
