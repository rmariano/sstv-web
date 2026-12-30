import type { SpectrumFrame } from '../types';

const MARKERS = [
  { hz: 1200, label: '1200 Sync', color: '#f59e0b' },
  { hz: 1500, label: '1500 Black', color: '#94a3b8' },
  { hz: 1900, label: '1900 VIS', color: '#38bdf8' },
  { hz: 2300, label: '2300 White', color: '#e2e8f0' },
];

/**
 * Color palette mapping normalized energy 0..1 -> SDR waterfall RGB.
 */
function energyToRgb(v: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, v));
  if (x < 0.25) {
    const t = x / 0.25;
    return [Math.round(8 + t * 10), Math.round(14 + t * 32), Math.round(28 + t * 65)];
  }
  if (x < 0.55) {
    const t = (x - 0.25) / 0.3;
    return [Math.round(18 + t * 12), Math.round(46 + t * 135), Math.round(93 + t * 105)];
  }
  if (x < 0.82) {
    const t = (x - 0.55) / 0.27;
    return [Math.round(30 + t * 215), Math.round(181 + t * 25), Math.round(198 - t * 140)];
  }
  const t = (x - 0.82) / 0.18;
  return [Math.round(245 + t * 10), Math.round(206 + t * 49), Math.round(58 + t * 197)];
}

/**
 * Live SDR-style horizontal waterfall + peak frequency readout canvas.
 * Scrolls smoothly downward as SpectrumFrame updates arrive.
 */
export class WaterfallView {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly rulerCanvas: HTMLCanvasElement;
  private readonly rulerCtx: CanvasRenderingContext2D;
  private readonly minFreqHz = 800;
  private readonly maxFreqHz = 2600;
  private rowImageData: ImageData | null = null;

  constructor(waterfallCanvas: HTMLCanvasElement, rulerCanvas: HTMLCanvasElement) {
    this.canvas = waterfallCanvas;
    const ctx = waterfallCanvas.getContext('2d');
    if (!ctx) throw new Error('Could not acquire 2D context for waterfall canvas');
    this.ctx = ctx;

    this.rulerCanvas = rulerCanvas;
    const rCtx = rulerCanvas.getContext('2d');
    if (!rCtx) throw new Error('Could not acquire 2D context for ruler canvas');
    this.rulerCtx = rCtx;

    this.clear();
    this.drawRuler();
  }

  clear(): void {
    const { width, height } = this.canvas;
    this.ctx.fillStyle = '#080e1a';
    this.ctx.fillRect(0, 0, width, height);
    this.rowImageData = this.ctx.createImageData(width, 2);
  }

  drawRuler(activePeakHz?: number): void {
    const { width, height } = this.rulerCanvas;
    const ctx = this.rulerCtx;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, width, height);

    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const marker of MARKERS) {
      const x = ((marker.hz - this.minFreqHz) / (this.maxFreqHz - this.minFreqHz)) * width;
      ctx.strokeStyle = marker.color;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.moveTo(x, height - 6);
      ctx.lineTo(x, height);
      ctx.stroke();

      ctx.globalAlpha = 0.9;
      ctx.fillStyle = marker.color;
      ctx.fillText(marker.label, x, height * 0.42);
    }

    if (activePeakHz && activePeakHz >= this.minFreqHz && activePeakHz <= this.maxFreqHz) {
      const px = ((activePeakHz - this.minFreqHz) / (this.maxFreqHz - this.minFreqHz)) * width;
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.moveTo(px - 4, height);
      ctx.lineTo(px + 4, height);
      ctx.lineTo(px, height - 6);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  pushFrame(frame: SpectrumFrame): void {
    const { width, height } = this.canvas;
    const rowStep = 2;

    // Scroll existing waterfall down by 2 px
    this.ctx.drawImage(this.canvas, 0, 0, width, height - rowStep, 0, rowStep, width, height - rowStep);

    if (!this.rowImageData || this.rowImageData.width !== width) {
      this.rowImageData = this.ctx.createImageData(width, rowStep);
    }

    const data = this.rowImageData.data;
    const bins = frame.bins;
    const numBins = bins.length;
    for (let x = 0; x < width; x++) {
      const normX = x / Math.max(1, width - 1);
      const binPos = normX * (numBins - 1);
      const b0 = Math.floor(binPos);
      const b1 = Math.min(numBins - 1, b0 + 1);
      const frac = binPos - b0;
      const val = bins[b0] * (1 - frac) + bins[b1] * frac;
      const [r, g, b] = energyToRgb(val);
      for (let ry = 0; ry < rowStep; ry++) {
        const p = (ry * width + x) * 4;
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
        data[p + 3] = 255;
      }
    }

    // Subtle vertical frequency guide ticks inside the top row
    for (const marker of MARKERS) {
      const mx = Math.round(((marker.hz - this.minFreqHz) / (this.maxFreqHz - this.minFreqHz)) * (width - 1));
      if (mx >= 0 && mx < width) {
        const p = mx * 4;
        data[p] = Math.min(255, data[p] + 28);
        data[p + 1] = Math.min(255, data[p + 1] + 28);
        data[p + 2] = Math.min(255, data[p + 2] + 38);
      }
    }

    this.ctx.putImageData(this.rowImageData, 0, 0);
    this.drawRuler(frame.rms > 0.02 ? frame.peakHz : undefined);
  }
}
