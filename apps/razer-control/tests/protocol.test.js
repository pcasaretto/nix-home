import test from 'node:test';
import assert from 'node:assert/strict';
const p = await import('../src/protocol.js');

test('response parser rejects corrupt, stale, busy, failed and implausible responses', () => {
  assert.equal(typeof p.parseResponse, 'function');
  const request = p.buildCommand('getDpi');
  const response = p.buildCommand('setDpi', { x: 800, y: 1600 });
  response[0] = 2; response[7] = 0x85; response[88] = p.checksum(response);
  const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.deepEqual(p.parseResponse(view(response), request), { x: 800, y: 1600 });
  for (const [offset, value] of [[1, 0x3f], [2, 1], [3, 1], [4, 1], [5, 6], [6, 0], [7, 5], [89, 1], [9, 255]]) {
    const bad = response.slice(); bad[offset] = value; bad[88] = p.checksum(bad);
    assert.throws(() => p.parseResponse(view(bad), request));
  }
  for (const status of [0, 1, 3, 4, 5, 255]) {
    const bad = response.slice(); bad[0] = status;
    assert.throws(() => p.parseResponse(view(bad), request), /status|busy|failed|timeout|supported/i);
  }
  const bad = response.slice(); bad[88] ^= 1;
  assert.throws(() => p.parseResponse(view(bad), request), /checksum/i);
  assert.throws(() => p.parseResponse(view(response.slice(1)), request), /90/);
  const oversized = new Uint8Array(91); oversized.set(response, 1);
  assert.throws(() => p.parseResponse(view(oversized), request), /90/);
  const poll = p.buildCommand('getPolling'); poll[0] = 2; poll[8] = 2; poll[88] = p.checksum(poll);
  assert.deepEqual(p.parseResponse(view(poll), p.buildCommand('getPolling')), { hz: 500 });
  poll[8] = 0; poll[88] = p.checksum(poll);
  assert.throws(() => p.parseResponse(view(poll), p.buildCommand('getPolling')), /polling/i);
});

test('command allowlist encodes reads/polling and rejects unsupported inputs', () => {
  assert.deepEqual([...p.buildCommand('getDpi').slice(5, 15)], [7, 4, 0x85, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...p.buildCommand('getPolling').slice(5, 9)], [1, 0, 0x85, 0]);
  for (const [hz, code] of [[125, 8], [500, 2], [1000, 1]]) {
    assert.deepEqual([...p.buildCommand('setPolling', { hz }).slice(5, 9)], [1, 0, 5, code]);
  }
  for (const x of [99, 6401, NaN, 100.1, '800', Infinity]) {
    assert.throws(() => p.buildCommand('setDpi', { x, y: 800 }), /DPI/);
    assert.throws(() => p.buildCommand('setDpi', { x: 800, y: x }), /DPI/);
  }
  for (const hz of [250, 8000, '500', NaN]) assert.throws(() => p.buildCommand('setPolling', { hz }), /polling/i);
  assert.throws(() => p.buildCommand('lighting'), /Unknown/);
});

test('Essential DPI request matches the OpenRazer 90-byte wire format', () => {
  assert.equal(typeof p.buildCommand, 'function');
  const packet = p.buildCommand('setDpi', { x: 800, y: 1600 });
  assert.equal(packet.length, 90);
  assert.deepEqual([...packet.slice(0, 15)], [0, 255, 0, 0, 0, 7, 4, 5, 1, 3, 32, 6, 64, 0, 0]);
  let crc = 0;
  for (let i = 2; i < 88; i++) crc ^= packet[i];
  assert.equal(packet[88], crc);
  assert.equal(packet[89], 0);
});
