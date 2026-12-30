import { SSTV_FREQ, SSTV_MODES, clampByte } from './modes';
import type { ModeId, SstvModeSpec } from '../types';

export interface EncodeOptions {
  sampleRate?: number;
  /** Optional additive Gaussian-like white noise amplitude (0..0.5). */
  noiseAmp?: number;
  /** Optional frequency shift in Hz (simulates SSB mistuning). */
  freqOffsetHz?: number;
  /** Optional clock drift in percent (e.g., +0.3 = 0.3% slower TX clock). */
  slantPct?: number;
  /** Include the standard 300/10/300 ms leader + VIS header. Defaults to true. */
  includeVis?: boolean;
  /** Optional leading silence in ms before the VIS header. */
  leadSilenceMs?: number;
  /** Deterministic seed for noise (optional). */
  seed?: number;
}

class PhaseOscillator {
  private readonly sampleRate: number;
  private readonly freqOffsetHz: number;
  private readonly slantFactor: number;
  private readonly noiseAmp: number;
  private readonly out: number[] = [];
  private phase = 0;
  private sampleAccum = 0;
  private rngState: number;

  constructor(options: Required<Pick<EncodeOptions, 'sampleRate' | 'freqOffsetHz' | 'slantPct' | 'noiseAmp' | 'seed'>>) {
    this.sampleRate = options.sampleRate;
    this.freqOffsetHz = options.freqOffsetHz;
    this.slantFactor = 1 + options.slantPct / 100;
    this.noiseAmp = options.noiseAmp;
    this.rngState = options.seed >>> 0 || 1337;
  }

  private nextNoise(): number {
    if (this.noiseAmp <= 0) return 0;
    // Simple deterministic xorshift32
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    const u1 = (this.rngState / 0xffffffff) * 2 - 1;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    const u2 = (this.rngState / 0xffffffff) * 2 - 1;
    return (u1 + u2) * 0.5 * this.noiseAmp;
  }

  emitSilence(ms: number): void {
    const target = ms * (this.sampleRate / 1000);
    this.sampleAccum += target;
    const count = Math.floor(this.sampleAccum);
    this.sampleAccum -= count;
    for (let i = 0; i < count; i++) {
      this.out.push(this.nextNoise());
    }
  }

  emitTone(freqHz: number, ms: number): void {
    const target = ms * this.slantFactor * (this.sampleRate / 1000);
    this.sampleAccum += target;
    const count = Math.floor(this.sampleAccum);
    this.sampleAccum -= count;
    const dPhase = (2 * Math.PI * (freqHz + this.freqOffsetHz)) / this.sampleRate;
    for (let i = 0; i < count; i++) {
      this.out.push(Math.sin(this.phase) * 0.8 + this.nextNoise());
      this.phase += dPhase;
      if (this.phase >= 2 * Math.PI) this.phase -= 2 * Math.PI;
    }
  }

  emitScan(values: Float32Array, ms: number): void {
    const target = ms * this.slantFactor * (this.sampleRate / 1000);
    this.sampleAccum += target;
    const count = Math.floor(this.sampleAccum);
    this.sampleAccum -= count;
    const width = values.length;
    const twoPiOverSr = (2 * Math.PI) / this.sampleRate;

    for (let i = 0; i < count; i++) {
      const px = Math.min(width - 1, Math.floor((i * width) / Math.max(1, count)));
      const byteVal = values[px];
      const freqHz = SSTV_FREQ.BLACK + (byteVal / 255) * (SSTV_FREQ.WHITE - SSTV_FREQ.BLACK);
      this.out.push(Math.sin(this.phase) * 0.8 + this.nextNoise());
      this.phase += (freqHz + this.freqOffsetHz) * twoPiOverSr;
      if (this.phase >= 2 * Math.PI) this.phase -= 2 * Math.PI;
    }
  }

  toFloat32Array(): Float32Array {
    return Float32Array.from(this.out);
  }
}

function rgbToYcbcr(r: number, g: number, b: number): [number, number, number] {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  return [clampByte(y), clampByte(cr), clampByte(cb)];
}

/**
 * Generate a phase-continuous SSTV audio signal from an RGBA image buffer.
 */
export function encodeSstvImage(
  modeId: ModeId,
  rgba: Uint8ClampedArray,
  options?: EncodeOptions,
): Float32Array {
  const m: SstvModeSpec = SSTV_MODES[modeId];
  const sampleRate = options?.sampleRate ?? 24000;
  const includeVis = options?.includeVis ?? true;
  const leadSilenceMs = options?.leadSilenceMs ?? 120;

  const osc = new PhaseOscillator({
    sampleRate,
    freqOffsetHz: options?.freqOffsetHz ?? 0,
    slantPct: options?.slantPct ?? 0,
    noiseAmp: options?.noiseAmp ?? 0,
    seed: options?.seed ?? 42,
  });

  if (leadSilenceMs > 0) {
    osc.emitSilence(leadSilenceMs);
  }

  if (includeVis) {
    // Leader + Break + Leader
    osc.emitTone(SSTV_FREQ.LEADER, 300);
    osc.emitTone(SSTV_FREQ.SYNC, 10);
    osc.emitTone(SSTV_FREQ.LEADER, 300);
    // Start bit
    osc.emitTone(SSTV_FREQ.SYNC, 30);
    // 7 data bits LSB-first (1=1100 Hz, 0=1300 Hz)
    let ones = 0;
    for (let b = 0; b < 7; b++) {
      const bit = (m.visCode >> b) & 1;
      if (bit) ones++;
      osc.emitTone(bit ? SSTV_FREQ.VIS_BIT_1 : SSTV_FREQ.VIS_BIT_0, 30);
    }
    // Even parity bit
    const parityBit = ones % 2 === 1 ? 1 : 0;
    osc.emitTone(parityBit ? SSTV_FREQ.VIS_BIT_1 : SSTV_FREQ.VIS_BIT_0, 30);
    // Stop bit
    osc.emitTone(SSTV_FREQ.SYNC, 30);
  }

  const w = m.width;
  const h = m.height;
  const chA = new Float32Array(w);
  const chB = new Float32Array(w);
  const chC = new Float32Array(w);
  const chD = new Float32Array(w);

  const loadRgbRow = (y: number, r: Float32Array, g: Float32Array, b: Float32Array): void => {
    const off = y * w * 4;
    for (let x = 0; x < w; x++) {
      r[x] = rgba[off + x * 4];
      g[x] = rgba[off + x * 4 + 1];
      b[x] = rgba[off + x * 4 + 2];
    }
  };

  if (m.family === 'martin') {
    for (let y = 0; y < h; y++) {
      loadRgbRow(y, chC, chA, chB); // chC=R, chA=G, chB=B
      osc.emitTone(SSTV_FREQ.SYNC, m.syncMs);
      osc.emitTone(SSTV_FREQ.BLACK, m.porchMs);
      osc.emitScan(chA, m.scanMs); // G
      osc.emitTone(SSTV_FREQ.BLACK, m.sepMs);
      osc.emitScan(chB, m.scanMs); // B
      osc.emitTone(SSTV_FREQ.BLACK, m.sepMs);
      osc.emitScan(chC, m.scanMs); // R
      osc.emitTone(SSTV_FREQ.BLACK, m.sepMs);
    }
  } else if (m.family === 'scottie') {
    // Leading sync pulse before line 0
    osc.emitTone(SSTV_FREQ.SYNC, m.syncMs);
    for (let y = 0; y < h; y++) {
      loadRgbRow(y, chC, chA, chB); // chC=R, chA=G, chB=B
      osc.emitTone(SSTV_FREQ.BLACK, m.sepMs);
      osc.emitScan(chA, m.scanMs); // G
      osc.emitTone(SSTV_FREQ.BLACK, m.sepMs);
      osc.emitScan(chB, m.scanMs); // B
      osc.emitTone(SSTV_FREQ.SYNC, m.syncMs);
      osc.emitTone(SSTV_FREQ.BLACK, m.porchMs);
      osc.emitScan(chC, m.scanMs); // R
    }
  } else if (m.family === 'robot36') {
    for (let y = 0; y < h; y++) {
      const off = y * w * 4;
      const isEven = y % 2 === 0;
      for (let x = 0; x < w; x++) {
        const [yv, cr, cb] = rgbToYcbcr(rgba[off + x * 4], rgba[off + x * 4 + 1], rgba[off + x * 4 + 2]);
        chA[x] = yv;
        chB[x] = isEven ? cr : cb;
      }
      osc.emitTone(SSTV_FREQ.SYNC, m.syncMs);
      osc.emitTone(SSTV_FREQ.BLACK, m.porchMs);
      osc.emitScan(chA, m.scanMs);
      osc.emitTone(isEven ? SSTV_FREQ.BLACK : SSTV_FREQ.WHITE, m.sepMs);
      osc.emitTone(SSTV_FREQ.LEADER, m.sepPorchMs ?? 1.5);
      osc.emitScan(chB, m.chromaMs ?? 44);
    }
  } else if (m.family === 'robot72') {
    for (let y = 0; y < h; y++) {
      const off = y * w * 4;
      for (let x = 0; x < w; x++) {
        const [yv, cr, cb] = rgbToYcbcr(rgba[off + x * 4], rgba[off + x * 4 + 1], rgba[off + x * 4 + 2]);
        chA[x] = yv;
        chB[x] = cr;
        chC[x] = cb;
      }
      osc.emitTone(SSTV_FREQ.SYNC, m.syncMs);
      osc.emitTone(SSTV_FREQ.BLACK, m.porchMs);
      osc.emitScan(chA, m.scanMs);
      osc.emitTone(SSTV_FREQ.BLACK, m.sepMs);
      osc.emitTone(SSTV_FREQ.LEADER, m.sepPorchMs ?? 1.5);
      osc.emitScan(chB, m.chromaMs ?? 69);
      osc.emitTone(SSTV_FREQ.WHITE, m.sepMs);
      osc.emitTone(SSTV_FREQ.LEADER, m.sepPorchMs ?? 1.5);
      osc.emitScan(chC, m.chromaMs ?? 69);
    }
  } else {
    // PD120 / PD180 (2 rows per sync)
    for (let y = 0; y < h; y += 2) {
      const off0 = y * w * 4;
      const off1 = Math.min(h - 1, y + 1) * w * 4;
      for (let x = 0; x < w; x++) {
        const [y0, cr0, cb0] = rgbToYcbcr(rgba[off0 + x * 4], rgba[off0 + x * 4 + 1], rgba[off0 + x * 4 + 2]);
        const [y1, cr1, cb1] = rgbToYcbcr(rgba[off1 + x * 4], rgba[off1 + x * 4 + 1], rgba[off1 + x * 4 + 2]);
        chA[x] = y0;
        chB[x] = (cr0 + cr1) * 0.5;
        chC[x] = (cb0 + cb1) * 0.5;
        chD[x] = y1;
      }
      osc.emitTone(SSTV_FREQ.SYNC, m.syncMs);
      osc.emitTone(SSTV_FREQ.BLACK, m.porchMs);
      osc.emitScan(chA, m.scanMs);
      osc.emitScan(chB, m.scanMs);
      osc.emitScan(chC, m.scanMs);
      osc.emitScan(chD, m.scanMs);
    }
  }

  // Brief trailing tail so the final line completes cleanly
  osc.emitSilence(80);
  return osc.toFloat32Array();
}

/**
 * Create a crisp, recognizable test-card RGBA image (SMPTE-style color bars,
 * grayscale ramp, diagonal stripe to expose slant, and crisp border).
 */
export function createTestCardRgba(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const bars: Array<[number, number, number]> = [
    [235, 235, 235], // white
    [235, 235, 16],  // yellow
    [16, 235, 235],  // cyan
    [16, 235, 16],   // green
    [235, 16, 235],  // magenta
    [235, 16, 16],   // red
    [16, 16, 235],   // blue
    [24, 24, 24],    // near-black
  ];

  const barBandEnd = Math.floor(height * 0.56);
  const gradBandEnd = Math.floor(height * 0.78);
  const cx = width * 0.5;
  const cy = height * 0.42;
  const rad = Math.min(width, height) * 0.17;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 18;
      let g = 24;
      let b = 38;

      if (y < barBandEnd) {
        const bi = Math.min(bars.length - 1, Math.floor((x / width) * bars.length));
        [r, g, b] = bars[bi];
      } else if (y < gradBandEnd) {
        const luma = Math.round((x / (width - 1)) * 255);
        r = luma;
        g = luma;
        b = luma;
      } else {
        // Vertical alignment grid (makes slant errors instantly visible!)
        const col = x % 32;
        if (col < 3) {
          r = 56;
          g = 189;
          b = 248;
        } else if ((x + y) % 48 < 4) {
          r = 34;
          g = 197;
          b = 94;
        } else {
          r = 16;
          g = 24;
          b = 40;
        }
      }

      // Central target ring
      const dist = Math.hypot(x - cx, y - cy);
      if (Math.abs(dist - rad) < 3.5) {
        r = 250;
        g = 250;
        b = 250;
      } else if (dist < rad * 0.28) {
        r = 239;
        g = 68;
        b = 68;
      }

      // High-contrast 4px frame border
      if (x < 4 || x >= width - 4 || y < 4 || y >= height - 4) {
        r = 255;
        g = 255;
        b = 255;
      }

      const p = (y * width + x) * 4;
      rgba[p] = r;
      rgba[p + 1] = g;
      rgba[p + 2] = b;
      rgba[p + 3] = 255;
    }
  }

  return rgba;
}

/** Encode mono Float32 PCM samples into a downloadable 16-bit PCM WAV Blob buffer. */
export function encodeWavBuffer(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // AudioFormat PCM
  view.setUint16(22, 1, true);  // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true);  // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return buffer;
}
