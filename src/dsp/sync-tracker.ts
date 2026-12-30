import { SSTV_FREQ } from './modes';

export interface SyncMatch {
  /** Sample index where the sync pulse starts. */
  startIndex: number;
  /** Sample index where the sync pulse ends. */
  endIndex: number;
  /** Normalized confidence 0..1. */
  confidence: number;
}

/**
 * Finds a 1200 Hz horizontal sync pulse within a search window using a matched
 * boxcar score for low-frequency sync energy vs. surrounding higher frequencies.
 */
export function findSyncPulse(
  freqs: Float32Array,
  windowStart: number,
  windowEnd: number,
  syncLenSamples: number,
  expectedStart?: number,
): SyncMatch | null {
  const sLen = Math.max(4, Math.round(syncLenSamples));
  const lo = Math.max(0, Math.floor(windowStart));
  const hi = Math.min(freqs.length - sLen, Math.ceil(windowEnd));
  if (hi <= lo) return null;

  // Build prefix sum of sync-match indicator to evaluate every position in O(N)
  const span = hi - lo + sLen;
  const score = new Float32Array(span + 1);
  for (let i = 0; i < span; i++) {
    const f = freqs[lo + i];
    let v = 0;
    if (f > 1050 && f < 1340) {
      // Peak weight at 1200 Hz
      const dist = Math.abs(f - SSTV_FREQ.SYNC);
      v = 1 - Math.min(1, dist / 140);
    } else if (f >= 1340) {
      // Penalize image frequencies slightly to lock onto crisp edges
      v = -0.35;
    }
    score[i + 1] = score[i] + v;
  }

  let bestIdx = -1;
  let bestScore = 0;
  const maxPos = hi - lo;

  for (let p = 0; p <= maxPos; p++) {
    const raw = (score[p + sLen] - score[p]) / sLen;
    // Gentle prior favoring the expected position when scores are tied
    let adjusted = raw;
    if (expectedStart !== undefined && maxPos > 0) {
      const distRatio = Math.abs(lo + p - expectedStart) / maxPos;
      adjusted -= distRatio * 0.04;
    }
    if (adjusted > bestScore) {
      bestScore = adjusted;
      bestIdx = lo + p;
    }
  }

  if (bestIdx < 0 || bestScore < 0.42) {
    return null;
  }

  return {
    startIndex: bestIdx,
    endIndex: bestIdx + sLen,
    confidence: Math.max(0, Math.min(1, bestScore)),
  };
}

/**
 * Estimates clock slant (percent error in line period) from observed
 * horizontal sync pulse offsets using simple ordinary least squares.
 */
export class SlantEstimator {
  private readonly points: Array<{ line: number; offsetSamples: number }> = [];

  reset(): void {
    this.points.length = 0;
  }

  addObservation(line: number, offsetSamples: number): void {
    this.points.push({ line, offsetSamples });
  }

  /**
   * Returns estimated slant in percent (e.g. +0.25 means the sender clock
   * is 0.25% slower / lines are 0.25% longer than nominal).
   */
  estimateSlantPct(nominalLineSamples: number): number | null {
    const n = this.points.length;
    if (n < 12) return null;

    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < n; i++) {
      sumX += this.points[i].line;
      sumY += this.points[i].offsetSamples;
    }
    const meanX = sumX / n;
    const meanY = sumY / n;

    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      const dx = this.points[i].line - meanX;
      const dy = this.points[i].offsetSamples - meanY;
      num += dx * dy;
      den += dx * dx;
    }
    if (den < 1e-6) return null;

    const slopeSamplesPerLine = num / den;
    const slantPct = (slopeSamplesPerLine / nominalLineSamples) * 100;
    // Clamp absurd outliers caused by noise/fading
    if (Math.abs(slantPct) > 2.5) return null;
    return slantPct;
  }
}
