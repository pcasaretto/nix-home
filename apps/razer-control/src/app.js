// SPDX-License-Identifier: GPL-3.0-or-later
import { EssentialSession, FILTERS } from './hid.js';
import { validDpi } from './protocol.js';
import { createSessionRetirer } from './lifecycle.js';
const $ = id => document.getElementById(id);
const available = isSecureContext && Boolean(navigator.hid?.requestDevice);
let session = null, busy = false, generation = 0, current = null;
function message(text, kind = '') { $('notice').textContent = text; $('notice').className = `notice ${kind}`; }
function controls() {
  const ready = Boolean(session?.ready), enabled = ready && !busy;
  $('connect').disabled = !available || busy || ready;
  $('connect').hidden = ready;
  $('disconnect').hidden = !session;
  $('refresh').disabled = !enabled;
  $('dpi-fields').disabled = !enabled;
  $('poll-fields').disabled = !enabled;
  $('apply-dpi').disabled = !enabled;
  $('apply-poll').disabled = !enabled;
  $('dpi-y').readOnly = $('link').checked;
  $('connection').textContent = busy ? 'COMMUNICATING' : ready ? 'CONNECTED · READ VERIFIED' : 'NOT CONNECTED';
  $('dot').classList.toggle('on', ready);
}
function display(settings) {
  current = { ...current, ...settings };
  if ('x' in settings) {
    $('dpi-x').value = settings.x; $('dpi-y').value = settings.y;
    $('link').checked = settings.x === settings.y;
    $('dpi-current').textContent = settings.x === settings.y ? `${settings.x} DPI` : `${settings.x} / ${settings.y} DPI`;
  }
  if ('hz' in settings) {
    $('poll-current').textContent = `${settings.hz} Hz`;
    document.querySelectorAll('[name=hz]').forEach(input => { input.checked = Number(input.value) === settings.hz; });
  }
}
function clearReadings() {
  current = null;
  $('dpi-current').textContent = '— not read yet'; $('poll-current').textContent = '— not read yet';
  $('dpi-x').value = ''; $('dpi-y').value = '';
  document.querySelectorAll('[name=hz]').forEach(input => { input.checked = false; });
}
const release = createSessionRetirer({
  getSession: () => session,
  clearSession: () => { session = null; },
  invalidate: () => { generation++; clearReadings(); },
  setBusy: value => { busy = value; },
  refresh: controls,
});
function failure(error) {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  $('diagnostic').textContent += `\n${detail}`;
  message(`${detail} No change is confirmed. See connection help below.`, 'error');
}
$('connect').addEventListener('click', async () => {
  if (!available || busy || session) return;
  busy = true; const ticket = ++generation; controls(); message('Choose your DeathAdder Essential in the browser permission dialog.');
  let candidate;
  try {
    const devices = await navigator.hid.requestDevice({ filters: FILTERS });
    if (ticket !== generation) return;
    if (!devices.length) { message('Connection cancelled. Nothing changed.'); return; }
    const device = devices[0];
    $('diagnostic').textContent = `${device.productName || 'Razer device'}\nUSB ${device.vendorId.toString(16).padStart(4, '0')}:${device.productId.toString(16).padStart(4, '0')}`;
    candidate = new EssentialSession(device); session = candidate; controls();
    $('diagnostic').textContent += `\n${candidate.descriptor.description}`;
    message('Reading DPI and polling rate. No settings are being changed.');
    const settings = await candidate.connect();
    if (ticket !== generation || session !== candidate) { await candidate.disconnect(); return; }
    display(settings); message('Connected. Settings read from your mouse. Changes require an explicit Apply.', 'success');
  } catch (error) {
    if (ticket === generation) { await release(); failure(error); }
    else if (candidate) await candidate.disconnect().catch(() => {});
  } finally {
    if (ticket === generation) { busy = false; controls(); }
  }
});
async function perform(operation, success) {
  if (!session?.ready || busy) return;
  const active = session, ticket = generation;
  busy = true; controls(); message('Communicating with your mouse…');
  try {
    const settings = await operation(active);
    if (generation !== ticket || active !== session) return;
    display(settings); message(success, 'success');
  } catch (error) {
    if (generation === ticket) { await release(); failure(error); }
  } finally { if (generation === ticket) { busy = false; controls(); } }
}
$('apply-dpi').addEventListener('click', () => {
  const x = Number($('dpi-x').value), y = $('link').checked ? x : Number($('dpi-y').value);
  if (!validDpi(x) || !validDpi(y)) { message('Enter whole-number DPI values between 100 and 6400.', 'error'); return; }
  void perform(s => s.applyDpi(x, y), 'DPI applied and verified by reading it back from your mouse.');
});
$('apply-poll').addEventListener('click', () => {
  const hz = Number(document.querySelector('[name=hz]:checked')?.value);
  if (![125, 500, 1000].includes(hz)) { message('Choose a polling rate first.', 'error'); return; }
  void perform(s => s.applyPolling(hz), 'Polling rate applied and verified by reading it back from your mouse.');
});
$('refresh').addEventListener('click', () => void perform(s => s.read(), 'Current settings read from your mouse.'));
$('disconnect').addEventListener('click', () => { void release(); message('Disconnected. Settings are no longer being read.'); });
$('dpi-x').addEventListener('input', () => { if ($('link').checked) $('dpi-y').value = $('dpi-x').value; });
$('link').addEventListener('change', () => { if ($('link').checked) $('dpi-y').value = $('dpi-x').value; controls(); });
document.querySelectorAll('[data-dpi]').forEach(button => button.addEventListener('click', () => {
  $('dpi-x').value = button.dataset.dpi;
  if ($('link').checked) $('dpi-y').value = button.dataset.dpi;
}));
navigator.hid?.addEventListener('disconnect', event => {
  if (session?.device === event.device) { void release(); message('Mouse unplugged. Reconnect to read its settings again.', 'error'); }
});
if (!available) message(isSecureContext ? 'WebHID is unavailable. Open this app in desktop Chrome or Edge.' : 'A secure context is required. Use HTTPS, localhost, or the standalone HTML in a supported desktop browser.', 'error');
controls();
