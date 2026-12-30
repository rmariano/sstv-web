import {
  DelayLine,
  StreamingFir,
  computeFftMagnitude,
  createHannWindow,
  designBandpassFir,
  designHilbertFir,
  designLowpassFir,
} from './filters';
import type { SpectrumFrame } from '../types';

export interface DemodChunk {
  /** Instantaneous frequency in Hz (decimated to internalRate). */
  freqs: Float32Array;
  /** Envelope amplitude (0..1+) aligned with freqs. */
  envelope: Float32Array;
  /** Internal sample rate of freqs/envelope. */
  internalRate: number;
  /** Optional spectrum frames emitted during this chunk (for waterfall UI). */
  spectra: SpectrumFrame[];
}

/**
 * Analytic-signal (Hilbert I/Q) FM demodulator with automatic decimation
 * to a clean internal rate (~12 kHz for 48 kHz input, or native if lower).
 *
 * Processing pipeline:
 *   raw PCM -> bandpass FIR (950..2550 Hz) -> decimate -> Hilbert I/Q
 *   -> atan2(Q*I_prev - I*Q_prev, I*I_prev + Q*Q_prev) -> low-pass smoothing
 */
export class FmDemodulator {
  readonly inputRate: number;
  readonly decimation: number;
  readonly internalRate: number;

  private readonly bandpass: StreamingFir;
  private readonly hilbert: StreamingFir;
  private readonly iDelay: DelayLine;
  private readonly freqSmooth: StreamingFir;
  private readonly envSmooth: StreamingFir;

  private prevI = 0;
  private prevQ = 0;
  private decimCounter = 0;
  private freqOffsetHz = 0;

  // Waterfall FFT state
  private readonly fftSize = 1024;
  private readonly fftWindow: Float32Array;
  private readonly fftRing: Float32Array;
  private readonly fftOrdered: Float32Array;
  private readonly fftRe: Float32Array;
  private readonly fftIm: Float32Array;
  private readonly fftMag: Float32Array;
  private fftWritePos = 0;
  private fftHopCounter = 0;
  private readonly fftHop: number;
  private rmsAccum = 0;
  private rmsCount = 0;
  private readonly emitSpectrum: boolean;

  constructor(inputRate: number, options?: { emitSpectrum?: boolean; freqOffsetHz?: number }) {
    this.inputRate = inputRate;
    // Decimate down to roughly 12000-16000 Hz so Hilbert/smoothing FIRs stay super fast
    // while keeping plenty of Nyquist headroom above 2550 Hz.
    this.decimation = inputRate >= 24000 ? Math.max(1, Math.floor(inputRate / 12000)) : 1;
    this.internalRate = inputRate / this.decimation;
    this.freqOffsetHz = options?.freqOffsetHz ?? 0;
    this.emitSpectrum = options?.emitSpectrum ?? false;

    // Input bandpass removes hum/rumble below 950 Hz and hiss above 2550 Hz
    const bpTaps = Math.max(31, Math.min(127, Math.round(inputRate / 700) | 1));
    this.bandpass = new StreamingFir(designBandpassFir(950, 2550, inputRate, bpTaps));

    // Hilbert transformer at the decimated internal rate
    const hilbertTaps = Math.max(31, Math.min(63, Math.round(this.internalRate / 300) | 1));
    const hilbertCoeffs = designHilbertFir(hilbertTaps);
    this.hilbert = new StreamingFir(hilbertCoeffs);
    this.iDelay = new DelayLine((hilbertCoeffs.length - 1) >> 1);

    // Post-demod smoothing low-pass (~1000 Hz keeps 4.86 ms sync pulses sharp while cutting FM noise)
    const smoothTaps = Math.max(7, Math.min(25, Math.round(this.internalRate / 1000) | 1));
    const smoothCoeffs = designLowpassFir(1000, this.internalRate, smoothTaps);
    this.freqSmooth = new StreamingFir(smoothCoeffs);
    this.envSmooth = new StreamingFir(smoothCoeffs);

    // Spectrum analyzer at internal rate
    this.fftWindow = createHannWindow(this.fftSize);
    this.fftRing = new Float32Array(this.fftSize);
    this.fftOrdered = new Float32Array(this.fftSize);
    this.fftRe = new Float32Array(this.fftSize);
    this.fftIm = new Float32Array(this.fftSize);
    this.fftMag = new Float32Array(this.fftSize >> 1);
    this.fftHop = Math.max(256, Math.round(this.internalRate * 0.065)); // ~15 fps waterfall
  }

  setFreqOffset(hz: number): void {
    this.freqOffsetHz = hz;
  }

  reset(): void {
    this.bandpass.reset();
    this.hilbert.reset();
    this.iDelay.reset();
    this.freqSmooth.reset();
    this.envSmooth.reset();
    this.prevI = 0;
    this.prevQ = 0;
    this.decimCounter = 0;
    this.fftRing.fill(0);
    this.fftWritePos = 0;
    this.fftHopCounter = 0;
    this.rmsAccum = 0;
    this.rmsCount = 0;
  }

  process(samples: Float32Array): DemodChunk {
    const estOut = Math.ceil(samples.length / this.decimation) + 1;
    const freqs = new Float32Array(estOut);
    const envelope = new Float32Array(estOut);
    const spectra: SpectrumFrame[] = [];
    const hzScale = this.internalRate / (2 * Math.PI);
    const offset = this.freqOffsetHz;

    let outLen = 0;
    for (let s = 0; s < samples.length; s++) {
      const raw = samples[s];
      this.rmsAccum += raw * raw;
      this.rmsCount++;

      const bp = this.bandpass.processSample(raw);

      this.decimCounter++;
      if (this.decimCounter < this.decimation) continue;
      this.decimCounter = 0;

      // Analytic signal
      const sigI = this.iDelay.processSample(bp);
      const sigQ = this.hilbert.processSample(bp);

      // Instantaneous phase difference: arg(z[n] * conj(z[n-1]))
      const dot = sigI * this.prevI + sigQ * this.prevQ;
      const cross = sigQ * this.prevI - sigI * this.prevQ;
      this.prevI = sigI;
      this.prevQ = sigQ;

      const env = Math.hypot(sigI, sigQ);
      let instFreq = Math.atan2(cross, dot) * hzScale;
      if (!Number.isFinite(instFreq) || env < 1e-6) {
        instFreq = 0;
      }

      const smoothedFreq = this.freqSmooth.processSample(instFreq) - offset;
      const smoothedEnv = this.envSmooth.processSample(env);

      freqs[outLen] = smoothedFreq;
      envelope[outLen] = smoothedEnv;
      outLen++;

      if (this.emitSpectrum) {
        this.fftRing[this.fftWritePos] = bp;
        this.fftWritePos = (this.fftWritePos + 1) & (this.fftSize - 1);
        this.fftHopCounter++;
        if (this.fftHopCounter >= this.fftHop) {
          this.fftHopCounter = 0;
          spectra.push(this.buildSpectrumFrame(smoothedFreq));
        }
      }
    }

    return {
      freqs: outLen === freqs.length ? freqs : freqs.subarray(0, outLen),
      envelope: outLen === envelope.length ? envelope : envelope.subarray(0, outLen),
      internalRate: this.internalRate,
      spectra,
    };
  }

  private buildSpectrumFrame(lastFreqHz: number): SpectrumFrame {
    const n = this.fftSize;
    for (let i = 0; i < n; i++) {
      this.fftOrdered[i] = this.fftRing[(this.fftWritePos + i) & (n - 1)];
    }
    computeFftMagnitude(this.fftOrdered, this.fftWindow, this.fftRe, this.fftIm, this.fftMag);

    const minFreqHz = 800;
    const maxFreqHz = 2600;
    const numBins = 120;
    const bins = new Float32Array(numBins);
    const binHz = this.internalRate / n;
    let peakMag = 0;
    let peakHz = lastFreqHz;

    for (let b = 0; b < numBins; b++) {
      const f0 = minFreqHz + ((maxFreqHz - minFreqHz) * b) / numBins;
      const f1 = minFreqHz + ((maxFreqHz - minFreqHz) * (b + 1)) / numBins;
      const k0 = Math.max(0, Math.floor(f0 / binHz));
      const k1 = Math.min(this.fftMag.length - 1, Math.ceil(f1 / binHz));
      let maxV = 0;
      for (let k = k0; k <= k1; k++) {
        if (this.fftMag[k] > maxV) maxV = this.fftMag[k];
      }
      // Log scaling gives crisp visual contrast across weak & strong SSTV signals
      const db = 20 * Math.log10(maxV + 1e-6);
      const norm = Math.max(0, Math.min(1, (db + 65) / 55));
      bins[b] = norm;
      if (maxV > peakMag) {
        peakMag = maxV;
        peakHz = 0.5 * (f0 + f1);
      }
    }

    const rms = this.rmsCount > 0 ? Math.min(1, Math.sqrt(this.rmsAccum / this.rmsCount) * 2.5) : 0;
    this.rmsAccum = 0;
    this.rmsCount = 0;

    return { bins, minFreqHz, maxFreqHz, rms, peakHz };
  }
}
