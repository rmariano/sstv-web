import { describe, expect, it } from 'vitest';
import { FmDemodulator } from '../src/dsp/demodulator';
import { decodeBuffer } from '../src/dsp/decoder';
import { createTestCardRgba, encodeSstvImage } from '../src/dsp/encoder';
import { MODE_LIST, SSTV_MODES } from '../src/dsp/modes';
import { scanForVis } from '../src/dsp/vis-detector';
import type { ModeId } from '../src/types';

function meanAbsError(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let sum = 0;
  let count = 0;
  // Ignore 4px border and extreme top/bottom lines to focus on active pixels
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]);
    sum += Math.abs(a[i + 1] - b[i + 1]);
    sum += Math.abs(a[i + 2] - b[i + 2]);
    count += 3;
  }
  return sum / count;
}

describe('SSTV VIS detection across all 8 modes', () => {
  const sampleRate = 24000;

  for (const spec of MODE_LIST) {
    it(`detects VIS ${spec.visCode} (${spec.name}) accurately`, () => {
      // Only encode a tiny header + short body by using an all-black frame
      const blank = new Uint8ClampedArray(spec.width * spec.height * 4);
      const audio = encodeSstvImage(spec.id, blank, {
        sampleRate,
        leadSilenceMs: 80,
      });
      // Demodulate only the first 1.6 seconds (plenty for lead + VIS header)
      const head = audio.subarray(0, Math.min(audio.length, Math.round(sampleRate * 1.6)));
      const demod = new FmDemodulator(sampleRate);
      const chunk = demod.process(head);
      const hit = scanForVis(chunk.freqs, chunk.internalRate);

      expect(hit).not.toBeNull();
      expect(hit?.visCode).toBe(spec.visCode);
      expect(hit?.parityValid).toBe(true);
      expect(hit?.mode?.id).toBe(spec.id);
    });
  }

  it('detects VIS header with additive noise and +20 Hz tuning offset', () => {
    const spec = SSTV_MODES.pd120;
    const blank = new Uint8ClampedArray(spec.width * spec.height * 4);
    const audio = encodeSstvImage('pd120', blank, {
      sampleRate,
      noiseAmp: 0.08,
      freqOffsetHz: 20,
      leadSilenceMs: 100,
    });
    const head = audio.subarray(0, Math.min(audio.length, Math.round(sampleRate * 1.8)));
    const demod = new FmDemodulator(sampleRate, { freqOffsetHz: 20 });
    const chunk = demod.process(head);
    const hit = scanForVis(chunk.freqs, chunk.internalRate);

    expect(hit).not.toBeNull();
    expect(hit?.visCode).toBe(95);
    expect(hit?.mode?.id).toBe('pd120');
  });
});

describe('Full encode -> demodulate -> decode round-trips', () => {
  const sampleRate = 24000;
  const roundTripModes: ModeId[] = ['martin2', 'scottie2', 'robot36', 'robot72'];

  for (const modeId of roundTripModes) {
    it(`round-trips ${SSTV_MODES[modeId].name} test card with low color error`, () => {
      const spec = SSTV_MODES[modeId];
      const original = createTestCardRgba(spec.width, spec.height);
      const audio = encodeSstvImage(modeId, original, {
        sampleRate,
        noiseAmp: 0.015,
        leadSilenceMs: 80,
      });

      const demod = new FmDemodulator(sampleRate);
      const chunk = demod.process(audio);
      const vis = scanForVis(chunk.freqs, chunk.internalRate);
      expect(vis?.mode?.id).toBe(modeId);

      const decoded = decodeBuffer(chunk.freqs, chunk.internalRate, spec, {
        startSample: vis!.endSampleIndex,
        useSyncTracking: true,
      });

      expect(decoded.linesDecoded).toBe(Math.floor(spec.height / spec.rowsPerLine));
      const mae = meanAbsError(original, decoded.rgba);
      // Generous threshold accounting for FM demod filter smoothing at sharp vertical bar edges
      expect(mae).toBeLessThan(26);
    });
  }

  it('estimates clock slant accurately when TX clock drifts +0.35%', () => {
    const spec = SSTV_MODES.robot36;
    const original = createTestCardRgba(spec.width, spec.height);
    const audio = encodeSstvImage('robot36', original, {
      sampleRate,
      slantPct: 0.35,
      leadSilenceMs: 60,
    });

    const demod = new FmDemodulator(sampleRate);
    const chunk = demod.process(audio);
    const vis = scanForVis(chunk.freqs, chunk.internalRate);
    expect(vis?.mode?.id).toBe('robot36');

    const decoded = decodeBuffer(chunk.freqs, chunk.internalRate, spec, {
      startSample: vis!.endSampleIndex,
      useSyncTracking: true,
    });

    expect(decoded.estimatedSlantPct).toBeGreaterThan(0.2);
    expect(decoded.estimatedSlantPct).toBeLessThan(0.5);
  });
});
