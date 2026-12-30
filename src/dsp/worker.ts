import { FmDemodulator } from './demodulator';
import { SstvImageDecoder } from './decoder';
import { SSTV_MODES } from './modes';
import { VisDetector } from './vis-detector';
import type {
  DecoderSettings,
  ModeId,
  SstvModeSpec,
  WorkerInMessage,
  WorkerOutMessage,
} from '../types';

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: WorkerOutMessage, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    ctx.postMessage(msg, transfer);
  } else {
    ctx.postMessage(msg);
  }
}

/**
 * Dynamic Float32Array buffer holding demodulated instantaneous frequency samples
 * for the current recording or active live transmission.
 * Enables instant re-decoding when the user tweaks Slant, Phase, or Mode!
 */
class GrowableFloat32 {
  private buf: Float32Array;
  private len = 0;

  constructor(initialCapacity = 12000 * 60) {
    this.buf = new Float32Array(initialCapacity);
  }

  get length(): number {
    return this.len;
  }

  clear(): void {
    this.len = 0;
  }

  append(chunk: Float32Array): void {
    if (this.len + chunk.length > this.buf.length) {
      let nextCap = this.buf.length * 2;
      while (nextCap < this.len + chunk.length) nextCap *= 2;
      const grown = new Float32Array(nextCap);
      grown.set(this.buf.subarray(0, this.len));
      this.buf = grown;
    }
    this.buf.set(chunk, this.len);
    this.len += chunk.length;
  }

  view(): Float32Array {
    return this.buf.subarray(0, this.len);
  }

  /** Trim oldest samples (for live idle listening to bound memory). */
  trimFront(keepLast: number): number {
    if (this.len <= keepLast) return 0;
    const drop = this.len - keepLast;
    this.buf.copyWithin(0, drop, this.len);
    this.len = keepLast;
    return drop;
  }
}

let demod: FmDemodulator | null = null;
let visDetector: VisDetector | null = null;
let activeDecoder: SstvImageDecoder | null = null;
let isLive = false;
let internalRate = 12000;
let settings: DecoderSettings = {
  mode: 'auto',
  slantPct: 0,
  phasePx: 0,
  freqOffsetHz: 0,
  autoRestart: true,
  autoSlant: true,
};

const freqHistory = new GrowableFloat32(12000 * 120);
let imageStartSample = 0;
let lastVisCode: number | undefined;
let lastMode: SstvModeSpec | null = null;
let decodeStartedAtMs = 0;
let modeState: 'idle' | 'listening' | 'decoding' | 'complete' = 'idle';

function startDecoding(
  mode: SstvModeSpec,
  startSample: number,
  visCode?: number,
): void {
  imageStartSample = Math.max(0, startSample);
  lastVisCode = visCode;
  lastMode = mode;
  decodeStartedAtMs = performance.now();
  modeState = 'decoding';

  activeDecoder = new SstvImageDecoder(mode, internalRate, {
    startSample: imageStartSample,
    slantPct: settings.slantPct,
    phasePx: settings.phasePx,
    useSyncTracking: true,
  });

  post({
    type: 'imageStart',
    mode,
    visCode,
  });

  post({
    type: 'status',
    phase: 'decoding',
    message: visCode !== undefined
      ? `VIS ${visCode} (0x${visCode.toString(16).toUpperCase()}) → Decoding ${mode.name}`
      : `Decoding ${mode.name}`,
    modeId: mode.id,
    visCode,
    line: 0,
    totalLines: mode.height,
  });
}

function flushActiveDecoder(forceEnd: boolean): void {
  if (!activeDecoder) return;
  const view = freqHistory.view();
  const decoded = activeDecoder.processAvailable(view, forceEnd, (row) => {
    post(
      {
        type: 'scanline',
        y: row.y,
        width: row.width,
        rgba: row.rgba,
        progress: row.progress,
      },
      [row.rgba.buffer],
    );
  });

  const estSlant = activeDecoder.getEstimatedSlantPct();
  if (decoded > 0 && !activeDecoder.isComplete()) {
    const line = Math.min(
      activeDecoder.mode.height,
      activeDecoder.getCurrentUnit() * activeDecoder.mode.rowsPerLine,
    );
    post({
      type: 'status',
      phase: 'decoding',
      message: `Decoding ${activeDecoder.mode.name} — line ${line}/${activeDecoder.mode.height}`,
      modeId: activeDecoder.mode.id,
      visCode: lastVisCode,
      line,
      totalLines: activeDecoder.mode.height,
      estimatedSlantPct: estSlant,
    });
  }

  if (activeDecoder.isComplete() || forceEnd) {
    const finished = activeDecoder;
    const endCursor = finished.getCursorSample();
    const durationMs = Math.round(performance.now() - decodeStartedAtMs);
    const fullCopy = finished.rgba.slice();

    post(
      {
        type: 'imageComplete',
        mode: finished.mode,
        estimatedSlantPct: estSlant,
        durationMs,
        rgba: fullCopy,
      },
      [fullCopy.buffer],
    );

    activeDecoder = null;
    if (isLive && settings.autoRestart && !forceEnd) {
      // Keep listening for the next transmission after a brief trim
      const maxKeep = Math.round(internalRate * 240);
      const dropped = freqHistory.trimFront(maxKeep);
      imageStartSample = Math.max(0, imageStartSample - dropped);
      const resumeAt = Math.max(0, Math.min(freqHistory.length, endCursor - dropped));
      visDetector?.reset(resumeAt);
      modeState = 'listening';
      post({
        type: 'status',
        phase: 'listening',
        message: `Finished ${finished.mode.name}. Waiting for next VIS header…`,
        modeId: finished.mode.id,
        estimatedSlantPct: estSlant,
      });
    } else {
      modeState = 'complete';
      post({
        type: 'status',
        phase: 'complete',
        message: `Decoded ${finished.mode.name} (${finished.mode.width}×${finished.mode.height})`,
        modeId: finished.mode.id,
        visCode: lastVisCode,
        line: finished.mode.height,
        totalLines: finished.mode.height,
        estimatedSlantPct: estSlant,
      });
    }
  }
}

function redecodeFromHistory(nextSettings: DecoderSettings): void {
  settings = { ...nextSettings };
  const view = freqHistory.view();
  if (view.length === 0) return;

  let targetMode: SstvModeSpec | null = null;
  let startSample = imageStartSample;
  let visCode = lastVisCode;

  if (settings.mode !== 'auto') {
    targetMode = SSTV_MODES[settings.mode];
    if (!lastMode) {
      // Try finding VIS first so manual mode still aligns cleanly if a header exists
      const v = new VisDetector(internalRate);
      const hit = v.feed(view, 0);
      startSample = hit ? hit.endSampleIndex : 0;
      visCode = hit?.visCode;
    }
  } else {
    const v = new VisDetector(internalRate);
    const hit = v.feed(view, 0);
    if (hit?.mode) {
      targetMode = hit.mode;
      startSample = hit.endSampleIndex;
      visCode = hit.visCode;
    } else if (lastMode) {
      targetMode = lastMode;
    }
  }

  if (!targetMode) {
    post({
      type: 'status',
      phase: 'complete',
      message: 'No VIS header found. Select a mode manually to decode.',
    });
    return;
  }

  startDecoding(targetMode, startSample, visCode);
  flushActiveDecoder(true);
}

ctx.onmessage = (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;

  switch (msg.type) {
    case 'init': {
      isLive = msg.isLive;
      settings = { ...msg.settings };
      demod = new FmDemodulator(msg.sampleRate, {
        emitSpectrum: true,
        freqOffsetHz: settings.freqOffsetHz,
      });
      internalRate = demod.internalRate;
      visDetector = new VisDetector(internalRate);
      activeDecoder = null;
      freqHistory.clear();
      imageStartSample = 0;
      lastVisCode = undefined;
      lastMode = null;
      modeState = 'listening';

      if (settings.mode !== 'auto' && !isLive) {
        post({
          type: 'status',
          phase: 'listening',
          message: `Scanning audio for ${SSTV_MODES[settings.mode].name}…`,
          modeId: settings.mode,
        });
      } else {
        post({
          type: 'status',
          phase: 'listening',
          message: isLive
            ? 'Listening for SSTV VIS header…'
            : 'Demodulating uploaded audio & scanning for VIS header…',
        });
      }
      break;
    }

    case 'settings': {
      settings = { ...msg.settings };
      demod?.setFreqOffset(settings.freqOffsetHz);
      break;
    }

    case 'audio': {
      if (!demod || !visDetector) return;
      const chunk = demod.process(msg.samples);

      for (let i = 0; i < chunk.spectra.length; i++) {
        const frame = chunk.spectra[i];
        post({ type: 'spectrum', frame }, [frame.bins.buffer]);
      }

      if (chunk.freqs.length === 0) return;
      const prevLen = freqHistory.length;
      freqHistory.append(chunk.freqs);

      if (modeState === 'listening') {
        const visHit = visDetector.feed(freqHistory.view(), prevLen);
        if (visHit) {
          if (settings.mode !== 'auto') {
            startDecoding(SSTV_MODES[settings.mode], visHit.endSampleIndex, visHit.visCode);
          } else if (visHit.mode) {
            post({
              type: 'log',
              level: 'info',
              text: `Detected VIS ${visHit.visCode} (${visHit.mode.name}, parity ${visHit.parityValid ? 'ok' : 'recovered'})`,
            });
            startDecoding(visHit.mode, visHit.endSampleIndex, visHit.visCode);
          } else {
            post({
              type: 'log',
              level: 'warn',
              text: `Detected unsupported VIS code ${visHit.visCode} (0x${visHit.visCode.toString(16).toUpperCase()})`,
            });
          }
        } else if (isLive && freqHistory.length > internalRate * 15) {
          // Keep rolling 10 s history while idle in live mode to avoid growing RAM
          const drop = freqHistory.trimFront(Math.round(internalRate * 10));
          visDetector.reset(Math.max(0, visDetector.getSampleIndex() - drop));
        }
      }

      if (modeState === 'decoding' && activeDecoder) {
        flushActiveDecoder(false);
      }
      break;
    }

    case 'forceStart': {
      const modeId: ModeId | null =
        msg.mode ?? (settings.mode !== 'auto' ? settings.mode : null);
      if (!modeId) {
        post({
          type: 'log',
          level: 'warn',
          text: 'Choose a specific mode before using Force Trigger.',
        });
        return;
      }
      const startAt = Math.max(0, freqHistory.length - Math.round(internalRate * 0.25));
      startDecoding(SSTV_MODES[modeId], startAt);
      break;
    }

    case 'end': {
      if (modeState === 'decoding' && activeDecoder) {
        flushActiveDecoder(true);
      } else if (modeState === 'listening') {
        // File finished without finding a VIS header!
        if (settings.mode !== 'auto' && freqHistory.length > 0) {
          post({
            type: 'log',
            level: 'info',
            text: `No VIS header found — decoding from start as ${SSTV_MODES[settings.mode].name}.`,
          });
          startDecoding(SSTV_MODES[settings.mode], 0);
          flushActiveDecoder(true);
        } else {
          modeState = 'complete';
          post({
            type: 'status',
            phase: 'complete',
            message: 'No VIS header detected. Select a mode manually and click Re-decode.',
          });
        }
      }
      break;
    }

    case 'redecode': {
      redecodeFromHistory(msg.settings);
      break;
    }

    case 'reset': {
      demod?.reset();
      visDetector?.reset(0);
      activeDecoder = null;
      freqHistory.clear();
      imageStartSample = 0;
      lastVisCode = undefined;
      lastMode = null;
      modeState = 'idle';
      post({
        type: 'status',
        phase: 'idle',
        message: 'Ready. Upload audio or start live listening.',
      });
      break;
    }
  }
};
