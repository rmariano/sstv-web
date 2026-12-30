# SSTV Web Decoder

A **100% client-side** Slow-Scan Television (SSTV) image decoder that runs entirely in the browser and deploys cleanly to **GitHub Pages** — supporting both **audio file uploads** and **live microphone decoding**.

Zero backend, zero uploads, zero `SharedArrayBuffer` / custom HTTP headers required.

## Supported Modes

| Family | Mode | VIS Code | Resolution | Color Format | Approx. Time |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Martin** | M1 | `44` (`0x2C`) | 320 × 256 | RGB (GBR) | ~114 s |
| **Martin** | M2 | `40` (`0x28`) | 320 × 256 | RGB (GBR) | ~58 s |
| **Scottie** | S1 | `60` (`0x3C`) | 320 × 256 | RGB (GBR) | ~110 s |
| **Scottie** | S2 | `56` (`0x38`) | 320 × 256 | RGB (GBR) | ~71 s |
| **Robot** | Robot 36 | `8` (`0x08`) | 320 × 240 | YCrCb (4:2:0) | ~36 s |
| **Robot** | Robot 72 | `12` (`0x0C`) | 320 × 240 | YCrCb (4:2:2) | ~72 s |
| **PD** | PD120 | `95` (`0x5F`) | 640 × 496 | YCrCb (paired rows) | ~126 s |
| **PD** | PD180 | `96` (`0x60`) | 640 × 496 | YCrCb (paired rows) | ~187 s |

## Features

- **100% client-side DSP** in a dedicated Web Worker:
  - Bandpass FIR pre-filter (`950–2550 Hz`)
  - Hilbert analytic-signal (`I/Q`) FM demodulator with automatic decimation
  - Streaming VIS header state machine (auto mode detection + parity check)
  - 1200 Hz horizontal sync tracker with ordinary-least-squares slant estimation
- **Upload Audio**: Drag-and-drop WAV, MP3, OGG, M4A, or FLAC with instant re-decode on slant/phase/mode changes.
- **Live Microphone**: `AudioWorklet` raw capture (`echoCancellation`, `noiseSuppression`, and `autoGainControl` disabled), device selector, RMS level meter, Force Trigger for mid-transmission tuning, and continuous auto-restart for ISS passes.
- **Live Tuning Waterfall**: Real-time SDR-style spectrum waterfall with reference lines at `1200 Hz` (Sync), `1500 Hz` (Black), `1900 Hz` (VIS), and `2300 Hz` (White).
- **Built-in Demo Signals**: Synthesize Robot 36, Martin M2, or Scottie S2 test cards in the browser (or download sample WAVs) to verify decoding immediately.
- **Session Gallery & PNG Export**: Review and download any image decoded during your session.

## Local Development

```bash
npm install
npm run dev      # Start Vite dev server
npm test         # Run Vitest DSP tests
npm run build    # Type-check and build static dist/
npm run preview  # Preview the production build locally
```

## Deploy to GitHub Pages

This repo includes [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) and uses `base: './'` in `vite.config.ts` so all scripts, the Web Worker, and `capture-worklet.js` load correctly under `https://<user>.github.io/<repo>/`.

1. Push this repository to a **public** GitHub repository on the `main` branch.
2. Open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. The workflow runs `npm ci`, `npm test`, `npm run build`, and deploys `dist/` automatically.
