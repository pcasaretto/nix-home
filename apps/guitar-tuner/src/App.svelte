<script lang="ts">
  import { onMount } from 'svelte';
  import './styles/app.css';
  import './styles/controls.css';
  import { TUNINGS, frequencyForMidi, noteName } from './dsp/notes';
  import { AudioSession } from './audio/session';
  import type { AnalysisFrame } from './audio/types';
  import { createTunerState, updateTuner, type TunerState } from './state/tuner';
  import { loadPreferences, savePreferences, type BackendMode, type Tuning } from './state/preferences';
  import SettingsSheet from './components/SettingsSheet.svelte';

  const initialPreferences = typeof localStorage === 'undefined' ? { tuning: 'standard' as Tuning, a4: 440, mode: 'auto' as BackendMode, deviceId: '' } : loadPreferences();
  let tuning = $state<Tuning>(initialPreferences.tuning);
  let selectedString = $state<number | null>(null);
  let a4 = $state(initialPreferences.a4);
  let mode = $state<BackendMode>(initialPreferences.mode);
  let deviceId = $state(initialPreferences.deviceId);
  let devices = $state<MediaDeviceInfo[]>([]);
  let active = $state(false);
  let settingsOpen = $state(false);
  let status = $state('idle');
  let statusMessage = $state('');
  let backend = $state('Not running');
  let reason = $state('Start tuning to inspect the audio engine.');
  let processingMs = $state<number | null>(null);
  let sampleRate = $state<number | null>(null);
  let frame = $state<AnalysisFrame | null>(null);
  let tuner = $state<TunerState>(createTunerState());
  let session: AudioSession;
  let settingsDialog = $state<HTMLDialogElement>();
  let targets = $derived(tuning === 'chromatic' ? [] : TUNINGS[tuning]);
  let feedback = $derived(!active ? 'Ready when you are' : status === 'requesting' ? 'Listening for permission…' : tuner.phase === 'locked' ? 'In tune' : tuner.phase === 'quiet' ? 'Play a single string' : tuner.cents === null ? 'Listening…' : tuner.cents < 0 ? 'Tune up' : 'Tune down');
  let displayCents = $derived(tuner.cents === null ? 0 : Math.max(-50, Math.min(50, tuner.cents)));
  let needleStyle = $derived(`transform: rotate(${displayCents * 0.9}deg)`);

  $effect(() => { tuning; a4; mode; deviceId; if (typeof localStorage !== 'undefined') persist(); });

  onMount(() => {
    session = new AudioSession((next) => {
      frame = next; backend = next.backend; reason = next.reason; processingMs = next.processingMs; sampleRate = next.sampleRate;
      tuner = updateTuner(tuner, next, { tuning, a4, selectedString });
    }, (nextStatus, message) => { status = nextStatus; statusMessage = message ?? ''; if (nextStatus === 'idle') active = false; });
    // Temporary mobile behavior: request capture immediately when the browser permits it.
    // Browsers may still require a user gesture to resume the AudioContext; the visible
    // control remains available as the fallback.
    void toggle();
    return () => session?.stop();
  });

  function persist() { savePreferences({ version: 1, tuning, a4, mode, deviceId }); }
  function openSettings() { settingsOpen = true; requestAnimationFrame(() => settingsDialog?.showModal()); }
  function closeSettings() { settingsDialog?.close(); settingsOpen = false; persist(); }
  async function refreshDevices() { try { devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { devices = []; } }
  async function toggle() {
    if (active) { session.stop(); active = false; status = 'idle'; return; }
    persist(); active = true; tuner = createTunerState(); status = 'requesting';
    await session.start({ mode, deviceId }); await refreshDevices();
    if (status === 'idle' || status === 'error' || status === 'denied') active = false;
  }
  function chooseTuning() { selectedString = null; persist(); }
  function chooseString(index: number) { selectedString = selectedString === index ? null : index; }
</script>

<svelte:head><title>Overtone — Find your frequency</title><meta name="theme-color" content="#161918" /></svelte:head>
<div class="instrument">
  <header class="masthead"><div class="brand"><span class="brand-mark" aria-hidden="true">⅋</span><h1>Overtone<span class="brand-period">.</span></h1><span class="edition">PRECISION TUNER / 01</span></div><div class="header-right"><span class="privacy"><span class="tiny-dot"></span> LOCAL AUDIO ONLY</span><button class="settings-button" aria-label="Open settings" onclick={openSettings}>⚙</button></div></header>
  <main>
    <div class="instrument-top"><div><span class="eyebrow">THE RIGHT FREQUENCY.</span><p>A little tension. Perfect harmony.</p></div><span class="reference">A4 <strong>{a4}</strong> Hz</span></div>
    <section class="tuner-panel" aria-label="Guitar tuner">
      <div class="panel-top"><span class="section-label"><span class="tiny-dot"></span> {active ? status.toUpperCase() : 'INPUT STANDBY'}</span><span class="section-label">{mode.toUpperCase()} ENGINE</span></div>
      <div class="dial" role="img" aria-label={`Tuning dial, ${feedback}`}>
        <svg viewBox="0 0 660 310" aria-hidden="true" class="dial-svg"><path class="arc-track" d="M 78 268 A 252 252 0 0 1 582 268" />{#each Array.from({ length: 51 }, (_, i) => i) as i}<line x1={330 + 252 * Math.cos(Math.PI + i * Math.PI / 50)} y1={268 + 252 * Math.sin(Math.PI + i * Math.PI / 50)} x2={330 + (i % 5 === 0 ? 233 : 243) * Math.cos(Math.PI + i * Math.PI / 50)} y2={268 + (i % 5 === 0 ? 233 : 243) * Math.sin(Math.PI + i * Math.PI / 50)} class:major={i % 5 === 0} class:center={i === 25} />{/each}<path class="center-zone" d="M 306 17 A 252 252 0 0 1 354 17" /><line class="needle" style={needleStyle} x1="330" y1="33" x2="330" y2="70"/><text x="56" y="300">−50</text><text x="330" y="54" text-anchor="middle">0</text><text x="590" y="300">+50</text></svg>
        <div class="note-readout"><span class:standby={!tuner.note} class="note">{tuner.note ?? '—'}{tuner.midi === null ? '' : Math.floor(tuner.midi / 12) - 1}</span><span data-testid="detected-frequency" class="frequency">{tuner.frequency === null ? '—' : tuner.frequency.toFixed(2)} Hz</span><span class="cents">{tuner.cents === null ? '—' : `${tuner.cents > 0 ? '+' : ''}${tuner.cents.toFixed(1)}`} <small>CENTS</small></span></div>
        <span class="dial-side flat">♭<small>FLAT</small></span><span class="dial-side sharp">♯<small>SHARP</small></span>
      </div>
      <div class="feedback" data-testid="tuning-feedback">{feedback}</div><p class="feedback-hint">{statusMessage || (active ? 'Pluck one string at a time.' : 'Start listening, then pluck a single string.')}</p>
      <div class="string-section"><div class="string-heading"><select class="preset-select" aria-label="Tuning preset" bind:value={tuning} onchange={chooseTuning}><option value="standard">Standard · E A D G B E</option><option value="drop-d">Drop D · D A D G B E</option><option value="half-step">Half-step down</option><option value="dadgad">DADGAD</option><option value="chromatic">Chromatic</option></select><button class="auto-button" class:active={selectedString === null} onclick={() => selectedString = null} aria-pressed={selectedString === null}>Auto detect</button></div>{#if tuning === 'chromatic'}<div class="chromatic-message"><strong>All notes. Any instrument.</strong><span>Listening across the chromatic scale.</span></div>{:else}<div class="strings">{#each targets as midi, i}<button class="string" class:selected={selectedString === i} aria-pressed={selectedString === i} onclick={() => chooseString(i)} aria-label={`Lock string ${6-i}: ${noteName(midi)}`}><span class="string-number">0{6-i}</span><span class="string-wire" style={`--weight:${3-i*0.35}px`}></span><strong>{noteName(midi).slice(0,-1)}<sub>{noteName(midi).slice(-1)}</sub></strong><span class="string-frequency">{frequencyForMidi(midi,a4).toFixed(2)} <small>Hz</small></span></button>{/each}</div>{/if}</div>
    </section>
    <section class="spectrum-section" aria-label="Frequency spectrum"><div class="spectrum-heading"><span class="section-label">SPECTRAL VIEW</span><span class="spectrum-legend"><i></i> FUNDAMENTAL <i></i> HARMONICS</span></div><div class="spectrum-empty"><span>{frame ? 'Live signal / harmonics' : 'Sound becomes visible here.'}</span><div class="spectrum-grid"></div></div><div class="spectrum-axis"><span>40 Hz</span><span>100</span><span>250</span><span>500</span><span>1k</span><span>2k</span><span>5k</span></div></section>
    <div class="transport"><div class="input-info"><span class="input-icon">◉</span><div><strong>{active ? `Microphone active · ${backend}` : 'Microphone is off'}</strong><span>Your sound stays on this device.</span></div></div><button class="start-button" aria-label={active ? 'Stop tuning' : 'Start tuning'} onclick={toggle}><span class="power-icon" aria-hidden="true">◉</span> {active ? 'Stop tuning' : 'Start tuning'} <span class="button-arrow" aria-hidden="true">↗</span></button></div>
  </main>
  <footer><span>LESS GUESSWORK. MORE MUSIC.</span><span>BUILT TO LISTEN. NEVER TO RECORD.</span></footer>
</div>
{#if settingsOpen}<SettingsSheet bind:dialog={settingsDialog} bind:a4 bind:mode bind:deviceId {devices} {backend} {reason} {processingMs} {sampleRate} {active} onchange={persist} />{/if}
{#if !active && status !== 'requesting'}<div class="mobile-transport"><button class="start-button" aria-label="Start tuning" onclick={toggle}><span class="power-icon" aria-hidden="true">◉</span> Start tuning <span class="button-arrow" aria-hidden="true">↗</span></button></div>{/if}
