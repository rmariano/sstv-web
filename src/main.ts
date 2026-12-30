import './style.css';
import { decodeAudioFile } from './audio/file-input';
import { listAudioInputs, startMicCapture, type MicSession } from './audio/mic-input';
import { createTestCardRgba, encodeSstvImage, encodeWavBuffer } from './dsp/encoder';
import { MODE_LIST, SSTV_MODES } from './dsp/modes';
import type {
  DecoderSettings,
  ModeId,
  WorkerInMessage,
  WorkerOutMessage,
} from './types';
import { GalleryView } from './ui/gallery';
import { ImageCanvasView } from './ui/image-canvas';
import { WaterfallView } from './ui/waterfall';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('Missing #app container');

const modeOptionsHtml = MODE_LIST.map(
  (m) => `<option value="${m.id}">${m.name} — ${m.width}×${m.height} (VIS ${m.visCode})</option>`,
).join('');

app.innerHTML = `
  <div class="app-shell">
    <header class="app-header">
      <div class="brand">
        <img class="brand-icon" src="./favicon.svg" alt="SSTV Web Decoder" />
        <div>
          <h1>SSTV Web Decoder</h1>
          <p>Slow-Scan Television receiver &amp; file decoder for Martin, Scottie, Robot &amp; PD modes</p>
        </div>
      </div>
      <div class="header-badges">
        <span class="privacy-pill" title="Zero uploads, zero backend — all DSP executes inside your browser">
          100% Client-Side
        </span>
        <span id="status-pill" class="status-pill" data-phase="idle">
          <span class="status-dot"></span>
          <span id="status-text">Idle — Ready</span>
        </span>
      </div>
    </header>

    <main class="workspace">
      <section class="viewer-col">
        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title">Decoded Image</h2>
            <span id="image-meta" class="mono-stat">No signal yet</span>
          </div>
          <div class="canvas-frame">
            <canvas id="image-canvas" width="640" height="480"></canvas>
          </div>
          <div class="progress-track">
            <div id="progress-fill" class="progress-fill"></div>
          </div>
          <div class="viewer-toolbar">
            <label class="checkbox-row">
              <input id="crisp-toggle" type="checkbox" checked />
              <span>Crisp pixels (nearest-neighbor)</span>
            </label>
            <div class="btn-row">
              <button id="redecode-btn" class="btn" disabled>Re-decode</button>
              <button id="download-btn" class="btn btn-primary" disabled>Download PNG</button>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title">Audio Waterfall &amp; Tuning Strip</h2>
            <span id="freq-readout" class="mono-stat">Peak: — Hz</span>
          </div>
          <div class="waterfall-wrap">
            <canvas id="ruler-canvas" width="760" height="26"></canvas>
            <canvas id="waterfall-canvas" width="760" height="112"></canvas>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title">Session Gallery</h2>
            <div class="btn-row" style="align-items:center;">
              <span id="gallery-count" class="count-badge">0</span>
              <button id="clear-gallery-btn" class="btn btn-sm">Clear</button>
            </div>
          </div>
          <div id="gallery-strip" class="gallery-strip"></div>
        </div>
      </section>

      <aside class="sidebar">
        <div class="panel">
          <div class="tabs" role="tablist">
            <button id="tab-upload" class="tab-btn active" role="tab" aria-selected="true">Upload Audio</button>
            <button id="tab-live" class="tab-btn" role="tab" aria-selected="false">Live Mic</button>
          </div>

          <div id="pane-upload" class="tab-pane active">
            <div id="dropzone" class="dropzone" tabindex="0">
              <strong>Drop SSTV audio file here</strong>
              <span>or click to pick WAV, MP3, OGG, M4A, or FLAC</span>
              <input id="file-input" type="file" accept="audio/*,.wav,.mp3,.ogg,.m4a,.flac" class="hidden" />
            </div>
            <div id="file-info" class="file-info hidden"></div>
            <audio id="audio-preview" class="audio-preview hidden" controls></audio>
            <div class="btn-row">
              <button id="decode-file-btn" class="btn btn-primary" style="flex:1;" disabled>Decode File</button>
              <button id="reset-btn" class="btn">Reset</button>
            </div>

            <div class="demo-box">
              <p class="hint-text">No SSTV recording handy? Synthesize a test card locally and run it through the full DSP pipeline:</p>
              <div class="btn-row">
                <button id="demo-robot36" class="btn btn-sm" style="flex:1;">Demo Robot 36</button>
                <button id="demo-martin2" class="btn btn-sm" style="flex:1;">Demo Martin M2</button>
              </div>
              <div class="btn-row">
                <button id="demo-scottie2" class="btn btn-sm" style="flex:1;">Demo Scottie S2</button>
                <button id="demo-wav" class="btn btn-sm" style="flex:1;">Save Sample WAV</button>
              </div>
            </div>
          </div>

          <div id="pane-live" class="tab-pane">
            <div class="field">
              <label class="field-label" for="mic-select"><span>Audio Input Device</span></label>
              <select id="mic-select">
                <option value="">Default Microphone</option>
              </select>
            </div>

            <div class="field">
              <div class="field-label">
                <span>Input Level (RMS)</span>
                <code id="level-readout">0%</code>
              </div>
              <div class="meter-track">
                <div id="level-fill" class="meter-fill"></div>
              </div>
            </div>

            <label class="checkbox-row">
              <input id="auto-restart-toggle" type="checkbox" checked />
              <span>Keep listening for next VIS header</span>
            </label>

            <div class="btn-row">
              <button id="mic-start-btn" class="btn btn-primary" style="flex:1;">Start Listening</button>
              <button id="mic-stop-btn" class="btn btn-danger hidden" style="flex:1;">Stop</button>
            </div>

            <button id="force-trigger-btn" class="btn btn-full" disabled>
              Force Trigger (manual mode)
            </button>

            <p class="hint-text">
              Echo cancellation, noise suppression, and auto-gain are disabled automatically to keep the 1100–2300 Hz FM tones clean. Requires HTTPS (built into GitHub Pages).
            </p>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title">Decoder Settings</h2>
            <button id="reset-sliders-btn" class="btn btn-sm">Zero</button>
          </div>

          <div style="display:flex; flex-direction:column; gap:12px;">
            <div class="field">
              <label class="field-label" for="mode-select"><span>SSTV Mode</span></label>
              <select id="mode-select">
                <option value="auto">Auto-detect via VIS header</option>
                ${modeOptionsHtml}
              </select>
            </div>

            <div class="field">
              <div class="field-label">
                <span>Slant Correction</span>
                <code id="slant-val">0.00%</code>
              </div>
              <input id="slant-slider" type="range" min="-2" max="2" step="0.02" value="0" />
            </div>

            <div id="slant-suggestion" class="slant-callout hidden">
              <span id="slant-suggestion-text">Detected drift: +0.00%</span>
              <button id="apply-slant-btn" class="btn btn-sm">Apply</button>
            </div>

            <div class="field">
              <div class="field-label">
                <span>Horizontal Phase Shift</span>
                <code id="phase-val">0 px</code>
              </div>
              <input id="phase-slider" type="range" min="-160" max="160" step="1" value="0" />
            </div>

            <div class="field">
              <div class="field-label">
                <span>Frequency Offset</span>
                <code id="offset-val">0 Hz</code>
              </div>
              <input id="offset-slider" type="range" min="-150" max="150" step="5" value="0" />
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title">Decoder Log</h2>
          </div>
          <div id="log-list" class="log-list">
            <div class="log-entry">Decoder ready. 100% client-side DSP worker initialized on demand.</div>
          </div>
        </div>
      </aside>
    </main>
  </div>
`;

// DOM references
const statusPill = document.querySelector<HTMLSpanElement>('#status-pill')!;
const statusText = document.querySelector<HTMLSpanElement>('#status-text')!;
const imageMeta = document.querySelector<HTMLSpanElement>('#image-meta')!;
const freqReadout = document.querySelector<HTMLSpanElement>('#freq-readout')!;
const progressFill = document.querySelector<HTMLDivElement>('#progress-fill')!;
const crispToggle = document.querySelector<HTMLInputElement>('#crisp-toggle')!;
const redecodeBtn = document.querySelector<HTMLButtonElement>('#redecode-btn')!;
const downloadBtn = document.querySelector<HTMLButtonElement>('#download-btn')!;

const tabUpload = document.querySelector<HTMLButtonElement>('#tab-upload')!;
const tabLive = document.querySelector<HTMLButtonElement>('#tab-live')!;
const paneUpload = document.querySelector<HTMLDivElement>('#pane-upload')!;
const paneLive = document.querySelector<HTMLDivElement>('#pane-live')!;

const dropzone = document.querySelector<HTMLDivElement>('#dropzone')!;
const fileInput = document.querySelector<HTMLInputElement>('#file-input')!;
const fileInfo = document.querySelector<HTMLDivElement>('#file-info')!;
const audioPreview = document.querySelector<HTMLAudioElement>('#audio-preview')!;
const decodeFileBtn = document.querySelector<HTMLButtonElement>('#decode-file-btn')!;
const resetBtn = document.querySelector<HTMLButtonElement>('#reset-btn')!;

const micSelect = document.querySelector<HTMLSelectElement>('#mic-select')!;
const levelFill = document.querySelector<HTMLDivElement>('#level-fill')!;
const levelReadout = document.querySelector<HTMLElement>('#level-readout')!;
const autoRestartToggle = document.querySelector<HTMLInputElement>('#auto-restart-toggle')!;
const micStartBtn = document.querySelector<HTMLButtonElement>('#mic-start-btn')!;
const micStopBtn = document.querySelector<HTMLButtonElement>('#mic-stop-btn')!;
const forceTriggerBtn = document.querySelector<HTMLButtonElement>('#force-trigger-btn')!;

const modeSelect = document.querySelector<HTMLSelectElement>('#mode-select')!;
const slantSlider = document.querySelector<HTMLInputElement>('#slant-slider')!;
const slantVal = document.querySelector<HTMLElement>('#slant-val')!;
const slantSuggestion = document.querySelector<HTMLDivElement>('#slant-suggestion')!;
const slantSuggestionText = document.querySelector<HTMLSpanElement>('#slant-suggestion-text')!;
const applySlantBtn = document.querySelector<HTMLButtonElement>('#apply-slant-btn')!;
const phaseSlider = document.querySelector<HTMLInputElement>('#phase-slider')!;
const phaseVal = document.querySelector<HTMLElement>('#phase-val')!;
const offsetSlider = document.querySelector<HTMLInputElement>('#offset-slider')!;
const offsetVal = document.querySelector<HTMLElement>('#offset-val')!;
const resetSlidersBtn = document.querySelector<HTMLButtonElement>('#reset-sliders-btn')!;
const clearGalleryBtn = document.querySelector<HTMLButtonElement>('#clear-gallery-btn')!;
const logList = document.querySelector<HTMLDivElement>('#log-list')!;

// Views
const imageCanvas = new ImageCanvasView(document.querySelector<HTMLCanvasElement>('#image-canvas')!);
const waterfall = new WaterfallView(
  document.querySelector<HTMLCanvasElement>('#waterfall-canvas')!,
  document.querySelector<HTMLCanvasElement>('#ruler-canvas')!,
);
const gallery = new GalleryView(
  document.querySelector<HTMLDivElement>('#gallery-strip')!,
  document.querySelector<HTMLSpanElement>('#gallery-count')!,
  (item) => {
    imageCanvas.drawFullImage(item.width, item.height, item.rgba, item.mode);
    imageMeta.textContent = `${item.mode.name} · ${item.width}×${item.height}`;
    progressFill.style.width = '100%';
    downloadBtn.disabled = false;
  },
);

// App state
let worker: Worker | null = null;
let micSession: MicSession | null = null;
let selectedFile: File | null = null;
let previewObjectUrl: string | null = null;
let hasHistory = false;
let lastEstimatedSlantPct = 0;

function getSettings(): DecoderSettings {
  return {
    mode: modeSelect.value as 'auto' | ModeId,
    slantPct: Number(slantSlider.value),
    phasePx: Number(phaseSlider.value),
    freqOffsetHz: Number(offsetSlider.value),
    autoRestart: autoRestartToggle.checked,
    autoSlant: true,
  };
}

function addLog(text: string, level: 'info' | 'warn' | 'error' = 'info'): void {
  const row = document.createElement('div');
  row.className = `log-entry ${level}`;
  const time = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  row.textContent = `[${time}] ${text}`;
  logList.appendChild(row);
  while (logList.children.length > 60) {
    logList.removeChild(logList.firstChild!);
  }
  logList.scrollTop = logList.scrollHeight;
}

function setStatus(phase: string, message: string): void {
  statusPill.dataset.phase = phase;
  statusText.textContent = message;
}

function sendToWorker(msg: WorkerInMessage, transfer?: Transferable[]): void {
  if (!worker) ensureWorker();
  if (transfer && transfer.length > 0) {
    worker!.postMessage(msg, transfer);
  } else {
    worker!.postMessage(msg);
  }
}

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./dsp/worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
    const msg = event.data;
    switch (msg.type) {
      case 'status': {
        setStatus(msg.phase, msg.message);
        if (msg.estimatedSlantPct !== undefined && Math.abs(msg.estimatedSlantPct) >= 0.04) {
          lastEstimatedSlantPct = msg.estimatedSlantPct;
          slantSuggestionText.textContent = `Detected drift: ${msg.estimatedSlantPct >= 0 ? '+' : ''}${msg.estimatedSlantPct.toFixed(2)}%`;
          slantSuggestion.classList.remove('hidden');
        }
        break;
      }

      case 'imageStart': {
        imageCanvas.beginImage(msg.mode);
        imageMeta.textContent =
          msg.visCode !== undefined
            ? `${msg.mode.name} · ${msg.mode.width}×${msg.mode.height} · VIS ${msg.visCode}`
            : `${msg.mode.name} · ${msg.mode.width}×${msg.mode.height}`;
        progressFill.style.width = '0%';
        downloadBtn.disabled = false;
        redecodeBtn.disabled = false;
        hasHistory = true;
        break;
      }

      case 'scanline': {
        imageCanvas.drawScanline(msg.y, msg.width, msg.rgba);
        progressFill.style.width = `${Math.round(msg.progress * 100)}%`;
        break;
      }

      case 'imageComplete': {
        progressFill.style.width = '100%';
        downloadBtn.disabled = false;
        redecodeBtn.disabled = false;
        hasHistory = true;
        gallery.add(msg.mode, msg.rgba);
        if (Math.abs(msg.estimatedSlantPct) >= 0.04) {
          lastEstimatedSlantPct = msg.estimatedSlantPct;
          slantSuggestionText.textContent = `Detected drift: ${msg.estimatedSlantPct >= 0 ? '+' : ''}${msg.estimatedSlantPct.toFixed(2)}%`;
          slantSuggestion.classList.remove('hidden');
        }
        addLog(
          `Completed ${msg.mode.name} (${msg.mode.width}×${msg.mode.height}) in ${(msg.durationMs / 1000).toFixed(2)} s`,
        );
        break;
      }

      case 'spectrum': {
        waterfall.pushFrame(msg.frame);
        const pct = Math.round(msg.frame.rms * 100);
        levelFill.style.width = `${pct}%`;
        levelReadout.textContent = `${pct}%`;
        freqReadout.textContent =
          msg.frame.rms > 0.02
            ? `Peak: ${Math.round(msg.frame.peakHz)} Hz`
            : 'Peak: — Hz';
        break;
      }

      case 'log': {
        addLog(msg.text, msg.level);
        break;
      }
    }
  };
  worker.onerror = (err) => {
    addLog(`Worker error: ${err.message}`, 'error');
    setStatus('idle', 'Decoder error');
  };
  return worker;
}

async function feedSamplesToWorker(samples: Float32Array, sampleRate: number, label: string): Promise<void> {
  await stopMicIfRunning();
  waterfall.clear();
  slantSuggestion.classList.add('hidden');
  hasHistory = true;
  redecodeBtn.disabled = false;

  ensureWorker();
  sendToWorker({
    type: 'init',
    sampleRate,
    isLive: false,
    settings: getSettings(),
  });

  addLog(`Decoding ${label} (${(samples.length / sampleRate).toFixed(1)} s @ ${sampleRate} Hz)…`);

  // Stream in chunks so UI stays silky responsive and waterfall updates smoothly
  const chunkSize = Math.max(4096, Math.round(sampleRate * 0.5));
  for (let offset = 0; offset < samples.length; offset += chunkSize) {
    const slice = samples.slice(offset, Math.min(samples.length, offset + chunkSize));
    sendToWorker({ type: 'audio', samples: slice }, [slice.buffer]);
    // Yield briefly between chunks
    if (offset % (chunkSize * 4) === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  sendToWorker({ type: 'end' });
}

async function refreshMicDevices(): Promise<void> {
  const devices = await listAudioInputs();
  const prev = micSelect.value;
  micSelect.innerHTML = '<option value="">Default Microphone</option>';
  devices.forEach((d, idx) => {
    const opt = document.createElement('option');
    opt.value = d.deviceId;
    opt.textContent = d.label || `Audio Input ${idx + 1}`;
    micSelect.appendChild(opt);
  });
  if (prev) micSelect.value = prev;
}

async function stopMicIfRunning(): Promise<void> {
  if (!micSession) return;
  await micSession.stop();
  micSession = null;
  micStartBtn.classList.remove('hidden');
  micStopBtn.classList.add('hidden');
  forceTriggerBtn.disabled = true;
  levelFill.style.width = '0%';
  levelReadout.textContent = '0%';
}

function selectFile(file: File): void {
  selectedFile = file;
  fileInfo.textContent = `${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
  fileInfo.classList.remove('hidden');
  decodeFileBtn.disabled = false;

  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = URL.createObjectURL(file);
  audioPreview.src = previewObjectUrl;
  audioPreview.classList.remove('hidden');
}

// Tabs
tabUpload.addEventListener('click', () => {
  tabUpload.classList.add('active');
  tabLive.classList.remove('active');
  paneUpload.classList.add('active');
  paneLive.classList.remove('active');
});

tabLive.addEventListener('click', () => {
  tabLive.classList.add('active');
  tabUpload.classList.remove('active');
  paneLive.classList.add('active');
  paneUpload.classList.remove('active');
  refreshMicDevices().catch(() => {});
});

// File upload & drag/drop
dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) selectFile(file);
});
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) selectFile(file);
});

decodeFileBtn.addEventListener('click', async () => {
  if (!selectedFile) return;
  decodeFileBtn.disabled = true;
  try {
    setStatus('listening', `Decoding ${selectedFile.name}…`);
    const decoded = await decodeAudioFile(selectedFile);
    await feedSamplesToWorker(decoded.samples, decoded.sampleRate, selectedFile.name);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog(`Could not decode audio file: ${msg}`, 'error');
    setStatus('idle', 'Audio decode error');
  } finally {
    decodeFileBtn.disabled = false;
  }
});

// Built-in client-side demo signals
async function runDemo(modeId: ModeId): Promise<void> {
  const spec = SSTV_MODES[modeId];
  const sampleRate = 24000;
  setStatus('listening', `Synthesizing ${spec.name} demo signal…`);
  await new Promise((r) => setTimeout(r, 15));
  const card = createTestCardRgba(spec.width, spec.height);
  const samples = encodeSstvImage(modeId, card, {
    sampleRate,
    noiseAmp: 0.025,
    leadSilenceMs: 120,
  });
  modeSelect.value = 'auto';
  await feedSamplesToWorker(samples, sampleRate, `Synthetic ${spec.name} demo`);
}

document.querySelector('#demo-robot36')!.addEventListener('click', () => runDemo('robot36'));
document.querySelector('#demo-martin2')!.addEventListener('click', () => runDemo('martin2'));
document.querySelector('#demo-scottie2')!.addEventListener('click', () => runDemo('scottie2'));
document.querySelector('#demo-wav')!.addEventListener('click', () => {
  const modeId: ModeId = modeSelect.value === 'auto' ? 'robot36' : (modeSelect.value as ModeId);
  const spec = SSTV_MODES[modeId];
  const sampleRate = 24000;
  const card = createTestCardRgba(spec.width, spec.height);
  const samples = encodeSstvImage(modeId, card, { sampleRate, noiseAmp: 0.015 });
  const wav = encodeWavBuffer(samples, sampleRate);
  const blob = new Blob([wav], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sstv-sample-${modeId}.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  addLog(`Downloaded sample WAV: sstv-sample-${modeId}.wav`);
});

// Live mic controls
micStartBtn.addEventListener('click', async () => {
  try {
    waterfall.clear();
    slantSuggestion.classList.add('hidden');
    micStartBtn.disabled = true;

    const session = await startMicCapture(
      (chunk) => {
        sendToWorker({ type: 'audio', samples: chunk }, [chunk.buffer]);
      },
      micSelect.value || undefined,
    );
    micSession = session;
    await refreshMicDevices();

    ensureWorker();
    sendToWorker({
      type: 'init',
      sampleRate: session.sampleRate,
      isLive: true,
      settings: getSettings(),
    });

    micStartBtn.classList.add('hidden');
    micStopBtn.classList.remove('hidden');
    forceTriggerBtn.disabled = false;
    addLog(`Live listening on "${session.deviceLabel}" (${session.sampleRate} Hz, raw audio)`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog(`Microphone error: ${msg}`, 'error');
    setStatus('idle', 'Mic permission denied or unavailable');
  } finally {
    micStartBtn.disabled = false;
  }
});

micStopBtn.addEventListener('click', async () => {
  await stopMicIfRunning();
  sendToWorker({ type: 'end' });
  setStatus('idle', 'Stopped listening');
  addLog('Stopped live microphone capture.');
});

forceTriggerBtn.addEventListener('click', () => {
  if (modeSelect.value === 'auto') {
    addLog('Select a specific SSTV mode before clicking Force Trigger.', 'warn');
    modeSelect.focus();
    return;
  }
  sendToWorker({ type: 'forceStart', mode: modeSelect.value as ModeId });
  addLog(`Manually triggered ${SSTV_MODES[modeSelect.value as ModeId].name}.`);
});

// Settings & post-processing sliders
function syncSliderLabels(): void {
  const sl = Number(slantSlider.value);
  slantVal.textContent = `${sl >= 0 ? '+' : ''}${sl.toFixed(2)}%`;
  const ph = Number(phaseSlider.value);
  phaseVal.textContent = `${ph >= 0 ? '+' : ''}${ph} px`;
  const of = Number(offsetSlider.value);
  offsetVal.textContent = `${of >= 0 ? '+' : ''}${of} Hz`;
}

slantSlider.addEventListener('input', syncSliderLabels);
phaseSlider.addEventListener('input', syncSliderLabels);
offsetSlider.addEventListener('input', () => {
  syncSliderLabels();
  sendToWorker({ type: 'settings', settings: getSettings() });
});

autoRestartToggle.addEventListener('change', () => {
  sendToWorker({ type: 'settings', settings: getSettings() });
});

modeSelect.addEventListener('change', () => {
  sendToWorker({ type: 'settings', settings: getSettings() });
});

redecodeBtn.addEventListener('click', () => {
  if (!hasHistory) return;
  sendToWorker({ type: 'redecode', settings: getSettings() });
});

slantSlider.addEventListener('change', () => {
  if (hasHistory && !micSession) {
    sendToWorker({ type: 'redecode', settings: getSettings() });
  }
});

phaseSlider.addEventListener('change', () => {
  if (hasHistory && !micSession) {
    sendToWorker({ type: 'redecode', settings: getSettings() });
  }
});

applySlantBtn.addEventListener('click', () => {
  // Set directly to total detected TX drift relative to nominal mode timing
  const compensated = Math.max(-2, Math.min(2, lastEstimatedSlantPct));
  slantSlider.value = compensated.toFixed(2);
  syncSliderLabels();
  slantSuggestion.classList.add('hidden');
  if (hasHistory) {
    sendToWorker({ type: 'redecode', settings: getSettings() });
  }
});

resetSlidersBtn.addEventListener('click', () => {
  slantSlider.value = '0';
  phaseSlider.value = '0';
  offsetSlider.value = '0';
  syncSliderLabels();
  sendToWorker({ type: 'settings', settings: getSettings() });
  if (hasHistory && !micSession) {
    sendToWorker({ type: 'redecode', settings: getSettings() });
  }
});

crispToggle.addEventListener('change', () => {
  imageCanvas.setCrispRendering(crispToggle.checked);
});
imageCanvas.setCrispRendering(crispToggle.checked);

downloadBtn.addEventListener('click', () => imageCanvas.exportPng());
clearGalleryBtn.addEventListener('click', () => gallery.clear());

resetBtn.addEventListener('click', async () => {
  await stopMicIfRunning();
  sendToWorker({ type: 'reset' });
  imageCanvas.showPlaceholder();
  waterfall.clear();
  progressFill.style.width = '0%';
  imageMeta.textContent = 'No signal yet';
  downloadBtn.disabled = true;
  redecodeBtn.disabled = true;
  slantSuggestion.classList.add('hidden');
  hasHistory = false;
});
