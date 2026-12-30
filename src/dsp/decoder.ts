import { SSTV_FREQ, clampByte, freqToByte, ycbcrToRgb } from './modes';
import { SlantEstimator, findSyncPulse } from './sync-tracker';
import type { SstvModeSpec } from '../types';

export interface DecodedRowEvent {
  y: number;
  width: number;
  rgba: Uint8ClampedArray;
  progress: number;
}

export interface DecodeOptions {
  /** Sample index where image transmission starts (immediately after VIS stop bit). */
  startSample: number;
  /** Manual slant adjustment in percent (-2..+2). */
  slantPct?: number;
  /** Horizontal phase shift in pixels (-width/2..+width/2). */
  phasePx?: number;
  /** Enable per-line sync pulse tracking & slant estimation. */
  useSyncTracking?: boolean;
  /** Optional callback invoked as each row finishes decoding. */
  onRow?: (row: DecodedRowEvent) => void;
}

export interface DecodeResult {
  mode: SstvModeSpec;
  rgba: Uint8ClampedArray;
  estimatedSlantPct: number;
  linesDecoded: number;
  /** Sample index right after the last decoded line. */
  endSample: number;
}

/**
 * Sample a horizontal channel of duration `durationSamples` starting at `startSample`
 * by averaging the instantaneous frequency across each pixel interval.
 */
function sampleChannel(
  freqs: Float32Array,
  startSample: number,
  durationSamples: number,
  width: number,
  out: Float32Array,
  phasePx: number,
): void {
  const step = durationSamples / width;
  const maxIdx = freqs.length - 1;
  const shiftSamples = phasePx * step;

  for (let x = 0; x < width; x++) {
    const s0 = startSample + shiftSamples + x * step;
    const s1 = s0 + step;
    const i0 = Math.max(0, Math.min(maxIdx, Math.floor(s0)));
    const i1 = Math.max(i0 + 1, Math.min(freqs.length, Math.ceil(s1)));
    if (i1 <= i0) {
      out[x] = 0;
      continue;
    }
    let sum = 0;
    let count = 0;
    for (let i = i0; i < i1; i++) {
      sum += freqs[i];
      count++;
    }
    out[x] = count > 0 ? freqToByte(sum / count) : 0;
  }
}

/**
 * Mode-driven SSTV image decoder operating on a demodulated instantaneous-frequency buffer.
 * Supports Martin M1/M2, Scottie S1/S2, Robot 36/72, and PD120/PD180.
 */
export class SstvImageDecoder {
  readonly mode: SstvModeSpec;
  readonly sampleRate: number;
  readonly rgba: Uint8ClampedArray;

  private readonly startSample: number;
  private readonly slantFactor: number;
  private readonly phasePx: number;
  private readonly useSyncTracking: boolean;
  private readonly totalUnits: number;
  private readonly msToSamples: number;
  private readonly nominalLineSamples: number;

  private currentUnit = 0;
  private lineStart: number;
  private scottieSynced = false;
  private readonly slantEstimator = new SlantEstimator();
  private lastRobotCr: Float32Array | null = null;
  private lastRobotCb: Float32Array | null = null;
  private lastSyncOffset = 0;

  // Reusable row scratch buffers
  private readonly chA: Float32Array;
  private readonly chB: Float32Array;
  private readonly chC: Float32Array;
  private readonly chD: Float32Array;
  private readonly rowBuf0: Uint8ClampedArray;
  private readonly rowBuf1: Uint8ClampedArray;

  constructor(
    mode: SstvModeSpec,
    sampleRate: number,
    options: DecodeOptions,
  ) {
    this.mode = mode;
    this.sampleRate = sampleRate;
    this.startSample = options.startSample;
    const slantPct = options.slantPct ?? 0;
    this.slantFactor = 1 + slantPct / 100;
    this.phasePx = options.phasePx ?? 0;
    this.useSyncTracking = options.useSyncTracking ?? true;

    this.totalUnits = Math.floor(mode.height / mode.rowsPerLine);
    this.msToSamples = (sampleRate / 1000) * this.slantFactor;
    this.nominalLineSamples = mode.lineTotalMs * this.msToSamples;
    this.lineStart = options.startSample;

    this.rgba = new Uint8ClampedArray(mode.width * mode.height * 4);
    // Fill alpha channel opaque and RGB dark so undecoded rows stay visible
    for (let i = 3; i < this.rgba.length; i += 4) {
      this.rgba[i] = 255;
    }

    this.chA = new Float32Array(mode.width);
    this.chB = new Float32Array(mode.width);
    this.chC = new Float32Array(mode.width);
    this.chD = new Float32Array(mode.width);
    this.rowBuf0 = new Uint8ClampedArray(mode.width * 4);
    this.rowBuf1 = new Uint8ClampedArray(mode.width * 4);
  }

  isComplete(): boolean {
    return this.currentUnit >= this.totalUnits;
  }

  getCurrentUnit(): number {
    return this.currentUnit;
  }

  getTotalUnits(): number {
    return this.totalUnits;
  }

  getEstimatedSlantPct(): number {
    return this.slantEstimator.estimateSlantPct(this.mode.lineTotalMs * (this.sampleRate / 1000)) ?? 0;
  }

  getCursorSample(): number {
    return Math.round(this.lineStart);
  }

  /**
   * Decode as many complete scanlines as are currently available in `freqs`.
   * Calls `onRow` for each newly decoded image row.
   */
  processAvailable(
    freqs: Float32Array,
    flush = false,
    onRow?: (row: DecodedRowEvent) => void,
  ): number {
    let decodedCount = 0;
    const lineSamples = this.nominalLineSamples;
    const syncLen = this.mode.syncMs * this.msToSamples;
    const searchMargin = Math.max(syncLen * 1.5, this.sampleRate * 0.012);

    // Scottie begins with a single leading 9.0 ms sync pulse before line 0
    if (this.mode.family === 'scottie' && !this.scottieSynced) {
      const needed = syncLen + searchMargin * 2;
      if (!flush && this.lineStart + needed > freqs.length) return 0;
      if (this.useSyncTracking) {
        const match = findSyncPulse(
          freqs,
          this.lineStart - searchMargin * 0.5,
          this.lineStart + syncLen + searchMargin * 1.5,
          syncLen,
          this.lineStart,
        );
        if (match) {
          this.lineStart = match.endIndex;
        } else {
          this.lineStart += syncLen;
        }
      } else {
        this.lineStart += syncLen;
      }
      this.scottieSynced = true;
    }

    while (this.currentUnit < this.totalUnits) {
      const unitEnd = this.lineStart + lineSamples + (this.useSyncTracking ? searchMargin : 0);
      if (!flush && unitEnd > freqs.length) {
        break;
      }
      if (flush && this.lineStart >= freqs.length) {
        break;
      }

      if (this.mode.family === 'scottie') {
        this.decodeScottieLine(freqs, searchMargin, syncLen, onRow);
      } else if (this.mode.family === 'martin') {
        this.decodeMartinLine(freqs, searchMargin, syncLen, onRow);
      } else if (this.mode.family === 'robot36') {
        this.decodeRobot36Line(freqs, searchMargin, syncLen, onRow);
      } else if (this.mode.family === 'robot72') {
        this.decodeRobot72Line(freqs, searchMargin, syncLen, onRow);
      } else {
        this.decodePdPair(freqs, searchMargin, syncLen, onRow);
      }

      this.currentUnit++;
      decodedCount++;
    }

    return decodedCount;
  }

  private alignToSync(
    freqs: Float32Array,
    expectedStart: number,
    searchMargin: number,
    syncLen: number,
  ): number {
    if (!this.useSyncTracking) return expectedStart;
    const match = findSyncPulse(
      freqs,
      expectedStart - searchMargin,
      expectedStart + searchMargin,
      syncLen,
      expectedStart,
    );
    if (match) {
      const nominalStart =
        this.startSample + this.currentUnit * (this.mode.lineTotalMs * (this.sampleRate / 1000));
      const err = match.startIndex - nominalStart;
      // Record clean observations for slant estimation (skip huge jumps)
      if (Math.abs(err - this.lastSyncOffset) < searchMargin * 0.75 || this.currentUnit === 0) {
        this.slantEstimator.addObservation(this.currentUnit, err);
        this.lastSyncOffset = err;
      }
      return match.startIndex;
    }
    return expectedStart;
  }

  private decodeMartinLine(
    freqs: Float32Array,
    searchMargin: number,
    syncLen: number,
    onRow?: (row: DecodedRowEvent) => void,
  ): void {
    const m = this.mode;
    const s = this.alignToSync(freqs, this.lineStart, searchMargin, syncLen);
    const porch = m.porchMs * this.msToSamples;
    const sep = m.sepMs * this.msToSamples;
    const scan = m.scanMs * this.msToSamples;

    const gStart = s + syncLen + porch;
    const bStart = gStart + scan + sep;
    const rStart = bStart + scan + sep;

    sampleChannel(freqs, gStart, scan, m.width, this.chA, this.phasePx);
    sampleChannel(freqs, bStart, scan, m.width, this.chB, this.phasePx);
    sampleChannel(freqs, rStart, scan, m.width, this.chC, this.phasePx);

    const y = this.currentUnit;
    this.writeRgbRow(y, this.chC, this.chA, this.chB, onRow);
    this.lineStart = s + this.nominalLineSamples;
  }

  private decodeScottieLine(
    freqs: Float32Array,
    searchMargin: number,
    syncLen: number,
    onRow?: (row: DecodedRowEvent) => void,
  ): void {
    const m = this.mode;
    const sep = m.sepMs * this.msToSamples;
    const porch = m.porchMs * this.msToSamples;
    const scan = m.scanMs * this.msToSamples;

    // In Scottie, sync sits AFTER Blue and BEFORE Red!
    const gStart = this.lineStart + sep;
    const bStart = gStart + scan + sep;
    const expectedRedSync = bStart + scan;

    let redSyncStart = expectedRedSync;
    if (this.useSyncTracking) {
      const match = findSyncPulse(
        freqs,
        expectedRedSync - searchMargin,
        expectedRedSync + searchMargin,
        syncLen,
        expectedRedSync,
      );
      if (match) {
        redSyncStart = match.startIndex;
        const nominalRedSync =
          this.startSample +
          syncLen +
          this.currentUnit * (m.lineTotalMs * (this.sampleRate / 1000)) +
          sep +
          scan +
          sep +
          scan;
        const err = match.startIndex - nominalRedSync;
        if (Math.abs(err - this.lastSyncOffset) < searchMargin * 0.75 || this.currentUnit === 0) {
          this.slantEstimator.addObservation(this.currentUnit, err);
          this.lastSyncOffset = err;
        }
      }
    }

    const rStart = redSyncStart + syncLen + porch;

    sampleChannel(freqs, gStart, scan, m.width, this.chA, this.phasePx);
    sampleChannel(freqs, bStart, scan, m.width, this.chB, this.phasePx);
    sampleChannel(freqs, rStart, scan, m.width, this.chC, this.phasePx);

    const y = this.currentUnit;
    this.writeRgbRow(y, this.chC, this.chA, this.chB, onRow);
    this.lineStart = rStart + scan;
  }

  private decodeRobot36Line(
    freqs: Float32Array,
    searchMargin: number,
    syncLen: number,
    onRow?: (row: DecodedRowEvent) => void,
  ): void {
    const m = this.mode;
    const s = this.alignToSync(freqs, this.lineStart, searchMargin, syncLen);
    const porch = m.porchMs * this.msToSamples;
    const yScan = m.scanMs * this.msToSamples;
    const sep = m.sepMs * this.msToSamples;
    const sepPorch = (m.sepPorchMs ?? 1.5) * this.msToSamples;
    const cScan = (m.chromaMs ?? 44) * this.msToSamples;

    const yStart = s + syncLen + porch;
    const sepStart = yStart + yScan;
    const cStart = sepStart + sep + sepPorch;

    sampleChannel(freqs, yStart, yScan, m.width, this.chA, this.phasePx);
    sampleChannel(freqs, cStart, cScan, m.width, this.chB, this.phasePx);

    // Detect even (Cr / R-Y, 1500 Hz sep) vs odd (Cb / B-Y, 2300 Hz sep)
    const sepMidStart = Math.max(0, Math.floor(sepStart + sep * 0.2));
    const sepMidEnd = Math.min(freqs.length, Math.ceil(sepStart + sep * 0.8));
    let sepSum = 0;
    let sepCount = 0;
    for (let i = sepMidStart; i < sepMidEnd; i++) {
      sepSum += freqs[i];
      sepCount++;
    }
    const sepFreq = sepCount > 0 ? sepSum / sepCount : this.currentUnit % 2 === 0 ? 1500 : 2300;
    const isEvenCr =
      sepCount > 0 && Math.abs(sepFreq - 1900) > 120
        ? sepFreq < SSTV_FREQ.LEADER
        : this.currentUnit % 2 === 0;

    if (!this.lastRobotCr) {
      this.lastRobotCr = new Float32Array(m.width).fill(128);
      this.lastRobotCb = new Float32Array(m.width).fill(128);
    }

    if (isEvenCr) {
      this.lastRobotCr.set(this.chB);
    } else {
      this.lastRobotCb!.set(this.chB);
    }

    const y = this.currentUnit;
    this.writeYcbcrRow(y, this.chA, this.lastRobotCr, this.lastRobotCb!, onRow);
    this.lineStart = s + this.nominalLineSamples;
  }

  private decodeRobot72Line(
    freqs: Float32Array,
    searchMargin: number,
    syncLen: number,
    onRow?: (row: DecodedRowEvent) => void,
  ): void {
    const m = this.mode;
    const s = this.alignToSync(freqs, this.lineStart, searchMargin, syncLen);
    const porch = m.porchMs * this.msToSamples;
    const yScan = m.scanMs * this.msToSamples;
    const sep = m.sepMs * this.msToSamples;
    const sepPorch = (m.sepPorchMs ?? 1.5) * this.msToSamples;
    const cScan = (m.chromaMs ?? 69) * this.msToSamples;

    const yStart = s + syncLen + porch;
    const crStart = yStart + yScan + sep + sepPorch;
    const cbStart = crStart + cScan + sep + sepPorch;

    sampleChannel(freqs, yStart, yScan, m.width, this.chA, this.phasePx);
    sampleChannel(freqs, crStart, cScan, m.width, this.chB, this.phasePx);
    sampleChannel(freqs, cbStart, cScan, m.width, this.chC, this.phasePx);

    const y = this.currentUnit;
    this.writeYcbcrRow(y, this.chA, this.chB, this.chC, onRow);
    this.lineStart = s + this.nominalLineSamples;
  }

  private decodePdPair(
    freqs: Float32Array,
    searchMargin: number,
    syncLen: number,
    onRow?: (row: DecodedRowEvent) => void,
  ): void {
    const m = this.mode;
    const s = this.alignToSync(freqs, this.lineStart, searchMargin, syncLen);
    const porch = m.porchMs * this.msToSamples;
    const scan = m.scanMs * this.msToSamples;

    const y0Start = s + syncLen + porch;
    const crStart = y0Start + scan;
    const cbStart = crStart + scan;
    const y1Start = cbStart + scan;

    sampleChannel(freqs, y0Start, scan, m.width, this.chA, this.phasePx);
    sampleChannel(freqs, crStart, scan, m.width, this.chB, this.phasePx);
    sampleChannel(freqs, cbStart, scan, m.width, this.chC, this.phasePx);
    sampleChannel(freqs, y1Start, scan, m.width, this.chD, this.phasePx);

    const y0 = this.currentUnit * 2;
    this.writeYcbcrRow(y0, this.chA, this.chB, this.chC, onRow, this.rowBuf0);
    if (y0 + 1 < m.height) {
      this.writeYcbcrRow(y0 + 1, this.chD, this.chB, this.chC, onRow, this.rowBuf1);
    }

    this.lineStart = s + this.nominalLineSamples;
  }

  private writeRgbRow(
    y: number,
    r: Float32Array,
    g: Float32Array,
    b: Float32Array,
    onRow?: (row: DecodedRowEvent) => void,
  ): void {
    const width = this.mode.width;
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const p = x * 4;
      const rv = clampByte(r[x]);
      const gv = clampByte(g[x]);
      const bv = clampByte(b[x]);
      this.rowBuf0[p] = rv;
      this.rowBuf0[p + 1] = gv;
      this.rowBuf0[p + 2] = bv;
      this.rowBuf0[p + 3] = 255;

      this.rgba[rowOffset + p] = rv;
      this.rgba[rowOffset + p + 1] = gv;
      this.rgba[rowOffset + p + 2] = bv;
      this.rgba[rowOffset + p + 3] = 255;
    }

    if (onRow) {
      onRow({
        y,
        width,
        rgba: this.rowBuf0.slice(),
        progress: (y + 1) / this.mode.height,
      });
    }
  }

  private writeYcbcrRow(
    y: number,
    yCh: Float32Array,
    crCh: Float32Array,
    cbCh: Float32Array,
    onRow?: (row: DecodedRowEvent) => void,
    buf = this.rowBuf0,
  ): void {
    const width = this.mode.width;
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const p = x * 4;
      ycbcrToRgb(yCh[x], crCh[x], cbCh[x], buf, p);
      this.rgba[rowOffset + p] = buf[p];
      this.rgba[rowOffset + p + 1] = buf[p + 1];
      this.rgba[rowOffset + p + 2] = buf[p + 2];
      this.rgba[rowOffset + p + 3] = 255;
    }

    if (onRow) {
      onRow({
        y,
        width,
        rgba: buf.slice(),
        progress: (y + 1) / this.mode.height,
      });
    }
  }
}

/**
 * Convenience helper to decode an entire demodulated buffer synchronously.
 */
export function decodeBuffer(
  freqs: Float32Array,
  sampleRate: number,
  mode: SstvModeSpec,
  options: DecodeOptions,
): DecodeResult {
  const decoder = new SstvImageDecoder(mode, sampleRate, options);
  decoder.processAvailable(freqs, true, options.onRow);
  return {
    mode,
    rgba: decoder.rgba,
    estimatedSlantPct: decoder.getEstimatedSlantPct(),
    linesDecoded: decoder.getCurrentUnit(),
    endSample: decoder.getCursorSample(),
  };
}
