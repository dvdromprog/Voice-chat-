// Host-mode audio mixer: the room creator decodes every guest's mic and builds
// a personal mix for each guest (everyone except that guest, plus the host mic).
// Guests receive a single mixed track, so no per-track renegotiation is needed.
export class HostMixer {
  private ctx: AudioContext | null = null;
  private sources = new Map<
    string,
    { source: MediaStreamAudioSourceNode; stream: MediaStream }
  >();
  private outputs = new Map<
    string,
    {
      dest: MediaStreamAudioDestinationNode;
      stream: MediaStream;
      gains: Map<string, GainNode>;
    }
  >();
  private micSource: MediaStreamAudioSourceNode | null = null;

  private ensureCtx(): AudioContext {
    if (!this.ctx) this.ctx = new AudioContext();
    return this.ctx;
  }

  resume(): void {
    void this.ctx?.resume();
  }

  addSource(peerId: string, stream: MediaStream): void {
    const ctx = this.ensureCtx();
    this.removeSource(peerId);
    const source = ctx.createMediaStreamSource(stream);
    this.sources.set(peerId, { source, stream });
    for (const [outPeerId, out] of this.outputs) {
      if (outPeerId === peerId) continue; // never echo a guest's own voice back
      const gain = ctx.createGain();
      source.connect(gain);
      gain.connect(out.dest);
      out.gains.set(peerId, gain);
    }
  }

  removeSource(peerId: string): void {
    const entry = this.sources.get(peerId);
    if (entry) {
      try {
        entry.source.disconnect();
      } catch {
        // already disconnected
      }
      this.sources.delete(peerId);
    }
    for (const out of this.outputs.values()) {
      const gain = out.gains.get(peerId);
      if (gain) {
        try {
          gain.disconnect();
        } catch {
          // already disconnected
        }
        out.gains.delete(peerId);
      }
    }
  }

  setMic(stream: MediaStream | null): void {
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // already disconnected
      }
      this.micSource = null;
    }
    if (!stream) return;
    const ctx = this.ensureCtx();
    this.micSource = ctx.createMediaStreamSource(stream);
    for (const out of this.outputs.values()) {
      this.micSource.connect(out.dest);
    }
  }

  getMixFor(peerId: string): MediaStream {
    const existing = this.outputs.get(peerId);
    if (existing) return existing.stream;
    const ctx = this.ensureCtx();
    const dest = ctx.createMediaStreamDestination();
    const gains = new Map<string, GainNode>();
    for (const [srcPeerId, entry] of this.sources) {
      if (srcPeerId === peerId) continue;
      const gain = ctx.createGain();
      entry.source.connect(gain);
      gain.connect(dest);
      gains.set(srcPeerId, gain);
    }
    if (this.micSource) this.micSource.connect(dest);
    this.outputs.set(peerId, { dest, stream: dest.stream, gains });
    return dest.stream;
  }

  removeOutput(peerId: string): void {
    const out = this.outputs.get(peerId);
    if (!out) return;
    for (const gain of out.gains.values()) {
      try {
        gain.disconnect();
      } catch {
        // already disconnected
      }
    }
    try {
      out.dest.disconnect();
    } catch {
      // already disconnected
    }
    this.outputs.delete(peerId);
  }

  dispose(): void {
    for (const id of Array.from(this.outputs.keys())) this.removeOutput(id);
    for (const id of Array.from(this.sources.keys())) this.removeSource(id);
    this.setMic(null);
    void this.ctx?.close();
    this.ctx = null;
  }
}
