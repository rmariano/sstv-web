import { SSTV_FREQ, VIS_TO_MODE } from './modes';
import type { SstvModeSpec } from '../types';

export interface VisResult {
  visCode: number;
  parityValid: boolean;
  mode: SstvModeSpec | null;
  /** Sample index within the demodulated stream where the VIS stop bit ends. */
  endSampleIndex: number;
}

type VisState = 'leader1' | 'break' | 'leader2' | 'bits';

/**
 * Streaming VIS (Vertical Interval Signaling) header detector.
 *
 * Standard header timing:
 *   Leader 1: 1900 Hz, 300 ms
 *   Break:    1200 Hz,  10 ms
 *   Leader 2: 1900 Hz, 300 ms
 *   Start:    1200 Hz,  30 ms
 *   Data:     7 bits LSB-first, 30 ms each (1100 Hz = 1, 1300 Hz = 0)
 *   Parity:   1 even-parity bit, 30 ms
 *   Stop:     1200 Hz,  30 ms
 */
export class VisDetector {
  private readonly leaderMinSamples: number;
  private readonly breakMinSamples: number;
  private readonly breakMaxSamples: number;
  private readonly bitSamples: number;
  private readonly totalBitsSamples: number;
  private readonly toleranceSamples: number;

  private state: VisState = 'leader1';
  private matchCount = 0;
  private missCount = 0;
  private bitBuffer: Float32Array;
  private bitPos = 0;
  private sampleIndex = 0;

  constructor(sampleRate: number) {
    this.leaderMinSamples = Math.round(sampleRate * 0.16);
    this.breakMinSamples = Math.round(sampleRate * 0.004);
    this.breakMaxSamples = Math.round(sampleRate * 0.032);
    this.bitSamples = sampleRate * 0.03;
    // Start bit (30 ms) + 7 data bits + parity bit + stop bit = 10 * 30 ms = 300 ms
    this.totalBitsSamples = Math.ceil(this.bitSamples * 10);
    this.toleranceSamples = Math.max(2, Math.round(sampleRate * 0.005));
    this.bitBuffer = new Float32Array(this.totalBitsSamples);
  }

  reset(startSampleIndex = 0): void {
    this.state = 'leader1';
    this.matchCount = 0;
    this.missCount = 0;
    this.bitPos = 0;
    this.sampleIndex = startSampleIndex;
  }

  getSampleIndex(): number {
    return this.sampleIndex;
  }

  /**
   * Feed a chunk of instantaneous frequencies (in Hz).
   * Returns a VisResult as soon as a valid header finishes, or null otherwise.
   */
  feed(freqs: Float32Array, startOffset = 0): VisResult | null {
    for (let i = startOffset; i < freqs.length; i++) {
      const f = freqs[i];
      const result = this.processSample(f);
      this.sampleIndex++;
      if (result) return result;
    }
    return null;
  }

  private isLeader(f: number): boolean {
    return Math.abs(f - SSTV_FREQ.LEADER) < 110;
  }

  private isBreakOrStart(f: number): boolean {
    return Math.abs(f - SSTV_FREQ.SYNC) < 120;
  }

  private processSample(f: number): VisResult | null {
    switch (this.state) {
      case 'leader1': {
        if (this.isLeader(f)) {
          this.matchCount++;
          this.missCount = 0;
        } else if (this.matchCount >= this.leaderMinSamples && this.isBreakOrStart(f)) {
          this.state = 'break';
          this.matchCount = 1;
          this.missCount = 0;
        } else {
          this.missCount++;
          if (this.missCount > this.toleranceSamples) {
            this.matchCount = 0;
            this.missCount = 0;
          }
        }
        return null;
      }

      case 'break': {
        if (this.isBreakOrStart(f)) {
          this.matchCount++;
          this.missCount = 0;
          if (this.matchCount > this.breakMaxSamples) {
            this.state = 'leader1';
            this.matchCount = 0;
            this.missCount = 0;
          }
        } else if (this.matchCount >= this.breakMinSamples && this.isLeader(f)) {
          this.state = 'leader2';
          this.matchCount = 1;
          this.missCount = 0;
        } else {
          this.missCount++;
          if (this.missCount > this.toleranceSamples) {
            this.state = 'leader1';
            this.matchCount = 0;
            this.missCount = 0;
          }
        }
        return null;
      }

      case 'leader2': {
        if (this.isLeader(f)) {
          this.matchCount++;
          this.missCount = 0;
        } else if (this.matchCount >= this.leaderMinSamples && this.isBreakOrStart(f)) {
          // Enter bit capture at the beginning of the 30 ms start bit
          this.state = 'bits';
          this.bitPos = 0;
          this.bitBuffer[this.bitPos++] = f;
        } else {
          this.missCount++;
          if (this.missCount > this.toleranceSamples) {
            this.state = 'leader1';
            this.matchCount = 0;
            this.missCount = 0;
          }
        }
        return null;
      }

      case 'bits': {
        this.bitBuffer[this.bitPos++] = f;
        if (this.bitPos >= this.totalBitsSamples) {
          const parsed = this.decodeVisBuffer();
          this.state = 'leader1';
          this.matchCount = 0;
          this.missCount = 0;
          this.bitPos = 0;
          if (parsed) {
            return {
              ...parsed,
              endSampleIndex: this.sampleIndex + 1,
            };
          }
        }
        return null;
      }
    }
  }

  private decodeVisBuffer(): Omit<VisResult, 'endSampleIndex'> | null {
    const bitLen = this.bitSamples;

    const avgBitFreq = (bitIdx: number): number => {
      // Sample the middle 60% of each 30 ms bit to avoid filter transition edges
      const start = Math.floor((bitIdx + 0.2) * bitLen);
      const end = Math.min(this.bitBuffer.length, Math.ceil((bitIdx + 0.8) * bitLen));
      if (end <= start) return 0;
      let sum = 0;
      for (let i = start; i < end; i++) sum += this.bitBuffer[i];
      return sum / (end - start);
    };

    // Bit 0: Start bit (1200 Hz)
    const startFreq = avgBitFreq(0);
    if (Math.abs(startFreq - SSTV_FREQ.SYNC) > 130) {
      return null;
    }

    // Bits 1..7: 7-bit VIS code, LSB first (1100 Hz = 1, 1300 Hz = 0)
    let code = 0;
    let ones = 0;
    for (let b = 0; b < 7; b++) {
      const f = avgBitFreq(b + 1);
      // Reject clearly out-of-range noise
      if (f < 950 || f > 1450) return null;
      const bit = f < SSTV_FREQ.SYNC ? 1 : 0;
      if (bit) {
        code |= 1 << b;
        ones++;
      }
    }

    // Bit 8: Even parity bit (total number of 1s across 7 data bits + parity should be even)
    const parityFreq = avgBitFreq(8);
    const parityBit = parityFreq < SSTV_FREQ.SYNC ? 1 : 0;
    const parityValid = (ones + parityBit) % 2 === 0;

    // Bit 9: Stop bit (1200 Hz)
    const stopFreq = avgBitFreq(9);
    const stopValid = Math.abs(stopFreq - SSTV_FREQ.SYNC) < 160;

    const mode = VIS_TO_MODE.get(code) ?? null;

    if (!parityValid && !mode) {
      return null;
    }
    if (!stopValid && !parityValid) {
      return null;
    }

    return { visCode: code, parityValid, mode };
  }
}

/**
 * Convenience helper to scan an entire demodulated frequency buffer for a VIS header.
 */
export function scanForVis(
  freqs: Float32Array,
  sampleRate: number,
  startOffset = 0,
): VisResult | null {
  const detector = new VisDetector(sampleRate);
  detector.reset(startOffset);
  return detector.feed(freqs, startOffset);
}
