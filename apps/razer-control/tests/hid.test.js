import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCommand, checksum } from '../src/protocol.js';
const h = await import('../src/hid.js');

// Synthetic WebHID boundary only. These are not captures from physical hardware.
function fakeDevice() {
  const d = { ...device(), opened: false, log: [], x: 800, y: 800, hz: 500 };
  d.open = async () => { d.opened = true; };
  d.close = async () => { d.opened = false; };
  d.sendFeatureReport = async (id, bytes) => {
    assert.equal(id, 0); assert.equal(bytes.length, 90);
    d.request = bytes.slice(); d.log.push(`${bytes[6]}:${bytes[7]}`);
    if (bytes[7] === 5 && !d.ignoreWrites) {
      if (bytes[6] === 4) { d.x = bytes[9] * 256 + bytes[10]; d.y = bytes[11] * 256 + bytes[12]; }
      else d.hz = { 1: 1000, 2: 500, 8: 125 }[bytes[8]];
    }
    await new Promise(resolve => setTimeout(resolve, 1));
  };
  d.receiveFeatureReport = async id => {
    assert.equal(id, 0);
    const r = d.request.slice(); r[0] = 2;
    if (r[7] === 0x85 && r[6] === 4) r.set([0, d.x >> 8, d.x & 255, d.y >> 8, d.y & 255], 8);
    else if (r[7] === 0x85) r[8] = { 125: 8, 500: 2, 1000: 1 }[d.hz];
    r[88] = checksum(r);
    return new DataView(r.buffer);
  };
  return d;
}

test('transport handshakes before writing and serializes each write with readback', async () => {
  assert.equal(typeof h.EssentialSession, 'function');
  const d = fakeDevice(); const s = new h.EssentialSession(d, { delayMs: 0 });
  await assert.rejects(s.applyDpi(1600, 1600), /connect|verified/i);
  assert.equal(s.ready, false); assert.equal(d.log.length, 0);
  assert.deepEqual(await s.connect(), { x: 800, y: 800, hz: 500 });
  assert.equal(s.ready, true);
  const result = await Promise.all([s.applyDpi(1600, 1200), s.applyPolling(1000)]);
  assert.deepEqual(result, [{ x: 1600, y: 1200 }, { hz: 1000 }]);
  assert.deepEqual(d.log, ['4:133', '0:133', '4:5', '4:133', '0:5', '0:133']);
  await s.disconnect(); assert.equal(s.ready, false); assert.equal(d.opened, false);
  await assert.rejects(s.read(), /closed|connect/i);
});
test('transport poisons the session on readback mismatch or browser denial', async () => {
  for (const fault of ['mismatch', 'denied', 'checksum']) {
    const d = fakeDevice(); const s = new h.EssentialSession(d, { delayMs: 0 });
    await s.connect();
    if (fault === 'mismatch') d.ignoreWrites = true;
    if (fault === 'denied') d.sendFeatureReport = async () => { throw new DOMException('Browser blocked feature report', 'NotAllowedError'); };
    if (fault === 'checksum') d.receiveFeatureReport = async () => new DataView(new Uint8Array(90).buffer);
    await assert.rejects(s.applyDpi(1600, 1600));
    assert.equal(s.ready, false); assert.equal(d.opened, false);
    await assert.rejects(s.applyPolling(1000), /connect|verified/i);
  }
});

test('timeout closes the queue without overlapping a late transfer', async () => {
  const d = fakeDevice(); const s = new h.EssentialSession(d, { delayMs: 0, timeoutMs: 15 });
  await s.connect();
  let complete;
  d.receiveFeatureReport = () => new Promise(resolve => { complete = resolve; });
  const first = s.applyDpi(1600, 1600), second = s.applyPolling(1000);
  const results = await Promise.allSettled([first, second]);
  assert.equal(results[0].status, 'rejected'); assert.match(results[0].reason.message, /timed out/i);
  assert.equal(results[1].status, 'rejected');
  assert.deepEqual(d.log, ['4:133', '0:133', '4:5']);
  assert.equal(s.ready, false);
  complete(new DataView(new Uint8Array(90).buffer));
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(s.ready, false);
});

test('failed initial reads never authorize writes and close the handle', async () => {
  const d = fakeDevice(); d.receiveFeatureReport = async () => { throw new Error('No response'); };
  const s = new h.EssentialSession(d, { delayMs: 0 });
  await assert.rejects(s.connect(), /No response/);
  assert.equal(s.ready, false); assert.equal(d.opened, false);
  await assert.rejects(s.applyPolling(1000));
});

test('disconnect during receive never reports success or sends the queued command', async () => {
  const d = fakeDevice(); const s = new h.EssentialSession(d, { delayMs: 0 });
  await s.connect();
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  const receive = d.receiveFeatureReport;
  d.receiveFeatureReport = async id => { started(); await new Promise(resolve => { release = resolve; }); return receive(id); };
  const pending = s.applyDpi(1600, 1600);
  await entered; await s.disconnect(); release();
  await assert.rejects(pending, /closed/i);
  assert.equal(s.ready, false);
  assert.deepEqual(d.log, ['4:133', '0:133', '4:5']);
});

test('open and send timeouts do not authorize writes', async () => {
  for (const method of ['open', 'sendFeatureReport']) {
    const d = fakeDevice(); d[method] = () => new Promise(() => {});
    const s = new h.EssentialSession(d, { delayMs: 0, timeoutMs: 15 });
    await assert.rejects(s.connect(), /timed out/i);
    assert.equal(s.ready, false); assert.equal(d.opened, false);
    await assert.rejects(s.applyPolling(1000), /connect/i);
  }
});

test('invalid user settings send nothing and preserve a healthy session', async () => {
  const d = fakeDevice(); const s = new h.EssentialSession(d, { delayMs: 0 });
  await s.connect();
  await assert.rejects(s.applyDpi(6401, 800), /DPI/);
  await assert.rejects(s.applyPolling(250), /polling/i);
  assert.equal(s.ready, true); assert.deepEqual(d.log, ['4:133', '0:133']);
  await s.disconnect();
});

const feature = (id = 0, count = 90) => ({ reportId: id, items: [{ reportSize: 8, reportCount: count }] });
const vendor = () => ({ usagePage: 0xff00, usage: 1, featureReports: [feature()], children: [] });
const mouse = () => ({ usagePage: 1, usage: 2, featureReports: [], children: [] });
const device = (collections = [vendor()], productId = 0x006e) => ({ vendorId: 0x1532, productId, collections });

test('descriptor gate allows only Essential report 0 or tightly scoped undeclared mouse probe', () => {
  assert.equal(typeof h.inspectDevice, 'function');
  for (const pid of [0x006e, 0x0071, 0x0098]) assert.equal(h.inspectDevice(device([vendor()], pid)).mode, 'advertised');
  assert.throws(() => h.inspectDevice({ ...device(), vendorId: 1 }), /Essential/);
  assert.throws(() => h.inspectDevice(device([vendor()], 0x0084)), /Essential/);
  assert.throws(() => h.inspectDevice(device([])), /descriptor/);
  for (const [id, count] of [[1, 90], [0, 89], [0, 91]]) {
    const c = vendor(); c.featureReports = [feature(id, count)];
    assert.throws(() => h.inspectDevice(device([c])), /report|descriptor/i);
  }
  const protectedMouse = mouse(); protectedMouse.featureReports = [feature()];
  assert.throws(() => h.inspectDevice(device([protectedMouse])), /protected/i);
  const keyboard = { ...mouse(), usage: 6, children: [vendor()] };
  assert.throws(() => h.inspectDevice(device([keyboard])), /protected/i);
  assert.throws(() => h.inspectDevice(device([vendor(), protectedMouse])), /protected/i);
  const nestedProtected = vendor(); nestedProtected.children = [protectedMouse];
  assert.throws(() => h.inspectDevice(device([nestedProtected])), /protected/i);
  assert.equal(h.inspectDevice(device([mouse()])).mode, 'undeclared-probe');
  assert.throws(() => h.inspectDevice(device([mouse(), mouse()])), /descriptor/);
  assert.throws(() => h.inspectDevice(device([{ ...mouse(), usage: 6 }])), /descriptor/);
});
