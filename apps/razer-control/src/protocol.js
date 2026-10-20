// SPDX-License-Identifier: GPL-3.0-or-later
// Wire format independently implemented from OpenRazer; provenance in README.md.
export function parseResponse(view, request) {
  if (!(view instanceof DataView) || view.byteLength !== 90) throw new Error('Expected exactly 90 response bytes (unnumbered feature report 0).');
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  if (checksum(bytes) !== bytes[88]) throw new Error('Response checksum mismatch.');
  for (const index of [1, 2, 3, 4, 5, 6, 7, 89]) {
    if (bytes[index] !== request[index]) throw new Error(`Response does not match request (header byte ${index}).`);
  }
  if (bytes[0] !== 2) {
    const statuses = { 0: 'new command', 1: 'busy', 3: 'failed', 4: 'timeout', 5: 'not supported' };
    throw new Error(`Device status: ${statuses[bytes[0]] ?? 'unknown'} (${bytes[0]}). No success confirmed.`);
  }
  if (request[7] !== 0x85) return {};
  if (request[6] === 4) {
    const x = view.getUint16(9, false), y = view.getUint16(11, false);
    if (!validDpi(x) || !validDpi(y)) throw new Error('Device returned implausible DPI.');
    return { x, y };
  }
  const hz = { 1: 1000, 2: 500, 8: 125 }[bytes[8]];
  if (!hz) throw new Error('Device returned an unsupported polling rate.');
  return { hz };
}
export function checksum(bytes) {
  let result = 0;
  for (let i = 2; i < 88; i++) result ^= bytes[i];
  return result;
}

export function validDpi(value) {
  return Number.isInteger(value) && value >= 100 && value <= 6400;
}

export function buildCommand(kind, { x, y, hz } = {}) {
  const bytes = new Uint8Array(90);
  bytes[1] = 0xff;
  switch (kind) {
    case 'getDpi': bytes.set([7, 4, 0x85], 5); break;
    case 'setDpi':
      if (!validDpi(x) || !validDpi(y)) throw new Error('DPI must be an integer from 100 to 6400.');
      bytes.set([7, 4, 5, 1, x >> 8, x & 255, y >> 8, y & 255, 0, 0], 5);
      break;
    case 'getPolling': bytes.set([1, 0, 0x85], 5); break;
    case 'setPolling':
      if (![125, 500, 1000].includes(hz)) throw new Error('Polling must be 125, 500, or 1000 Hz.');
      bytes.set([1, 0, 5, {125: 8, 500: 2, 1000: 1}[hz]], 5);
      break;
    default: throw new Error('Unknown command.');
  }
  bytes[88] = checksum(bytes);
  return bytes;
}
