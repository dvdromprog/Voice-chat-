import type {
  AppSettings,
  AudioStats,
  EncryptedBlob,
  FileAttachmentMeta,
  ManualOfferPayload,
  PeerPresence,
  Room,
  UserProfile,
} from '../types/volna';
import {
  base64ToBytes,
  bytesToBase64,
  decodeInviteCode,
  decryptBytes,
  encodeInviteCode,
  encryptBytes,
  toArrayBuffer,
} from './crypto';
import {
  PeerAudioPlayer,
  readPeerAudioStats,
  tuneOpusSdp,
} from './audio';
import type { PrevAudioByteSample } from './audio';
import { HostMixer } from './host-mixer';
import { MAX_MESH_PEERS, MAX_ROOM_PEERS } from './limits';

const FILE_CHUNK_SIZE = 16 * 1024; // 16KB encrypted chunks keep RAM low & prevent SCTP stalls

interface WireTextMessage {
  kind: 'msg';
  id: string;
  roomSignalCode: string;
  roomId: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  senderFingerprint: string;
  timestamp: number;
  encrypted: EncryptedBlob;
  file?: FileAttachmentMeta;
  system?: boolean;
}

interface WirePresence {
  kind: 'presence';
  peerId: string;
  hostMode?: boolean;
  name: string;
  avatarColor: string;
  fingerprint: string;
  publicKeyJwk: JsonWebKey;
  inVoice: boolean;
  muted: boolean;
  speaking: boolean;
}

interface WireFileStart {
  kind: 'file-start';
  fileId: string;
  roomSignalCode: string;
  roomId: string;
  name: string;
  mimeType: string;
  size: number;
  cid: string;
  totalChunks: number;
  encrypted: boolean;
}

interface WireFileChunk {
  kind: 'file-chunk';
  fileId: string;
  index: number;
  iv: string;
  data: string; // Base64 AES-GCM encrypted chunk
}

interface WireFileEnd {
  kind: 'file-end';
  fileId: string;
}

interface WireSyncRequest {
  kind: 'sync-req';
  roomSignalCode: string;
}

// Guests ask the host (the room's server) for the message backlog it keeps.
interface WireHistoryRequest {
  kind: 'history-req';
  roomSignalCode: string;
  limit?: number;
}

interface WireHistoryResponse {
  kind: 'history-res';
  roomSignalCode: string;
  messages: WireTextMessage[];
}

type WirePacket =
  | WireTextMessage
  | WirePresence
  | WireFileStart
  | WireFileChunk
  | WireFileEnd
  | WireSyncRequest
  | WireHistoryRequest
  | WireHistoryResponse;

interface PeerSlot {
  peerId: string;
  pc: RTCPeerConnection;
  roomSignalCode: string;
  dataChannel: RTCDataChannel | null;
  fileChannel: RTCDataChannel | null;
  audioPlayer: PeerAudioPlayer | null;
  presence: PeerPresence;
  pendingIce: RTCIceCandidateInit[];
  prevAudioSample?: PrevAudioByteSample;
  isManual?: boolean;
  keyJwk?: JsonWebKey;
}

interface IncomingFileBuffer {
  meta: WireFileStart;
  chunks: Array<ArrayBuffer | null>;
  receivedCount: number;
}

interface BroadcastEnvelope {
  type: 'join' | 'leave' | 'signal' | 'peers-pong';
  roomCode: string;
  peerId: string;
  to?: string;
  name?: string;
  avatarColor?: string;
  fingerprint?: string;
  publicKey?: JsonWebKey;
  data?: unknown;
}

export interface P2PCallbacks {
  onPeersChanged: (roomSignalCode: string, peers: PeerPresence[]) => void;
  onMessageReceived: (roomSignalCode: string, packet: WireTextMessage) => void;
  onFileReceived: (
    roomSignalCode: string,
    meta: FileAttachmentMeta,
    blob: Blob
  ) => void;
  onFileProgress: (fileId: string, progressPct: number) => void;
  onAudioStats: (stats: AudioStats | null) => void;
  onSignalingState: (state: 'connected' | 'local-only' | 'connecting') => void;
  onSyncRequested: (roomSignalCode: string, fromPeerId: string) => void;
  /** A guest asked for the backlog this device keeps for the room. */
  onHistoryRequested: (roomSignalCode: string, fromPeerId: string) => void;
  /** The host answered with its backlog. */
  onHistoryReceived: (roomSignalCode: string, messages: WireTextMessage[]) => void;
  /** A peer discovered that this device is the room host. */
  onHostDiscovered: (roomSignalCode: string, hostPeerId: string) => void;
  /** A room refused a connection because it is full. */
  onRoomCapacity: (roomSignalCode: string, peers: number, capacity: number) => void;
}

function toCloneableSignal(data: unknown): unknown {
  if (!data || typeof data !== 'object') return data;
  const sdp = (data as { sdp?: unknown }).sdp;
  if (sdp && typeof sdp === 'object' && 'type' in sdp) {
    // RTCSessionDescription is not structured-cloneable, so BroadcastChannel
    // rejects it; send the plain {type, sdp} form instead.
    const plain = sdp as { type: string; sdp?: string };
    return {...(data as Record<string, unknown>), sdp: {type: plain.type, sdp: plain.sdp}};
  }
  return data;
}

export class VolnaP2PEngine {
  private profile: UserProfile;
  private settings: AppSettings;
  private callbacks: P2PCallbacks;
  private peers = new Map<string, PeerSlot>();
  private joinedCodes = new Set<string>();
  private roomKeys = new Map<string, JsonWebKey>(); // signalCode -> room AES key
  private ws: WebSocket | null = null;
  private wsReconnectTimer: number | null = null;
  private bc: BroadcastChannel | null = null;
  private localStream: MediaStream | null = null;
  private activeVoiceRoomCode: string | null = null;
  private localMuted = false;
  private localDeafened = false;
  private localSpeaking = false;
  private incomingFiles = new Map<string, IncomingFileBuffer>();
  private seenMessageIds = new Set<string>();
  private statsTimer: number | null = null;
  private disposed = false;
  private hostRooms = new Map<string, { isHost: boolean; hostPeerId?: string }>();
  private roster = new Map<string, Map<string, PeerPresence>>();
  /** Mesh rooms that already hold their maximum number of participants. */
  private fullRooms = new Set<string>();
  private hostMixer: HostMixer | null = null;
  private historyRequested = new Set<string>();

  constructor(
    profile: UserProfile,
    settings: AppSettings,
    callbacks: P2PCallbacks
  ) {
    this.profile = profile;
    this.settings = settings;
    this.callbacks = callbacks;

    this.initBroadcastChannel();
    if (settings.useSignalingRelay) {
      this.connectWebSocket();
    } else {
      this.callbacks.onSignalingState('local-only');
    }
    this.startStatsLoop();
  }

  setRoomHostMode(roomSignalCode: string, isHost: boolean, hostPeerId?: string): void {
    this.hostRooms.set(roomSignalCode, { isHost, hostPeerId });
    if (isHost && !this.hostMixer) this.hostMixer = new HostMixer();
  }

  private roomPeerCount(roomSignalCode: string): number {
    let count = 0;
    for (const slot of this.peers.values()) {
      if (slot.roomSignalCode === roomSignalCode) count++;
    }
    return count;
  }

  /** Everyone we know about in the room: direct peers plus relayed roster. */
  private roomParticipantCount(roomSignalCode: string): number {
    const ids = new Set<string>();
    for (const slot of this.peers.values()) {
      if (slot.roomSignalCode === roomSignalCode) ids.add(slot.peerId);
    }
    const roomRoster = this.roster.get(roomSignalCode);
    if (roomRoster) for (const peerId of roomRoster.keys()) ids.add(peerId);
    return ids.size;
  }

  private capacityFor(roomSignalCode: string): number {
    return this.hostRooms.has(roomSignalCode) ? MAX_ROOM_PEERS : MAX_MESH_PEERS;
  }

  /** The host keeps the room backlog; every guest asks it once per connection. */
  private requestHistoryFrom(slot: PeerSlot): void {
    if (this.isHostOf(slot.roomSignalCode)) return;
    if (slot.dataChannel?.readyState !== 'open') return;
    const key = slot.roomSignalCode + ':' + slot.peerId;
    if (this.historyRequested.has(key)) return;
    this.historyRequested.add(key);
    slot.dataChannel.send(
      JSON.stringify({
        kind: 'history-req',
        roomSignalCode: slot.roomSignalCode,
        limit: 200,
      } satisfies WireHistoryRequest)
    );
  }

  sendHistory(roomSignalCode: string, toPeerId: string, messages: WireTextMessage[]): void {
    const slot = this.peers.get(toPeerId);
    if (slot?.dataChannel?.readyState !== 'open' || messages.length === 0) return;
    const CHUNK = 20;
    for (let i = 0; i < messages.length; i += CHUNK) {
      slot.dataChannel.send(
        JSON.stringify({
          kind: 'history-res',
          roomSignalCode,
          messages: messages.slice(i, i + CHUNK),
        } satisfies WireHistoryResponse)
      );
    }
  }

  /**
   * A guest learns from presence that its peer is the room host: keep only the
   * star link (host relays chat, files and voice) and pull the backlog.
   */
  private adoptHost(slot: PeerSlot): void {
    this.keepOnlyHost(slot.roomSignalCode, slot.peerId);
    this.requestHistoryFrom(slot);
  }

  /** Drops every non-host link and remembers the star topology. */
  private keepOnlyHost(code: string, hostPeerId: string): void {
    this.setRoomHostMode(code, false, hostPeerId);
    this.callbacks.onHostDiscovered(code, hostPeerId);
    for (const other of Array.from(this.peers.values())) {
      if (other.roomSignalCode === code && other.peerId !== hostPeerId) {
        this.removePeer(other.peerId);
      }
    }
  }

  private isHostOf(roomSignalCode: string): boolean {
    return this.hostRooms.get(roomSignalCode)?.isHost === true;
  }

  private isGuestOf(roomSignalCode: string): boolean {
    const mode = this.hostRooms.get(roomSignalCode);
    return !!mode && !mode.isHost;
  }

  updateProfile(profile: UserProfile): void {
    this.profile = profile;
    this.broadcastLocalPresence();
  }

  updateSettings(settings: AppSettings): void {
    const prevRelay = this.settings.useSignalingRelay;
    const prevSignalUrl = this.settings.signalServerUrl;
    this.settings = settings;
    if (settings.useSignalingRelay && !prevRelay) {
      this.connectWebSocket();
    } else if (!settings.useSignalingRelay && prevRelay) {
      this.disconnectWebSocket();
      this.callbacks.onSignalingState('local-only');
    } else if (
      settings.useSignalingRelay &&
      prevRelay &&
      settings.signalServerUrl !== prevSignalUrl
    ) {
      this.disconnectWebSocket();
      this.connectWebSocket();
    }
    // Update output sink device on existing remote players
    for (const slot of this.peers.values()) {
      if (slot.audioPlayer && settings.audio.outputDeviceId) {
        void slot.audioPlayer.setOutputDevice(settings.audio.outputDeviceId);
      }
    }
  }

  private initBroadcastChannel(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    this.bc = new BroadcastChannel('volna-signal-v1');
    this.bc.onmessage = (ev: MessageEvent<BroadcastEnvelope>) => {
      const msg = ev.data;
      if (!msg || msg.peerId === this.profile.peerId) return;
      if (!this.joinedCodes.has(msg.roomCode)) return;

      if (msg.type === 'join') {
        // Reply so newcomer knows we exist
        this.bc?.postMessage({
          type: 'peers-pong',
          roomCode: msg.roomCode,
          peerId: this.profile.peerId,
          to: msg.peerId,
          name: this.profile.name,
          avatarColor: this.profile.avatarColor,
          fingerprint: this.profile.fingerprint,
          publicKey: this.profile.publicKeyJwk,
        } satisfies BroadcastEnvelope);

        // Deterministic initiator avoids glare
        if (this.profile.peerId > msg.peerId) {
          void this.initiatePeerConnection(msg.roomCode, {
            peerId: msg.peerId,
            name: msg.name || 'Участник',
            avatarColor: msg.avatarColor || '#3B82F6',
            fingerprint: msg.fingerprint,
            publicKeyJwk: msg.publicKey,
          });
        }
      } else if (msg.type === 'peers-pong' && msg.to === this.profile.peerId) {
        if (this.profile.peerId > msg.peerId) {
          void this.initiatePeerConnection(msg.roomCode, {
            peerId: msg.peerId,
            name: msg.name || 'Участник',
            avatarColor: msg.avatarColor || '#3B82F6',
            fingerprint: msg.fingerprint,
            publicKeyJwk: msg.publicKey,
          });
        }
      } else if (msg.type === 'leave') {
        this.removePeer(msg.peerId);
      } else if (msg.type === 'signal' && msg.to === this.profile.peerId) {
        void this.handleIncomingSignal(msg.roomCode, msg.peerId, msg.data);
      }
    };
  }

  private resolveSignalUrl(): string | null {
    const configured = this.settings.signalServerUrl.trim();
    if (configured) {
      try {
        const u = new URL(configured);
        u.protocol = u.protocol === 'https:' || u.protocol === 'wss:' ? 'wss:' : 'ws:';
        u.pathname = '/ws/signal';
        u.search = '';
        u.hash = '';
        return u.toString();
      } catch {
        return null;
      }
    }
    // Same-origin fallback only makes sense when served over http(s) by server.ts
    if (!/^https?:$/.test(window.location.protocol)) return null;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + window.location.host + '/ws/signal';
  }

  private connectWebSocket(): void {
    if (this.disposed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const url = this.resolveSignalUrl();
    if (!url) {
      this.callbacks.onSignalingState('local-only');
      return;
    }
    this.callbacks.onSignalingState('connecting');
    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        if (this.disposed) {
          ws.close();
          return;
        }
        this.callbacks.onSignalingState('connected');
        // Re-join all active room signaling codes
        for (const code of this.joinedCodes) {
          this.sendWsJoin(code);
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string);
          if (msg.type === 'peers' && Array.isArray(msg.peers)) {
            this.adoptRosterHost(msg.roomCode, msg.peers);
            // The roster also announces the host, so a hosted room is never
            // mistaken for a mesh one and never hits the smaller mesh cap.
            if (!this.hostRooms.has(msg.roomCode)) {
              const roomSize = msg.peers.filter(
                (p: { peerId: string }) => p.peerId !== this.profile.peerId
              ).length + 1;
              if (roomSize > MAX_MESH_PEERS) {
                this.fullRooms.add(msg.roomCode);
                this.callbacks.onRoomCapacity(msg.roomCode, roomSize - 1, MAX_MESH_PEERS);
                return;
              }
              this.fullRooms.delete(msg.roomCode);
            }
            for (const p of msg.peers) {
              if (p.peerId === this.profile.peerId) continue;
              if (this.profile.peerId > p.peerId) {
                void this.initiatePeerConnection(msg.roomCode, {
                  peerId: p.peerId,
                  name: p.name,
                  avatarColor: p.avatarColor || '#3B82F6',
                  fingerprint: p.fingerprint,
                  publicKeyJwk: p.publicKey ? (JSON.parse(p.publicKey) as JsonWebKey) : undefined,
                });
              }
            }
          } else if (msg.type === 'peer-joined' && msg.peer) {
            const p = msg.peer;
            if (p.peerId === this.profile.peerId) return;
            this.adoptRosterHost(msg.roomCode, [p]);
            if (this.fullRooms.has(msg.roomCode)) return;
            if (this.profile.peerId > p.peerId) {
              void this.initiatePeerConnection(msg.roomCode, {
                peerId: p.peerId,
                name: p.name,
                avatarColor: p.avatarColor || '#3B82F6',
                fingerprint: p.fingerprint,
                publicKeyJwk: p.publicKey ? (JSON.parse(p.publicKey) as JsonWebKey) : undefined,
              });
            }
          } else if (msg.type === 'peer-left' && msg.peerId) {
            this.removePeer(msg.peerId);
          } else if (msg.type === 'signal' && msg.from) {
            void this.handleIncomingSignal(msg.roomCode, msg.from, msg.data);
          }
        } catch {
          // ignore malformed packet
        }
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        if (!this.disposed && this.settings.useSignalingRelay) {
          this.callbacks.onSignalingState('local-only');
          this.wsReconnectTimer = window.setTimeout(() => this.connectWebSocket(), 3500);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      this.callbacks.onSignalingState('local-only');
    }
  }

  private disconnectWebSocket(): void {
    if (this.wsReconnectTimer !== null) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // socket may already be closing
      }
    }
  }

  /** Learns the star topology from the relay roster, before any handshake. */
  private adoptRosterHost(
    roomSignalCode: string,
    peers: { peerId: string; hostMode?: boolean }[]
  ): void {
    if (this.isHostOf(roomSignalCode)) return;
    const host = peers.find((p) => p.hostMode && p.peerId !== this.profile.peerId);
    if (!host) return;
    const current = this.hostRooms.get(roomSignalCode);
    if (current && current.hostPeerId === host.peerId) return;
    this.keepOnlyHost(roomSignalCode, host.peerId);
    const slot = this.peers.get(host.peerId);
    if (slot) this.requestHistoryFrom(slot);
  }

  private sendWsJoin(roomCode: string): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        type: 'join',
        roomCode,
        peerId: this.profile.peerId,
        name: this.profile.name,
        avatarColor: this.profile.avatarColor,
        fingerprint: this.profile.fingerprint,
        publicKey: JSON.stringify(this.profile.publicKeyJwk),
        hostMode: this.isHostOf(roomCode),
      })
    );
  }

  private sendSignal(roomCode: string, toPeerId: string, data: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'signal',
          roomCode,
          peerId: this.profile.peerId,
          to: toPeerId,
          data,
        })
      );
    }
    try {
      this.bc?.postMessage({
        type: 'signal',
        roomCode,
        peerId: this.profile.peerId,
        to: toPeerId,
        data: toCloneableSignal(data),
      } satisfies BroadcastEnvelope);
    } catch {
      // BroadcastChannel is only a same-device fallback; the relay stays authoritative.
    }
  }

  syncRoomSubscriptions(rooms: Room[]): void {
    const desired = new Set<string>();
    for (const room of rooms) {
      desired.add(room.signalCode);
      this.roomKeys.set(room.signalCode, room.aesKeyJwk);
    }

    // Join newly added rooms
    for (const code of desired) {
      if (!this.joinedCodes.has(code)) {
        this.joinedCodes.add(code);
        this.sendWsJoin(code);
        this.bc?.postMessage({
          type: 'join',
          roomCode: code,
          peerId: this.profile.peerId,
          name: this.profile.name,
          avatarColor: this.profile.avatarColor,
          fingerprint: this.profile.fingerprint,
          publicKey: this.profile.publicKeyJwk,
        } satisfies BroadcastEnvelope);
      }
    }

    // Leave removed rooms
    for (const code of Array.from(this.joinedCodes)) {
      if (!desired.has(code)) {
        this.joinedCodes.delete(code);
        if (this.ws?.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'leave', roomCode: code }));
        }
        this.bc?.postMessage({
          type: 'leave',
          roomCode: code,
          peerId: this.profile.peerId,
        } satisfies BroadcastEnvelope);
      }
    }
  }

  private getIceServers(): RTCIceServer[] {
    return this.settings.iceServers
      .map((s) => s.trim())
      .filter(Boolean)
      .map((urls) => ({ urls }));
  }

  private createPeerSlot(
    roomSignalCode: string,
    remote: {
      peerId: string;
      name: string;
      avatarColor: string;
      fingerprint?: string;
      publicKeyJwk?: JsonWebKey;
    },
    isManual = false
  ): PeerSlot {
    const existing = this.peers.get(remote.peerId);
    if (existing) {
      if (existing.pc.connectionState !== 'failed' && existing.pc.connectionState !== 'closed') {
        return existing;
      }
      this.removePeer(remote.peerId);
    }

    const pc = new RTCPeerConnection({
      iceServers: this.getIceServers(),
      iceCandidatePoolSize: 2,
    });

    const slot: PeerSlot = {
      peerId: remote.peerId,
      pc,
      roomSignalCode,
      dataChannel: null,
      fileChannel: null,
      audioPlayer: null,
      pendingIce: [],
      isManual,
      keyJwk: this.roomKeys.get(roomSignalCode),
      presence: {
        peerId: remote.peerId,
        name: remote.name,
        avatarColor: remote.avatarColor,
        fingerprint: remote.fingerprint,
        publicKeyJwk: remote.publicKeyJwk,
        connectedAt: Date.now(),
        connectionState: 'connecting',
        transport: 'webrtc',
        inVoice: false,
        muted: false,
        speaking: false,
        volume: 1,
      },
    };

    // Host mode: send this guest a personal mix (everyone except themselves).
    // The mix already carries the host mic, so the raw local track must not be
    // added on top — that would double the host's voice for late joiners.
    const hostMix =
      this.isHostOf(roomSignalCode) && this.hostMixer
        ? this.hostMixer.getMixFor(remote.peerId)
        : null;
    if (hostMix) {
      for (const track of hostMix.getAudioTracks()) {
        pc.addTrack(track, hostMix);
      }
    } else if (this.localStream && this.activeVoiceRoomCode === roomSignalCode) {
      for (const track of this.localStream.getAudioTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && !slot.isManual) {
        this.sendSignal(roomSignalCode, remote.peerId, {
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      slot.presence.connectionState = pc.connectionState;
      this.emitPeersForRoom(roomSignalCode);
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.removePeer(remote.peerId);
      }
    };

    pc.ontrack = (ev) => {
      const [stream] = ev.streams;
      if (!stream) return;
      slot.audioPlayer?.dispose();
      const player = new PeerAudioPlayer(stream, this.settings.audio.outputDeviceId);
      player.setDeafened(this.localDeafened);
      player.setVolume(slot.presence.volume ?? 1);
      slot.audioPlayer = player;
      slot.presence.inVoice = true;
      // Host mode: feed this guest's audio into the mixes for other guests
      if (this.isHostOf(roomSignalCode) && this.hostMixer) {
        this.hostMixer.addSource(remote.peerId, stream);
      }
      this.emitPeersForRoom(roomSignalCode);
    };

    pc.ondatachannel = (ev) => {
      this.bindDataChannel(slot, ev.channel);
    };

    this.peers.set(remote.peerId, slot);
    this.emitPeersForRoom(roomSignalCode);
    return slot;
  }

  private bindDataChannel(slot: PeerSlot, ch: RTCDataChannel): void {
    ch.binaryType = 'arraybuffer';
    if (ch.label === 'volna-msg') {
      slot.dataChannel = ch;
    } else if (ch.label === 'volna-file') {
      slot.fileChannel = ch;
      ch.bufferedAmountLowThreshold = 64 * 1024;
    }

    ch.onopen = () => {
      slot.presence.connectionState = 'connected';
      this.sendPresenceToSlot(slot);
      this.emitPeersForRoom(slot.roomSignalCode);
      // Host mode: introduce the newcomer to everyone already in the room
      if (this.isHostOf(slot.roomSignalCode) && slot.dataChannel) {
        for (const other of this.peers.values()) {
          if (
            other.roomSignalCode === slot.roomSignalCode &&
            other.peerId !== slot.peerId &&
            other.dataChannel?.readyState === 'open'
          ) {
            const p = other.presence;
            slot.dataChannel.send(
              JSON.stringify({
                kind: 'presence',
                peerId: p.peerId,
                name: p.name,
                avatarColor: p.avatarColor,
                fingerprint: p.fingerprint ?? '',
                publicKeyJwk: p.publicKeyJwk ?? ({} as JsonWebKey),
                inVoice: p.inVoice ?? false,
                muted: p.muted ?? false,
                speaking: p.speaking ?? false,
              } satisfies WirePresence)
            );
          }
        }
      }
      if (ch.label === 'volna-msg') {
        // Request minimal catch-up hint from peer
        ch.send(
          JSON.stringify({
            kind: 'sync-req',
            roomSignalCode: slot.roomSignalCode,
          } satisfies WireSyncRequest)
        );
        if (this.hostRooms.get(slot.roomSignalCode)?.hostPeerId === slot.peerId) {
          this.requestHistoryFrom(slot);
        }
      }
    };

    ch.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        this.handleWirePacket(slot, ev.data);
      }
    };

    ch.onclose = () => {
      if (slot.dataChannel === ch) slot.dataChannel = null;
      if (slot.fileChannel === ch) slot.fileChannel = null;
    };
  }

  private async initiatePeerConnection(
    roomSignalCode: string,
    remote: {
      peerId: string;
      name: string;
      avatarColor: string;
      fingerprint?: string;
      publicKeyJwk?: JsonWebKey;
    }
  ): Promise<void> {
    const hostMode = this.hostRooms.get(roomSignalCode);
    if (hostMode && !hostMode.isHost && remote.peerId !== hostMode.hostPeerId) {
      return; // guests only connect to the host
    }
    const capacity = this.capacityFor(roomSignalCode);
    const current = this.roomParticipantCount(roomSignalCode);
    if (this.fullRooms.has(roomSignalCode) || current >= capacity) {
      this.callbacks.onRoomCapacity(roomSignalCode, current, capacity);
      return;
    }
    const slot = this.createPeerSlot(roomSignalCode, remote);
    if (slot.dataChannel) return;

    const msgChannel = slot.pc.createDataChannel('volna-msg', { ordered: true });
    const fileChannel = slot.pc.createDataChannel('volna-file', { ordered: true });
    this.bindDataChannel(slot, msgChannel);
    this.bindDataChannel(slot, fileChannel);

    const offer = await slot.pc.createOffer({ offerToReceiveAudio: true });
    const tunedSdp = offer.sdp ? tuneOpusSdp(offer.sdp, this.settings.audio) : undefined;
    await slot.pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });

    this.sendSignal(roomSignalCode, remote.peerId, {
      sdp: slot.pc.localDescription,
      name: this.profile.name,
      avatarColor: this.profile.avatarColor,
      fingerprint: this.profile.fingerprint,
      publicKeyJwk: this.profile.publicKeyJwk,
    });
  }

  private async handleIncomingSignal(
    roomSignalCode: string,
    fromPeerId: string,
    raw: unknown
  ): Promise<void> {
    const payload = raw as {
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
      reject?: string;
      name?: string;
      avatarColor?: string;
      fingerprint?: string;
      publicKeyJwk?: JsonWebKey;
    };

    if (payload.reject) {
      const capacity = this.capacityFor(roomSignalCode);
      this.callbacks.onRoomCapacity(roomSignalCode, this.roomPeerCount(roomSignalCode), capacity);
      this.removePeer(fromPeerId);
      return;
    }

    if (payload.sdp) {
      const hostMode = this.hostRooms.get(roomSignalCode);
      if (hostMode && !hostMode.isHost && fromPeerId !== hostMode.hostPeerId) {
        return; // guests only accept offers from the host
      }
      if (payload.sdp.type === 'offer' && !this.peers.has(fromPeerId)) {
        const capacity = this.capacityFor(roomSignalCode);
        const current = this.roomParticipantCount(roomSignalCode);
        if (this.fullRooms.has(roomSignalCode) || current >= capacity) {
          this.sendSignal(roomSignalCode, fromPeerId, { reject: 'room-full' });
          this.callbacks.onRoomCapacity(roomSignalCode, current, capacity);
          return;
        }
      }
      let slot = this.peers.get(fromPeerId);
      if (!slot) {
        slot = this.createPeerSlot(roomSignalCode, {
          peerId: fromPeerId,
          name: payload.name || 'Участник',
          avatarColor: payload.avatarColor || '#3B82F6',
          fingerprint: payload.fingerprint,
          publicKeyJwk: payload.publicKeyJwk,
        });
      }

      if (payload.sdp.type === 'offer') {
        const tunedOfferSdp = payload.sdp.sdp
          ? tuneOpusSdp(payload.sdp.sdp, this.settings.audio)
          : undefined;
        await slot.pc.setRemoteDescription({ type: 'offer', sdp: tunedOfferSdp });
        // Flush queued ICE candidates
        for (const cand of slot.pendingIce) {
          await slot.pc.addIceCandidate(cand).catch(() => {});
        }
        slot.pendingIce = [];

        const answer = await slot.pc.createAnswer();
        const tunedAnswerSdp = answer.sdp
          ? tuneOpusSdp(answer.sdp, this.settings.audio)
          : undefined;
        await slot.pc.setLocalDescription({ type: answer.type, sdp: tunedAnswerSdp });

        this.sendSignal(roomSignalCode, fromPeerId, {
          sdp: slot.pc.localDescription,
          name: this.profile.name,
          avatarColor: this.profile.avatarColor,
          fingerprint: this.profile.fingerprint,
          publicKeyJwk: this.profile.publicKeyJwk,
        });
      } else if (payload.sdp.type === 'answer') {
        if (slot.pc.signalingState === 'have-local-offer') {
          const tunedAnswerSdp = payload.sdp.sdp
            ? tuneOpusSdp(payload.sdp.sdp, this.settings.audio)
            : undefined;
          await slot.pc.setRemoteDescription({ type: 'answer', sdp: tunedAnswerSdp });
          for (const cand of slot.pendingIce) {
            await slot.pc.addIceCandidate(cand).catch(() => {});
          }
          slot.pendingIce = [];
        }
      }
    } else if (payload.candidate) {
      const slot = this.peers.get(fromPeerId);
      if (!slot) return;
      if (slot.pc.remoteDescription) {
        await slot.pc.addIceCandidate(payload.candidate).catch(() => {});
      } else {
        slot.pendingIce.push(payload.candidate);
      }
    }
  }

  private handleWirePacket(slot: PeerSlot, rawJson: string): void {
    let packet: WirePacket;
    try {
      packet = JSON.parse(rawJson) as WirePacket;
    } catch {
      return;
    }

    // Host mode: relay packets from one guest to all other guests. Backlog
    // requests/responses are point-to-point and never relayed.
    if (
      this.isHostOf(slot.roomSignalCode) &&
      packet.kind !== 'history-req' &&
      packet.kind !== 'history-res'
    ) {
      for (const other of this.peers.values()) {
        if (
          other.roomSignalCode === slot.roomSignalCode &&
          other.peerId !== slot.peerId &&
          other.dataChannel?.readyState === 'open'
        ) {
          other.dataChannel.send(rawJson);
        }
      }
    }

    if (packet.kind === 'presence') {
      // Relayed presence for peers without a direct connection (host mode guests)
      if (packet.peerId !== slot.peerId) {
        let roomRoster = this.roster.get(slot.roomSignalCode);
        if (!roomRoster) {
          roomRoster = new Map();
          this.roster.set(slot.roomSignalCode, roomRoster);
        }
        roomRoster.set(packet.peerId, {
          peerId: packet.peerId,
          name: packet.name,
          avatarColor: packet.avatarColor,
          fingerprint: packet.fingerprint,
          publicKeyJwk: packet.publicKeyJwk,
          connectedAt: Date.now(),
          connectionState: 'connected',
          transport: 'webrtc',
          inVoice: packet.inVoice,
          muted: packet.muted,
          speaking: packet.speaking,
          volume: 1,
          virtual: true,
        });
        this.emitPeersForRoom(slot.roomSignalCode);
        return;
      }
      slot.presence.name = packet.name;
      slot.presence.avatarColor = packet.avatarColor;
      slot.presence.fingerprint = packet.fingerprint;
      slot.presence.publicKeyJwk = packet.publicKeyJwk;
      slot.presence.inVoice = packet.inVoice;
      slot.presence.muted = packet.muted;
      slot.presence.speaking = packet.speaking;
      this.emitPeersForRoom(slot.roomSignalCode);
      if (packet.hostMode && !this.isHostOf(slot.roomSignalCode)) {
        this.adoptHost(slot);
      }
    } else if (packet.kind === 'msg') {
      if (this.seenMessageIds.has(packet.id)) return;
      this.seenMessageIds.add(packet.id);
      if (this.seenMessageIds.size > 1000) {
        const first = this.seenMessageIds.values().next().value;
        if (first) this.seenMessageIds.delete(first);
      }
      this.callbacks.onMessageReceived(packet.roomSignalCode, packet);
    } else if (packet.kind === 'sync-req') {
      this.callbacks.onSyncRequested(packet.roomSignalCode, slot.peerId);
    } else if (packet.kind === 'history-req') {
      this.callbacks.onHistoryRequested(packet.roomSignalCode, slot.peerId);
    } else if (packet.kind === 'history-res') {
      this.callbacks.onHistoryReceived(packet.roomSignalCode, packet.messages);
    } else if (packet.kind === 'file-start') {
      this.incomingFiles.set(packet.fileId, {
        meta: packet,
        chunks: new Array(packet.totalChunks).fill(null),
        receivedCount: 0,
      });
      this.callbacks.onFileProgress(packet.fileId, 0);
    } else if (packet.kind === 'file-chunk') {
      void this.handleFileChunk(slot, packet);
    } else if (packet.kind === 'file-end') {
      this.finalizeIncomingFile(slot, packet.fileId);
    }
  }

  private async handleFileChunk(slot: PeerSlot, packet: WireFileChunk): Promise<void> {
    const incoming = this.incomingFiles.get(packet.fileId);
    if (!incoming) return;

    const rawBytes = base64ToBytes(packet.data);
    let plainBuf = toArrayBuffer(rawBytes);

    if (incoming.meta.encrypted) {
      const keyJwk = this.roomKeys.get(incoming.meta.roomSignalCode) || slot.keyJwk;
      if (keyJwk) {
        try {
          const iv = base64ToBytes(packet.iv);
          plainBuf = await decryptBytes(plainBuf, iv, keyJwk);
        } catch {
          return;
        }
      }
    }

    if (incoming.chunks[packet.index] === null) {
      incoming.chunks[packet.index] = plainBuf;
      incoming.receivedCount++;
      const pct = Math.round((incoming.receivedCount / incoming.meta.totalChunks) * 100);
      this.callbacks.onFileProgress(packet.fileId, pct);
    }
  }

  private finalizeIncomingFile(_slot: PeerSlot, fileId: string): void {
    const incoming = this.incomingFiles.get(fileId);
    if (!incoming) return;
    const validParts = incoming.chunks.filter((c): c is ArrayBuffer => c !== null);
    if (validParts.length !== incoming.meta.totalChunks) return;

    const blob = new Blob(validParts, { type: incoming.meta.mimeType || 'application/octet-stream' });
    this.incomingFiles.delete(fileId);

    this.callbacks.onFileReceived(
      incoming.meta.roomSignalCode,
      {
        fileId: incoming.meta.fileId,
        name: incoming.meta.name,
        size: incoming.meta.size,
        mimeType: incoming.meta.mimeType,
        cid: incoming.meta.cid,
        transferMode: 'p2p',
        encrypted: incoming.meta.encrypted,
        transferProgress: 100,
      },
      blob
    );
    this.callbacks.onFileProgress(fileId, 100);
  }

  private sendPresenceToSlot(slot: PeerSlot): void {
    if (slot.dataChannel?.readyState !== 'open') return;
    const payload: WirePresence = {
      kind: 'presence',
      peerId: this.profile.peerId,
      name: this.profile.name,
      avatarColor: this.profile.avatarColor,
      fingerprint: this.profile.fingerprint,
      publicKeyJwk: this.profile.publicKeyJwk,
      inVoice: this.activeVoiceRoomCode === slot.roomSignalCode,
      muted: this.localMuted,
      speaking: this.localSpeaking,
      hostMode: this.isHostOf(slot.roomSignalCode) || undefined,
    };
    slot.dataChannel.send(JSON.stringify(payload));
  }

  private broadcastLocalPresence(): void {
    for (const slot of this.peers.values()) {
      this.sendPresenceToSlot(slot);
    }
  }

  sendEncryptedMessage(
    roomSignalCode: string,
    payload: Omit<WireTextMessage, 'kind'>
  ): number {
    this.seenMessageIds.add(payload.id);
    const packet: WireTextMessage = { kind: 'msg', ...payload };
    const raw = JSON.stringify(packet);
    let sent = 0;
    for (const slot of this.peers.values()) {
      if (slot.roomSignalCode === roomSignalCode && slot.dataChannel?.readyState === 'open') {
        slot.dataChannel.send(raw);
        sent++;
      }
    }
    return sent;
  }

  async sendEncryptedFile(
    roomSignalCode: string,
    roomId: string,
    fileMeta: FileAttachmentMeta,
    blob: Blob,
    roomKeyJwk: JsonWebKey
  ): Promise<number> {
    const targets = Array.from(this.peers.values()).filter(
      (s) => s.roomSignalCode === roomSignalCode && s.fileChannel?.readyState === 'open'
    );
    if (targets.length === 0) return 0;

    const totalChunks = Math.max(1, Math.ceil(blob.size / FILE_CHUNK_SIZE));
    const startPacket: WireFileStart = {
      kind: 'file-start',
      fileId: fileMeta.fileId,
      roomSignalCode,
      roomId,
      name: fileMeta.name,
      mimeType: fileMeta.mimeType,
      size: fileMeta.size,
      cid: fileMeta.cid,
      totalChunks,
      encrypted: true,
    };
    const startRaw = JSON.stringify(startPacket);
    for (const t of targets) {
      t.fileChannel?.send(startRaw);
    }

    for (let i = 0; i < totalChunks; i++) {
      const slice = blob.slice(i * FILE_CHUNK_SIZE, (i + 1) * FILE_CHUNK_SIZE);
      const buf = await slice.arrayBuffer();
      const { iv, ciphertext } = await encryptBytes(buf, roomKeyJwk);
      const chunkPacket: WireFileChunk = {
        kind: 'file-chunk',
        fileId: fileMeta.fileId,
        index: i,
        iv: bytesToBase64(iv),
        data: bytesToBase64(new Uint8Array(ciphertext)),
      };
      const raw = JSON.stringify(chunkPacket);

      for (const t of targets) {
        const ch = t.fileChannel;
        if (!ch || ch.readyState !== 'open') continue;
        // Backpressure control keeps memory flat on large transfers
        if (ch.bufferedAmount > 256 * 1024) {
          await new Promise<void>((resolve) => {
            const onLow = () => {
              ch.removeEventListener('bufferedamountlow', onLow);
              resolve();
            };
            ch.addEventListener('bufferedamountlow', onLow);
            setTimeout(() => {
              ch.removeEventListener('bufferedamountlow', onLow);
              resolve();
            }, 300);
          });
        }
        ch.send(raw);
      }

      const pct = Math.round(((i + 1) / totalChunks) * 100);
      this.callbacks.onFileProgress(fileMeta.fileId, pct);
    }

    const endRaw = JSON.stringify({ kind: 'file-end', fileId: fileMeta.fileId } satisfies WireFileEnd);
    for (const t of targets) {
      t.fileChannel?.send(endRaw);
    }
    return targets.length;
  }

  // --- Voice Call Management ---
  async joinVoice(roomSignalCode: string, stream: MediaStream): Promise<void> {
    this.localStream = stream;
    this.activeVoiceRoomCode = roomSignalCode;

    if (this.isHostOf(roomSignalCode) && this.hostMixer) {
      // Host mic goes into every guest mix, not as a separate track
      this.hostMixer.setMic(stream);
      this.hostMixer.resume();
      this.broadcastLocalPresence();
      return;
    }

    for (const slot of this.peers.values()) {
      if (slot.roomSignalCode !== roomSignalCode) continue;
      const senders = slot.pc.getSenders();
      let replaced = false;
      for (const track of stream.getAudioTracks()) {
        const existingAudio = senders.find((s) => s.track?.kind === 'audio');
        if (existingAudio) {
          await existingAudio.replaceTrack(track);
          replaced = true;
        } else {
          slot.pc.addTrack(track, stream);
        }
      }
      // Renegotiate if a brand-new audio track was added to an existing connection
      if (!replaced && slot.pc.signalingState === 'stable' && !slot.isManual) {
        const offer = await slot.pc.createOffer({ offerToReceiveAudio: true });
        const tunedSdp = offer.sdp ? tuneOpusSdp(offer.sdp, this.settings.audio) : undefined;
        await slot.pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });
        this.sendSignal(roomSignalCode, slot.peerId, {
          sdp: slot.pc.localDescription,
          name: this.profile.name,
          avatarColor: this.profile.avatarColor,
          fingerprint: this.profile.fingerprint,
          publicKeyJwk: this.profile.publicKeyJwk,
        });
      }
    }
    this.broadcastLocalPresence();
  }

  leaveVoice(): void {
    const prevCode = this.activeVoiceRoomCode;
    this.activeVoiceRoomCode = null;
    if (prevCode && this.isHostOf(prevCode) && this.hostMixer) {
      this.hostMixer.setMic(null);
    }
    if (this.localStream) {
      for (const slot of this.peers.values()) {
        if (prevCode && slot.roomSignalCode === prevCode) {
          for (const sender of slot.pc.getSenders()) {
            if (sender.track && this.localStream.getTracks().includes(sender.track)) {
              void sender.replaceTrack(null);
            }
          }
        }
      }
      this.localStream = null;
    }
    this.callbacks.onAudioStats(null);
    this.broadcastLocalPresence();
  }

  setLocalVoiceFlags(flags: { muted?: boolean; deafened?: boolean; speaking?: boolean }): void {
    let changed = false;
    if (typeof flags.muted === 'boolean' && flags.muted !== this.localMuted) {
      this.localMuted = flags.muted;
      changed = true;
    }
    if (typeof flags.deafened === 'boolean' && flags.deafened !== this.localDeafened) {
      this.localDeafened = flags.deafened;
      for (const slot of this.peers.values()) {
        slot.audioPlayer?.setDeafened(this.localDeafened);
      }
      changed = true;
    }
    if (typeof flags.speaking === 'boolean' && flags.speaking !== this.localSpeaking) {
      this.localSpeaking = flags.speaking;
      changed = true;
    }
    if (changed) {
      this.broadcastLocalPresence();
    }
  }

  setPeerVolume(peerId: string, volume: number): void {
    const slot = this.peers.get(peerId);
    if (!slot) return;
    slot.presence.volume = volume;
    slot.audioPlayer?.setVolume(volume);
    this.emitPeersForRoom(slot.roomSignalCode);
  }

  // --- Serverless Manual WebRTC Offer / Answer Signaling ---
  private async waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 4500): Promise<void> {
    if (pc.iceGatheringState === 'complete') return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        pc.removeEventListener('icegatheringstatechange', onState);
        resolve();
      }, timeoutMs);
      const onState = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', onState);
          resolve();
        }
      };
      pc.addEventListener('icegatheringstatechange', onState);
    });
  }

  async createManualOffer(room: Room): Promise<{ inviteCode: string; tempPeerId: string }> {
    const tempPeerId = `manual-${room.id}`;
    const slot = this.createPeerSlot(
      room.signalCode,
      {
        peerId: tempPeerId,
        name: 'Ожидание ответа…',
        avatarColor: '#3B82F6',
      },
      true
    );

    const msgCh = slot.pc.createDataChannel('volna-msg', { ordered: true });
    const fileCh = slot.pc.createDataChannel('volna-file', { ordered: true });
    this.bindDataChannel(slot, msgCh);
    this.bindDataChannel(slot, fileCh);

    const offer = await slot.pc.createOffer({ offerToReceiveAudio: true });
    const tunedSdp = offer.sdp ? tuneOpusSdp(offer.sdp, this.settings.audio) : undefined;
    await slot.pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });
    await this.waitForIceGathering(slot.pc);

    const payload: ManualOfferPayload = {
      v: 1,
      type: 'offer',
      sdp: slot.pc.localDescription?.sdp || '',
      peerId: this.profile.peerId,
      name: this.profile.name,
      avatarColor: this.profile.avatarColor,
      publicKeyJwk: this.profile.publicKeyJwk,
      fingerprint: this.profile.fingerprint,
      roomName: room.name,
      signalCode: room.signalCode,
      roomKeyJwk: room.kind === 'dm' ? undefined : room.aesKeyJwk,
      hostMode: this.isHostOf(room.signalCode) || undefined,
    };

    return { inviteCode: encodeInviteCode(payload), tempPeerId };
  }

  async acceptManualOffer(
    inviteCode: string,
    targetSignalCode: string
  ): Promise<{ answerCode: string; remote: ManualOfferPayload }> {
    const remote = decodeInviteCode<ManualOfferPayload>(inviteCode);
    if (remote.type !== 'offer' || !remote.sdp) {
      throw new Error('Вставлен неверный код приглашения (ожидался Offer).');
    }

    if (remote.hostMode) {
      this.setRoomHostMode(targetSignalCode, false, remote.peerId);
    }

    const slot = this.createPeerSlot(
      targetSignalCode,
      {
        peerId: remote.peerId,
        name: remote.name,
        avatarColor: remote.avatarColor || '#10B981',
        fingerprint: remote.fingerprint,
        publicKeyJwk: remote.publicKeyJwk,
      },
      true
    );

    const tunedOfferSdp = tuneOpusSdp(remote.sdp, this.settings.audio);
    await slot.pc.setRemoteDescription({ type: 'offer', sdp: tunedOfferSdp });
    const answer = await slot.pc.createAnswer();
    const tunedAnswerSdp = answer.sdp ? tuneOpusSdp(answer.sdp, this.settings.audio) : undefined;
    await slot.pc.setLocalDescription({ type: answer.type, sdp: tunedAnswerSdp });
    await this.waitForIceGathering(slot.pc);

    const answerPayload: ManualOfferPayload = {
      v: 1,
      type: 'answer',
      sdp: slot.pc.localDescription?.sdp || '',
      peerId: this.profile.peerId,
      name: this.profile.name,
      avatarColor: this.profile.avatarColor,
      publicKeyJwk: this.profile.publicKeyJwk,
      fingerprint: this.profile.fingerprint,
      signalCode: targetSignalCode,
    };

    return { answerCode: encodeInviteCode(answerPayload), remote };
  }

  async applyManualAnswer(
    tempPeerId: string,
    answerCode: string
  ): Promise<ManualOfferPayload> {
    const remote = decodeInviteCode<ManualOfferPayload>(answerCode);
    if (remote.type !== 'answer' || !remote.sdp) {
      throw new Error('Вставлен неверный код ответа (ожидался Answer).');
    }
    const slot = this.peers.get(tempPeerId);
    if (!slot) {
      throw new Error('Сначала сгенерируйте код приглашения (Offer) в этой комнате.');
    }

    const tunedAnswerSdp = tuneOpusSdp(remote.sdp, this.settings.audio);
    await slot.pc.setRemoteDescription({ type: 'answer', sdp: tunedAnswerSdp });

    // Re-key peer slot from tempPeerId to real remote peerId
    this.peers.delete(tempPeerId);
    slot.peerId = remote.peerId;
    slot.presence.peerId = remote.peerId;
    slot.presence.name = remote.name;
    slot.presence.avatarColor = remote.avatarColor || '#10B981';
    slot.presence.fingerprint = remote.fingerprint;
    slot.presence.publicKeyJwk = remote.publicKeyJwk;
    this.peers.set(remote.peerId, slot);
    this.emitPeersForRoom(slot.roomSignalCode);
    return remote;
  }

  getPeersForRoom(roomSignalCode: string): PeerPresence[] {
    return Array.from(this.peers.values())
      .filter((s) => s.roomSignalCode === roomSignalCode)
      .map((s) => ({ ...s.presence }));
  }

  private emitPeersForRoom(roomSignalCode: string): void {
    const peers = this.getPeersForRoom(roomSignalCode);
    const roomRoster = this.roster.get(roomSignalCode);
    if (roomRoster) {
      const known = new Set(peers.map((p) => p.peerId));
      known.add(this.profile.peerId);
      for (const p of roomRoster.values()) {
        if (!known.has(p.peerId)) peers.push({ ...p });
      }
    }
    this.callbacks.onPeersChanged(roomSignalCode, peers);
  }

  private removePeer(peerId: string): void {
    const slot = this.peers.get(peerId);
    if (!slot) return;
    if (this.hostMixer) {
      this.hostMixer.removeSource(peerId);
      this.hostMixer.removeOutput(peerId);
    }
    slot.audioPlayer?.dispose();
    slot.dataChannel?.close();
    slot.fileChannel?.close();
    slot.pc.close();
    this.peers.delete(peerId);
    this.emitPeersForRoom(slot.roomSignalCode);
  }

  private startStatsLoop(): void {
    this.statsTimer = window.setInterval(() => {
      if (this.disposed) return;

      // Update live remote speaking indicators from actual audio AnalyserNode
      for (const slot of this.peers.values()) {
        if (slot.audioPlayer && !this.isGuestOf(slot.roomSignalCode)) {
          const { db } = slot.audioPlayer.getSpeakingLevel();
          const isSpeaking = db > -46;
          if (slot.presence.speaking !== isSpeaking) {
            slot.presence.speaking = isSpeaking;
            this.emitPeersForRoom(slot.roomSignalCode);
          }
        }
      }

      if (!this.activeVoiceRoomCode) return;
      const activePeer = Array.from(this.peers.values()).find(
        (s) => s.roomSignalCode === this.activeVoiceRoomCode && s.pc.connectionState === 'connected'
      );
      if (!activePeer) {
        this.callbacks.onAudioStats(null);
        return;
      }

      void readPeerAudioStats(activePeer.pc, activePeer.prevAudioSample)
        .then(({ stats, sample }) => {
          activePeer.prevAudioSample = sample;
          this.callbacks.onAudioStats(stats);
        })
        .catch(() => {});
    }, 1000);
  }

  dispose(): void {
    this.disposed = true;
    if (this.statsTimer !== null) clearInterval(this.statsTimer);
    this.leaveVoice();
    this.disconnectWebSocket();
    this.bc?.close();
    for (const id of Array.from(this.peers.keys())) {
      this.removePeer(id);
    }
    this.incomingFiles.clear();
    this.hostMixer?.dispose();
    this.hostMixer = null;
  }
}
