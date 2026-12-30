import type { SstvModeSpec } from '../types';

/**
 * Progressive SSTV image canvas manager supporting crisp scanline updates,
 * mode dimension switching, full image restoration, and PNG export.
 */
export class ImageCanvasView {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private activeMode: SstvModeSpec | null = null;
  private rowImageData: ImageData | null = null;
  private hasImage = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not acquire 2D context for image canvas');
    this.ctx = ctx;
    this.showPlaceholder();
  }

  showPlaceholder(): void {
    this.activeMode = null;
    this.hasImage = false;
    this.canvas.width = 640;
    this.canvas.height = 480;
    const ctx = this.ctx;
    ctx.fillStyle = '#080e1a';
    ctx.fillRect(0, 0, 640, 480);

    // Subtle scanline grid
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.07)';
    ctx.lineWidth = 1;
    for (let y = 0; y < 480; y += 24) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(640, y);
      ctx.stroke();
    }
    for (let x = 0; x < 640; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 480);
      ctx.stroke();
    }

    ctx.fillStyle = '#64748b';
    ctx.font = '600 18px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Awaiting SSTV Signal', 320, 228);
    ctx.font = '400 13px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#475569';
    ctx.fillText('Upload an audio recording, start live mic listening, or try a built-in demo signal', 320, 256);
  }

  beginImage(mode: SstvModeSpec): void {
    this.activeMode = mode;
    this.hasImage = true;
    this.canvas.width = mode.width;
    this.canvas.height = mode.height;
    this.ctx.fillStyle = '#080e1a';
    this.ctx.fillRect(0, 0, mode.width, mode.height);
    this.rowImageData = this.ctx.createImageData(mode.width, 1);
  }

  drawScanline(y: number, width: number, rgba: Uint8ClampedArray): void {
    if (!this.rowImageData || this.rowImageData.width !== width) {
      this.rowImageData = this.ctx.createImageData(width, 1);
    }
    this.rowImageData.data.set(rgba);
    this.ctx.putImageData(this.rowImageData, 0, y);
    this.hasImage = true;
  }

  drawFullImage(width: number, height: number, rgba: Uint8ClampedArray, mode?: SstvModeSpec): void {
    if (mode) this.activeMode = mode;
    this.canvas.width = width;
    this.canvas.height = height;
    const copy = new Uint8ClampedArray(rgba);
    const imgData = new ImageData(copy, width, height);
    this.ctx.putImageData(imgData, 0, 0);
    this.hasImage = true;
  }

  setCrispRendering(crisp: boolean): void {
    this.canvas.style.imageRendering = crisp ? 'pixelated' : 'auto';
  }

  canExport(): boolean {
    return this.hasImage;
  }

  exportPng(): void {
    if (!this.hasImage) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const modeSlug = this.activeMode ? this.activeMode.id : 'image';
    const link = document.createElement('a');
    link.download = `sstv-${modeSlug}-${stamp}.png`;
    link.href = this.canvas.toDataURL('image/png');
    link.click();
  }
}
