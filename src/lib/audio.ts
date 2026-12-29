import { AUDIO_PRESETS } from '../types/volna';
import type { AudioSettings, AudioStats } from '../types/volna';

/**
 * Tunes WebRTC SDP for Opus low-latency high-clarity voice/music transmission.
 * Injects minptime=10 (10ms frame duration), FEC, DTX, stereo, and target bitrate.
 */
export function tuneOpusSdp(sdp: string, settings: AudioSettings): string {
  const preset = AUDIO_PRESETS[settings.preset] || AUDIO_PRESETS.voice;
  const lines = sdp.split(/\r\n/);

  // Find Opus payload type from rtpmap
  let opusPt: string | null = null;
  for (const line of lines) {
    const match = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
    if (match) {
      opusPt = match[1];
      break;
    }
  }
  if (!opusPt) return sdp;

  const targetParams: Record<string, string> = {
    minptime: String(preset.minptime),
    useinbandfec: settings.fec ? '1' : '0',
    usedtx: settings.dtx ? '1' : '0',
    stereo: String(preset.stereo),
    'sprop-stereo': String(preset.stereo),
    maxaveragebitrate: String(preset.bitrate),
    maxplaybackrate: String(preset.maxplaybackrate),
  };

  let fmtpIndex = -1;
  const fmtpPrefix = `a=fmtp:${opusPt} `;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith(fmtpPrefix)) {
      fmtpIndex = i;
      break;
    }
  }

  if (fmtpIndex >= 0) {
    const existing = lines[fmtpIndex].slice(fmtpPrefix.length).trim();
    const paramMap = new Map<string, string>();
    for (const part of existing.split(';')) {
      const kv = part.trim().split('=');
      if (kv.length === 2) {
        paramMap.set(kv[0].trim(), kv[1].trim());
      }
    }
    for (const [k, v] of Object.entries(targetParams)) {
      paramMap.set(k, v);
    }
    const serialized = Array.from(paramMap.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join(';');
    lines[fmtpIndex] = `${fmtpPrefix}${serialized}`;
  } else {
    const rtpmapIndex = lines.findIndex((l) => l.startsWith(`a=rtpmap:${opusPt} `));
    if (rtpmapIndex >= 0) {
      const serialized = Object.entries(targetParams)
        .map(([k, v]) => `${k}=${v}`)
        .join(';');
      lines.splice(rtpmapIndex + 1, 0, `${fmtpPrefix}${serialized}`);
    }
  }

  return lines.join('\r\n');
}

export async function createMicStream(settings: AudioSettings): Promise<MediaStream> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('Браузер не поддерживает захват микрофона (нужен HTTPS или localhost).');
  }
  const preset = AUDIO_PRESETS[settings.preset] || AUDIO_PRESETS.voice;
  const audioConstraints: MediaTrackConstraints = {
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseSuppression,
    autoGainControl: settings.autoGainControl,
    sampleRate: { ideal: 48000 },
    channelCount: { ideal: preset.stereo === 1 ? 2 : 1 },
  };
  if (settings.inputDeviceId) {
    audioConstraints.deviceId = { exact: settings.inputDeviceId };
  }

  try {
    return await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
  } catch (err) {
    // Fallback without strict deviceId if device was unplugged
    if (settings.inputDeviceId) {
      delete audioConstraints.deviceId;
      return await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
    }
    throw err;
  }
}

export async function listAudioDevices(): Promise<{
  inputs: MediaDeviceInfo[];
  outputs: MediaDeviceInfo[];
}> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
    return { inputs: [], outputs: [] };
  }
  const all = await navigator.mediaDevices.enumerateDevices();
  return {
    inputs: all.filter((d) => d.kind === 'audioinput'),
    outputs: all.filter((d) => d.kind === 'audiooutput'),
  };
}

let sharedAudioCtx: AudioContext | null = null;

export function getSharedAudioContext(): AudioContext {
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedAudioCtx = new AudioCtx({ latencyHint: 'interactive', sampleRate: 48000 });
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume();
  }
  return sharedAudioCtx;
}

export class StreamLevelMonitor {
  private source: MediaStreamAudioSourceNode;
  private analyser: AnalyserNode;
  private buffer: Float32Array<ArrayBuffer>;
  private stopped = false;

  constructor(stream: MediaStream) {
    const ctx = getSharedAudioContext();
    this.source = ctx.createMediaStreamSource(stream);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256; // Ultra low memory & latency (~5.3ms at 48kHz)
    this.analyser.smoothingTimeConstant = 0.25;
    this.source.connect(this.analyser);
    this.buffer = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
  }

  getDbLevel(): { db: number; normalized: number } {
    if (this.stopped) return { db: -100, normalized: 0 };
    this.analyser.getFloatTimeDomainData(this.buffer);
    let sumSq = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      const sample = this.buffer[i];
      sumSq += sample * sample;
    }
    const rms = Math.sqrt(sumSq / this.buffer.length);
    const db = rms > 0.00001 ? 20 * Math.log10(rms) : -100;
    // Map -65 dB .. 0 dB to 0 .. 1
    const normalized = Math.max(0, Math.min(1, (db + 65) / 65));
    return { db, normalized };
  }

  stop(): void {
    this.stopped = true;
    try {
      this.source.disconnect();
      this.analyser.disconnect();
    } catch {
      // ignore disconnect errors
    }
  }
}

export class PeerAudioPlayer {
  private audioEl: HTMLAudioElement;
  private gainNode: GainNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private levelMonitor: StreamLevelMonitor | null = null;
  private volume = 1;
  private deafened = false;

  constructor(stream: MediaStream, outputDeviceId?: string) {
    this.audioEl = document.createElement('audio');
    this.audioEl.autoplay = true;
    this.audioEl.setAttribute('playsinline', 'true');
    this.audioEl.srcObject = stream;
    // Mute raw HTMLAudioElement if routed via Web Audio GainNode for >100% boost
    try {
      const ctx = getSharedAudioContext();
      this.sourceNode = ctx.createMediaStreamSource(stream);
      this.gainNode = ctx.createGain();
      this.gainNode.gain.value = this.volume;
      this.sourceNode.connect(this.gainNode);
      this.gainNode.connect(ctx.destination);
      this.audioEl.muted = true;
    } catch {
      this.audioEl.volume = Math.min(1, this.volume);
    }

    this.levelMonitor = new StreamLevelMonitor(stream);

    if (outputDeviceId) {
      void this.setOutputDevice(outputDeviceId);
    }
    void this.audioEl.play().catch(() => {
      // Autoplay policies may require user gesture (already triggered by Join Voice)
    });
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(2, vol));
    if (this.gainNode) {
      this.gainNode.gain.value = this.deafened ? 0 : this.volume;
    } else {
      this.audioEl.volume = this.deafened ? 0 : Math.min(1, this.volume);
    }
  }

  setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    if (this.gainNode) {
      this.gainNode.gain.value = deafened ? 0 : this.volume;
    } else {
      this.audioEl.muted = deafened;
    }
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    const el = this.audioEl as HTMLAudioElement & {
      setSinkId?: (id: string) => Promise<void>;
    };
    if (el.setSinkId && deviceId) {
      try {
        await el.setSinkId(deviceId);
      } catch {
        // Ignore unsupported sinkId
      }
    }
  }

  getSpeakingLevel(): { db: number; normalized: number } {
    return this.levelMonitor ? this.levelMonitor.getDbLevel() : { db: -100, normalized: 0 };
  }

  dispose(): void {
    this.levelMonitor?.stop();
    this.levelMonitor = null;
    try {
      this.sourceNode?.disconnect();
      this.gainNode?.disconnect();
    } catch {
      // ignore
    }
    this.audioEl.pause();
    this.audioEl.srcObject = null;
  }
}

export interface PrevAudioByteSample {
  bytes: number;
  ts: number;
  packetsLost: number;
  packetsReceived: number;
}

export async function readPeerAudioStats(
  pc: RTCPeerConnection,
  prev?: PrevAudioByteSample
): Promise<{ stats: AudioStats; sample: PrevAudioByteSample }> {
  const report = await pc.getStats();
  let rttMs: number | null = null;
  let jitterMs: number | null = null;
  let packetsLost = 0;
  let packetsReceived = 0;
  let bytesReceived = 0;
  let bytesSent = 0;
  let codecId: string | null = null;
  let codecName = 'Opus';
  let sampleRate = 48000;
  let ts = Date.now();

  const codecs = new Map<string, { mimeType?: string; clockRate?: number }>();

  report.forEach((stat) => {
    if (stat.type === 'codec') {
      codecs.set(stat.id, {
        mimeType: stat.mimeType,
        clockRate: stat.clockRate,
      });
    }
    if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && stat.nominated) {
      if (typeof stat.currentRoundTripTime === 'number') {
        rttMs = Math.round(stat.currentRoundTripTime * 1000);
      }
    }
    if (stat.type === 'inbound-rtp' && stat.kind === 'audio') {
      if (typeof stat.jitter === 'number') {
        jitterMs = Math.round(stat.jitter * 1000 * 10) / 10;
      }
      packetsLost += stat.packetsLost || 0;
      packetsReceived += stat.packetsReceived || 0;
      bytesReceived += stat.bytesReceived || 0;
      if (stat.codecId) codecId = stat.codecId;
      if (stat.timestamp) ts = stat.timestamp;
    }
    if (stat.type === 'outbound-rtp' && stat.kind === 'audio') {
      bytesSent += stat.bytesSent || 0;
      if (!codecId && stat.codecId) codecId = stat.codecId;
    }
  });

  if (codecId) {
    const info = codecs.get(codecId);
    if (info?.mimeType) {
      codecName = info.mimeType.replace(/^audio\//i, '').toUpperCase();
    }
    if (info?.clockRate) sampleRate = info.clockRate;
  }

  const totalBytes = bytesReceived + bytesSent;
  let bitrateKbps: number | null = null;
  let packetLossPct: number | null = null;

  if (prev && ts > prev.ts) {
    const dtSec = (ts - prev.ts) / 1000;
    if (dtSec > 0.1 && totalBytes >= prev.bytes) {
      bitrateKbps = Math.round(((totalBytes - prev.bytes) * 8) / dtSec / 1000);
    }
    const dLost = packetsLost - prev.packetsLost;
    const dRecv = packetsReceived - prev.packetsReceived;
    const dTotal = dLost + dRecv;
    if (dTotal > 0) {
      packetLossPct = Math.round((Math.max(0, dLost) / dTotal) * 1000) / 10;
    }
  }

  return {
    stats: {
      rttMs,
      jitterMs,
      packetLossPct,
      bitrateKbps,
      codec: codecName,
      sampleRate,
    },
    sample: {
      bytes: totalBytes,
      ts,
      packetsLost,
      packetsReceived,
    },
  };
}
