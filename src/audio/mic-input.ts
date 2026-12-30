export interface MicSession {
  sampleRate: number;
  deviceLabel: string;
  stop: () => Promise<void>;
}

/**
 * List available audio input devices. Labels are populated after mic permission is granted.
 */
export async function listAudioInputs(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'audioinput');
}

/**
 * Open a raw (unprocessed) microphone / virtual-cable audio stream using AudioWorklet
 * (falling back cleanly to ScriptProcessorNode only if AudioWorklet is unavailable).
 *
 * Explicitly disables echo cancellation, noise suppression, and AGC so browser DSP
 * does not distort SSTV FM tones (1100–2300 Hz).
 */
export async function startMicCapture(
  onChunk: (samples: Float32Array) => void,
  deviceId?: string,
): Promise<MicSession> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access is not supported in this browser (requires HTTPS).');
  }

  const audioConstraints: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 1 },
  };
  if (deviceId) {
    audioConstraints.deviceId = { exact: deviceId };
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
  const track = stream.getAudioTracks()[0];
  const deviceLabel = track?.label || 'Default Microphone';

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  const source = audioCtx.createMediaStreamSource(stream);
  let workletNode: AudioWorkletNode | null = null;
  let scriptNode: ScriptProcessorNode | null = null;
  let silentGain: GainNode | null = null;

  if (audioCtx.audioWorklet) {
    // Subpath-safe relative URL for GitHub Pages
    const workletUrl = new URL('./capture-worklet.js', document.baseURI).href;
    await audioCtx.audioWorklet.addModule(workletUrl);
    workletNode = new AudioWorkletNode(audioCtx, 'sstv-capture-processor');
    workletNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
      onChunk(e.data);
    };
    source.connect(workletNode);
  } else {
    // Legacy fallback for older browsers
    scriptNode = audioCtx.createScriptProcessor(2048, 1, 1);
    scriptNode.onaudioprocess = (e) => {
      const ch = e.inputBuffer.getChannelData(0);
      onChunk(new Float32Array(ch));
    };
    silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    source.connect(scriptNode);
    scriptNode.connect(silentGain);
    silentGain.connect(audioCtx.destination);
  }

  return {
    sampleRate: audioCtx.sampleRate,
    deviceLabel,
    stop: async () => {
      try {
        workletNode?.port.close();
        workletNode?.disconnect();
        scriptNode?.disconnect();
        silentGain?.disconnect();
        source.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        if (audioCtx.state !== 'closed') {
          await audioCtx.close();
        }
      } catch {
        // Ignore teardown errors
      }
    },
  };
}
