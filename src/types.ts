export type ModeId =
  | 'martin1'
  | 'martin2'
  | 'scottie1'
  | 'scottie2'
  | 'robot36'
  | 'robot72'
  | 'pd120'
  | 'pd180';

export type ModeFamily = 'martin' | 'scottie' | 'robot36' | 'robot72' | 'pd';

export interface SstvModeSpec {
  id: ModeId;
  name: string;
  family: ModeFamily;
  visCode: number;
  width: number;
  height: number;
  /** Approximate total image duration in seconds. */
  durationSec: number;
  /** Sync pulse duration in ms (1200 Hz). */
  syncMs: number;
  /** Porch duration in ms (1500 Hz). */
  porchMs: number;
  /** Separator duration in ms (1500 Hz or 1900/2300 Hz depending on family). */
  sepMs: number;
  /** Main channel duration in ms (GBR channel, Y channel, or PD component). */
  scanMs: number;
  /** Secondary chroma channel duration in ms (Robot 36/72). */
  chromaMs?: number;
  /** Secondary porch in ms (Robot 36/72 separator porch at 1900 Hz). */
  sepPorchMs?: number;
  /** Total duration of one transmitted sync unit in ms (1 row, or 2 rows for PD). */
  lineTotalMs: number;
  /** Number of physical image rows per transmitted sync unit. */
  rowsPerLine: number;
  description: string;
}

export type DecoderPhase =
  | 'idle'
  | 'listening'
  | 'vis_detected'
  | 'decoding'
  | 'complete';

export interface DecoderSettings {
  /** 'auto' uses VIS detection; otherwise forces the chosen mode. */
  mode: 'auto' | ModeId;
  /** Manual slant adjustment in percent (-2.0 to +2.0). */
  slantPct: number;
  /** Horizontal phase shift in pixels (-width/2 to +width/2). */
  phasePx: number;
  /** Frequency calibration offset in Hz (-150 to +150). */
  freqOffsetHz: number;
  /** When true, automatically resume listening for the next VIS after an image finishes. */
  autoRestart: boolean;
  /** When true, refine slant from detected 1200 Hz sync pulses. */
  autoSlant: boolean;
}

export interface SpectrumFrame {
  /** Magnitudes normalized 0..1 across [minFreqHz..maxFreqHz]. */
  bins: Float32Array;
  minFreqHz: number;
  maxFreqHz: number;
  /** RMS audio level 0..1. */
  rms: number;
  /** Peak/instantaneous estimated frequency in Hz. */
  peakHz: number;
}

export type WorkerInMessage =
  | {
      type: 'init';
      sampleRate: number;
      isLive: boolean;
      settings: DecoderSettings;
    }
  | {
      type: 'audio';
      samples: Float32Array;
    }
  | {
      type: 'end';
    }
  | {
      type: 'settings';
      settings: DecoderSettings;
    }
  | {
      type: 'forceStart';
      mode?: ModeId;
    }
  | {
      type: 'redecode';
      settings: DecoderSettings;
    }
  | {
      type: 'reset';
    };

export type WorkerOutMessage =
  | {
      type: 'status';
      phase: DecoderPhase;
      message: string;
      modeId?: ModeId;
      visCode?: number;
      line?: number;
      totalLines?: number;
      estimatedSlantPct?: number;
    }
  | {
      type: 'imageStart';
      mode: SstvModeSpec;
      visCode?: number;
    }
  | {
      type: 'scanline';
      y: number;
      width: number;
      /** RGBA Uint8ClampedArray for one row (length = width * 4). */
      rgba: Uint8ClampedArray;
      progress: number;
    }
  | {
      type: 'imageComplete';
      mode: SstvModeSpec;
      estimatedSlantPct: number;
      durationMs: number;
      /** Full RGBA image buffer (width * height * 4) for instant gallery saving. */
      rgba: Uint8ClampedArray;
    }
  | {
      type: 'spectrum';
      frame: SpectrumFrame;
    }
  | {
      type: 'log';
      level: 'info' | 'warn' | 'error';
      text: string;
    };
