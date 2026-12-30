import type { ModeId, SstvModeSpec } from '../types';

/**
 * Exact SSTV mode specifications grounded in J.L. Barber's Dayton Paper
 * ("Proposal for SSTV Mode Specifications").
 *
 * Frequencies:
 * - Sync pulse: 1200 Hz
 * - Black / Porch: 1500 Hz
 * - Leader tone / Robot separator porch: 1900 Hz
 * - White / Robot odd separator: 2300 Hz
 * - VIS bits: '1' = 1100 Hz, '0' = 1300 Hz
 */
export const SSTV_MODES: Record<ModeId, SstvModeSpec> = {
  martin1: {
    id: 'martin1',
    name: 'Martin M1',
    family: 'martin',
    visCode: 44, // 0x2C
    width: 320,
    height: 256,
    durationSec: 114.3,
    syncMs: 4.862,
    porchMs: 0.572,
    sepMs: 0.572,
    scanMs: 146.432,
    // sync + porch + G + sep + B + sep + R + sep
    lineTotalMs: 4.862 + 0.572 + 146.432 + 0.572 + 146.432 + 0.572 + 146.432 + 0.572,
    rowsPerLine: 1,
    description: 'Popular HF color mode (GBR, 320×256)',
  },
  martin2: {
    id: 'martin2',
    name: 'Martin M2',
    family: 'martin',
    visCode: 40, // 0x28
    width: 320,
    height: 256,
    durationSec: 58.1,
    syncMs: 4.862,
    porchMs: 0.572,
    sepMs: 0.572,
    scanMs: 73.216,
    lineTotalMs: 4.862 + 0.572 + 73.216 + 0.572 + 73.216 + 0.572 + 73.216 + 0.572,
    rowsPerLine: 1,
    description: 'Fast HF color mode (GBR, 320×256)',
  },
  scottie1: {
    id: 'scottie1',
    name: 'Scottie S1',
    family: 'scottie',
    visCode: 60, // 0x3C
    width: 320,
    height: 256,
    durationSec: 109.6,
    syncMs: 9.0,
    porchMs: 1.5,
    sepMs: 1.5,
    scanMs: 138.24,
    // sep + G + sep + B + sync + porch + R
    lineTotalMs: 1.5 + 138.24 + 1.5 + 138.24 + 9.0 + 1.5 + 138.24,
    rowsPerLine: 1,
    description: 'Classic HF color mode (sync before red)',
  },
  scottie2: {
    id: 'scottie2',
    name: 'Scottie S2',
    family: 'scottie',
    visCode: 56, // 0x38
    width: 320,
    height: 256,
    durationSec: 71.1,
    syncMs: 9.0,
    porchMs: 1.5,
    sepMs: 1.5,
    scanMs: 88.064,
    lineTotalMs: 1.5 + 88.064 + 1.5 + 88.064 + 9.0 + 1.5 + 88.064,
    rowsPerLine: 1,
    description: 'Faster Scottie color mode (320×256)',
  },
  robot36: {
    id: 'robot36',
    name: 'Robot 36',
    family: 'robot36',
    visCode: 8, // 0x08
    width: 320,
    height: 240,
    durationSec: 36.0,
    syncMs: 9.0,
    porchMs: 3.0,
    sepMs: 4.5,
    sepPorchMs: 1.5,
    scanMs: 88.0,
    chromaMs: 44.0,
    // sync + porch + Y + sep + sepPorch + Cr/Cb
    lineTotalMs: 9.0 + 3.0 + 88.0 + 4.5 + 1.5 + 44.0,
    rowsPerLine: 1,
    description: 'Fast YCrCb 4:2:0 mode (often on ISS/HF)',
  },
  robot72: {
    id: 'robot72',
    name: 'Robot 72',
    family: 'robot72',
    visCode: 12, // 0x0C
    width: 320,
    height: 240,
    durationSec: 72.0,
    syncMs: 9.0,
    porchMs: 3.0,
    sepMs: 4.5,
    sepPorchMs: 1.5,
    scanMs: 138.0,
    chromaMs: 69.0,
    // sync + porch + Y + sep + sepPorch + Cr + sep + sepPorch + Cb
    lineTotalMs: 9.0 + 3.0 + 138.0 + 4.5 + 1.5 + 69.0 + 4.5 + 1.5 + 69.0,
    rowsPerLine: 1,
    description: 'Full-chroma YCrCb 4:2:2 mode (320×240)',
  },
  pd120: {
    id: 'pd120',
    name: 'PD120',
    family: 'pd',
    visCode: 95, // 0x5F
    width: 640,
    height: 496,
    durationSec: 126.1,
    syncMs: 20.0,
    porchMs: 2.08,
    sepMs: 0,
    scanMs: 121.6,
    // sync + porch + Y0 + Cr + Cb + Y1 (2 rows per sync)
    lineTotalMs: 20.0 + 2.08 + 121.6 * 4,
    rowsPerLine: 2,
    description: 'Primary ISS (ARISS) high-res mode (640×496)',
  },
  pd180: {
    id: 'pd180',
    name: 'PD180',
    family: 'pd',
    visCode: 96, // 0x60
    width: 640,
    height: 496,
    durationSec: 187.1,
    syncMs: 20.0,
    porchMs: 2.08,
    sepMs: 0,
    scanMs: 183.04,
    // sync + porch + Y0 + Cr + Cb + Y1 (2 rows per sync)
    lineTotalMs: 20.0 + 2.08 + 183.04 * 4,
    rowsPerLine: 2,
    description: 'High-detail ISS / HF mode (640×496)',
  },
};

export const MODE_LIST: SstvModeSpec[] = Object.values(SSTV_MODES);

export const VIS_TO_MODE: Map<number, SstvModeSpec> = new Map(
  MODE_LIST.map((mode) => [mode.visCode, mode]),
);

export const SSTV_FREQ = {
  VIS_BIT_1: 1100,
  SYNC: 1200,
  VIS_BIT_0: 1300,
  BLACK: 1500,
  LEADER: 1900,
  WHITE: 2300,
} as const;

/** Map frequency in Hz to 0..255 pixel value (1500 Hz = 0, 2300 Hz = 255). */
export function freqToByte(freqHz: number): number {
  const v = ((freqHz - SSTV_FREQ.BLACK) / (SSTV_FREQ.WHITE - SSTV_FREQ.BLACK)) * 255;
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return v;
}

/**
 * Convert BT.601 full-range Y, Cr (R-Y), Cb (B-Y) in [0..255] to clamped RGB.
 * Matches Dayton Paper / QSSTV / MMSSTV conversion for Robot & PD modes.
 */
export function ycbcrToRgb(
  y: number,
  cr: number,
  cb: number,
  out: Uint8ClampedArray,
  offset: number,
): void {
  const dy = y;
  const dcr = cr - 128;
  const dcb = cb - 128;
  out[offset] = clampByte(dy + 1.402 * dcr);
  out[offset + 1] = clampByte(dy - 0.344136 * dcb - 0.714136 * dcr);
  out[offset + 2] = clampByte(dy + 1.772 * dcb);
  out[offset + 3] = 255;
}

export function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return v | 0;
}
