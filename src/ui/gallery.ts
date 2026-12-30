import type { SstvModeSpec } from '../types';

export interface GalleryItem {
  id: string;
  mode: SstvModeSpec;
  timestamp: Date;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  dataUrl: string;
}

/**
 * In-browser session gallery storing decoded SSTV images so users can inspect
 * or download previous frames received during a live pass.
 */
export class GalleryView {
  private readonly container: HTMLElement;
  private readonly countBadge: HTMLElement;
  private readonly onSelect: (item: GalleryItem) => void;
  private readonly items: GalleryItem[] = [];
  private readonly maxItems = 24;

  constructor(
    container: HTMLElement,
    countBadge: HTMLElement,
    onSelect: (item: GalleryItem) => void,
  ) {
    this.container = container;
    this.countBadge = countBadge;
    this.onSelect = onSelect;
    this.render();
  }

  add(mode: SstvModeSpec, rgba: Uint8ClampedArray): GalleryItem {
    // Render thumbnail PNG data URL locally
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = mode.width;
    tempCanvas.height = mode.height;
    const ctx = tempCanvas.getContext('2d');
    if (ctx) {
      const copy = new Uint8ClampedArray(rgba);
      ctx.putImageData(new ImageData(copy, mode.width, mode.height), 0, 0);
    }
    const dataUrl = tempCanvas.toDataURL('image/png');

    const item: GalleryItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      mode,
      timestamp: new Date(),
      width: mode.width,
      height: mode.height,
      rgba: rgba.slice(),
      dataUrl,
    };

    this.items.unshift(item);
    if (this.items.length > this.maxItems) {
      this.items.pop();
    }
    this.render();
    return item;
  }

  clear(): void {
    this.items.length = 0;
    this.render();
  }

  private render(): void {
    this.countBadge.textContent = String(this.items.length);
    if (this.items.length === 0) {
      this.container.innerHTML =
        '<p class="gallery-empty">Decoded images from this session will appear here for one-click review & PNG download.</p>';
      return;
    }

    this.container.innerHTML = '';
    for (const item of this.items) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'gallery-card';
      card.title = `${item.mode.name} — click to load into main view`;

      const img = document.createElement('img');
      img.src = item.dataUrl;
      img.alt = `${item.mode.name} decoded image`;

      const meta = document.createElement('div');
      meta.className = 'gallery-meta';
      const timeStr = item.timestamp.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      meta.innerHTML = `<strong>${item.mode.name}</strong><span>${timeStr}</span>`;

      card.appendChild(img);
      card.appendChild(meta);
      card.addEventListener('click', () => this.onSelect(item));
      this.container.appendChild(card);
    }
  }
}
