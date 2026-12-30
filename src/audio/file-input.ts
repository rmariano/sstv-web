export interface DecodedAudioFile {
  samples: Float32Array;
  sampleRate: number;
  durationSec: number;
  channels: number;
}

/**
 * Decode an uploaded audio file (WAV, MP3, OGG, M4A, FLAC) entirely client-side
 * using Web Audio API's decodeAudioData and mix down to mono Float32 PCM.
 */
export async function decodeAudioFile(file: File): Promise<DecodedAudioFile> {
  const arrayBuffer = await file.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  try {
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    const channels = audioBuffer.numberOfChannels;
    const len = audioBuffer.length;
    const mono = new Float32Array(len);

    if (channels === 1) {
      mono.set(audioBuffer.getChannelData(0));
    } else {
      const inv = 1 / channels;
      for (let c = 0; c < channels; c++) {
        const data = audioBuffer.getChannelData(c);
        for (let i = 0; i < len; i++) {
          mono[i] += data[i] * inv;
        }
      }
    }

    return {
      samples: mono,
      sampleRate: audioBuffer.sampleRate,
      durationSec: audioBuffer.duration,
      channels,
    };
  } finally {
    if (audioCtx.state !== 'closed') {
      await audioCtx.close().catch(() => {});
    }
  }
}
