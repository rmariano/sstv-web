/**
 * FIR filter design utilities (Blackman-windowed) and small real FFT
 * for SSTV bandpass filtering, Hilbert analytic signal generation,
 * post-demodulation smoothing, and live waterfall visualization.
 */

function sinc(x: number): number {
  if (Math.abs(x) < 1e-8) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function blackman(i: number, n: number): number {
  const r = i / (n - 1);
  return 0.42 - 0.5 * Math.cos(2 * Math.PI * r) + 0.08 * Math.cos(4 * Math.PI * r);
}

/** Normalized low-pass FIR kernel (odd length). */
export function designLowpassFir(cutoffHz: number, sampleRate: number, taps: number): Float32Array {
  const n = taps % 2 === 0 ? taps + 1 : taps;
  const h = new Float32Array(n);
  const mid = (n - 1) / 2;
  const fc = cutoffHz / sampleRate;
  let sum = 0;

  for (let i = 0; i < n; i++) {
    const val = 2 * fc * sinc(2 * fc * (i - mid)) * blackman(i, n);
    h[i] = val;
    sum += val;
  }

  for (let i = 0; i < n; i++) {
    h[i] /= sum || 1;
  }
  return h;
}

/** Normalized band-pass FIR kernel (odd length). */
export function designBandpassFir(
  lowHz: number,
  highHz: number,
  sampleRate: number,
  taps: number,
): Float32Array {
  const n = taps % 2 === 0 ? taps + 1 : taps;
  const h = new Float32Array(n);
  const lpHigh = designLowpassFir(highHz, sampleRate, n);
  const lpLow = designLowpassFir(lowHz, sampleRate, n);
  for (let i = 0; i < n; i++) {
    h[i] = lpHigh[i] - lpLow[i];
  }
  // Normalize gain at center frequency
  const fCenter = 0.5 * (lowHz + highHz);
  const omega = (2 * Math.PI * fCenter) / sampleRate;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    re += h[i] * Math.cos(omega * i);
    im -= h[i] * Math.sin(omega * i);
  }
  const mag = Math.hypot(re, im) || 1;
  for (let i = 0; i < n; i++) {
    h[i] /= mag;
  }
  return h;
}

/**
 * Odd-length Hilbert transform FIR kernel (Type III) for generating
 * the quadrature (Q) component from a real bandpass signal.
 * The matching in-phase (I) signal is simply delayed by (taps - 1) / 2 samples.
 */
export function designHilbertFir(taps: number): Float32Array {
  const n = taps % 2 === 0 ? taps + 1 : taps;
  const h = new Float32Array(n);
  const mid = (n - 1) / 2;

  for (let i = 0; i < n; i++) {
    const k = i - mid;
    if (k === 0 || Math.abs(k) % 2 === 0) {
      h[i] = 0;
    } else {
      h[i] = (2 / (Math.PI * k)) * blackman(i, n);
    }
  }
  return h;
}

/** Streaming circular-buffer FIR filter. */
export class StreamingFir {
  private readonly coeffs: Float32Array;
  private readonly buf: Float32Array;
  private readonly len: number;
  private pos = 0;

  constructor(coeffs: Float32Array) {
    this.coeffs = coeffs;
    this.len = coeffs.length;
    this.buf = new Float32Array(this.len);
  }

  reset(): void {
    this.buf.fill(0);
    this.pos = 0;
  }

  processSample(x: number): number {
    this.buf[this.pos] = x;
    let sum = 0;
    let idx = this.pos;
    for (let i = 0; i < this.len; i++) {
      sum += this.coeffs[i] * this.buf[idx];
      idx--;
      if (idx < 0) idx = this.len - 1;
    }
    this.pos++;
    if (this.pos >= this.len) this.pos = 0;
    return sum;
  }

  getDelay(): number {
    return (this.len - 1) >> 1;
  }
}

/** Simple streaming integer delay line. */
export class DelayLine {
  private readonly buf: Float32Array;
  private readonly len: number;
  private pos = 0;

  constructor(delaySamples: number) {
    this.len = Math.max(1, delaySamples);
    this.buf = new Float32Array(this.len);
  }

  reset(): void {
    this.buf.fill(0);
    this.pos = 0;
  }

  processSample(x: number): number {
    const out = this.buf[this.pos];
    this.buf[this.pos] = x;
    this.pos++;
    if (this.pos >= this.len) this.pos = 0;
    return out;
  }
}

/**
 * In-place radix-2 Cooley-Tukey FFT for spectrum/waterfall display.
 */
export function computeFftMagnitude(
  input: Float32Array,
  window: Float32Array,
  re: Float32Array,
  im: Float32Array,
  outMag: Float32Array,
): void {
  const n = input.length;
  for (let i = 0; i < n; i++) {
    re[i] = input[i] * window[i];
    im[i] = 0;
  }

  // Bit-reversal permutation
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  // Butterfly stages
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const angle = (-2 * Math.PI) / size;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const even = start + k;
        const odd = even + half;
        const oRe = wRe * re[odd] - wIm * im[odd];
        const oIm = wRe * im[odd] + wIm * re[odd];
        re[odd] = re[even] - oRe;
        im[odd] = im[even] - oIm;
        re[even] += oRe;
        im[even] += oIm;
        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  const halfN = n >> 1;
  const scale = 2 / n;
  for (let i = 0; i < halfN; i++) {
    outMag[i] = Math.hypot(re[i], im[i]) * scale;
  }
}

export function createHannWindow(size: number): Float32Array {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  }
  return w;
}
