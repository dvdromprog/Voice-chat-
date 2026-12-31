import { Device } from 'mediasoup-client';
import type { Consumer, Producer, Transport } from 'mediasoup-client/types';
import type { AudioStats, PeerPresence } from '../types/volna';
import { PeerAudioPlayer, readPeerAudioStats } from './audio';
import type { PrevAudioByteSample } from './audio';

export interface SfuHealth {
  ok: boolean;
  rooms: number;
  peers: number;
  maxPeersPerRoom: number;
  authRequired: boolean;
}

export interface SfuPeerInfo {
  id: string;
  name: string;
  color: string;
}

export interface SfuConnectOptions {
  url: string;
  token: string; // Master token from settings
  roomToken?: string; // Room ticket from an invite link, valid for one room only
  roomId: string;
  peerId: string;
  name: string;
  color: string;
  outputDeviceId?: string;
  iceServers?: RTCIceServer[];
}

export interface SfuCallbacks {
  onPeers: (peers: PeerPresence[]) => void;
  onMessage: (fromPeerId: string, payload: unknown) => void;
  onAudioStats: (stats: AudioStats | null) => void;
  onState: (state: 'connecting' | 'connected' | 'closed' | 'error', detail?: string) => void;
}

type ServerMessage = Record<string, unknown> & { t: string };

interface Waiter {
  type: string;
  resolve: (msg: ServerMessage) => void;
  reject: (err: Error) => void;
  timer: number;
}

const REQUEST_TIMEOUT_MS = 12000;

export function normalizeSfuUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    if (!/^https?:$/.test(url.protocol)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export async function probeSfuServer(rawUrl: string, timeoutMs = 6000): Promise<SfuHealth> {
  const base = normalizeSfuUrl(rawUrl);
  if (!base) throw new Error('Некорректный адрес SFU-сервера');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/health`, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`Сервер ответил ${res.status}`);
    const data = (await res.json()) as Partial<SfuHealth> & { service?: string };
    if (data.service && data.service !== 'gamers-speak-sfu') {
      throw new Error('По этому адресу работает не SFU Gamers Speak');
    }
    return {
      ok: Boolean(data.ok),
      rooms: Number(data.rooms ?? 0),
      peers: Number(data.peers ?? 0),
      maxPeersPerRoom: Number(data.maxPeersPerRoom ?? 0),
      authRequired: Boolean(data.authRequired),
    };
  } finally {
    clearTimeout(timer);
  }
}

// The host mints a room ticket with its master token so guests can join from a
// link without ever holding SFU_TOKEN.
export async function fetchRoomToken(
  rawUrl: string,
  masterToken: string,
  roomId: string
): Promise<string> {
  const base = normalizeSfuUrl(rawUrl);
  if (!base) throw new Error('Некорректный адрес SFU-сервера');
  const res = await fetch(`${base}/room-token?room=${encodeURIComponent(roomId)}`, {
    headers: masterToken ? { 'x-sfu-token': masterToken } : {},
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`SFU-сервер отклонил запрос билета (${res.status})`);
  const data = (await res.json()) as { ok?: boolean; roomToken?: string };
  if (!data.ok || !data.roomToken) throw new Error('SFU-сервер не выдал билет комнаты');
  return data.roomToken;
}

export class SfuClient {
  private callbacks: SfuCallbacks;
  private options: SfuConnectOptions | null = null;
  private ws: WebSocket | null = null;
  private device: Device | null = null;
  private sendTransport: Transport | null = null;
  private recvTransport: Transport | null = null;
  private producer: Producer | null = null;
  private consumers = new Map<string, Consumer>();
  private players = new Map<string, PeerAudioPlayer>();
  private peers = new Map<string, SfuPeerInfo>();
  private waiters: Waiter[] = [];
  private statsTimer: number | null = null;
  private prevStats?: PrevAudioByteSample;
  private self: SfuPeerInfo | null = null;
  private consumeQueue: Promise<void> = Promise.resolve();
  private closed = false;
  private joining: Promise<void> | null = null;

  constructor(callbacks: SfuCallbacks) {
    this.callbacks = callbacks;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && Boolean(this.device);
  }

  get peerCount(): number {
    return this.peers.size;
  }

  async connect(options: SfuConnectOptions): Promise<void> {
    if (this.joining) return this.joining;
    this.joining = this.doConnect(options).finally(() => {
      this.joining = null;
    });
    return this.joining;
  }

  private async doConnect(options: SfuConnectOptions): Promise<void> {
    this.disconnect();
    this.closed = false;
    this.options = options;
    this.self = { id: options.peerId, name: options.name, color: options.color };
    this.callbacks.onState('connecting');

    const base = normalizeSfuUrl(options.url);
    if (!base) throw new Error('Некорректный адрес SFU-сервера');
    const wsUrl = new URL(base);
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    wsUrl.pathname = '/ws';
    const authToken = options.token || options.roomToken || '';
    if (authToken) wsUrl.searchParams.set('token', authToken);

    const ws = new WebSocket(wsUrl.toString());
    this.ws = ws;
    ws.onmessage = (ev) => this.handleServerMessage(ev.data);
    ws.onerror = () => {
      if (!this.closed) this.callbacks.onState('error', 'Не удалось связаться с SFU-сервером');
    };
    ws.onclose = () => {
      if (!this.closed) this.callbacks.onState('closed');
    };

    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('SFU-сервер не отвечает')), REQUEST_TIMEOUT_MS);
      ws.onopen = () => {
        window.clearTimeout(timer);
        resolve();
      };
    });

    const joined = await this.request(
      { t: 'join', room: options.roomId, peerId: options.peerId, name: options.name, color: options.color },
      'joined'
    );

    const routerRtpCapabilities = joined.routerRtpCapabilities as Parameters<Device['load']>[0]['routerRtpCapabilities'];
    const device = new Device();
    await device.load({ routerRtpCapabilities });
    this.device = device;

    this.readPeersFromJoined(joined);
    await this.ensureRecvTransport();
    await this.consumeExisting(joined);
    this.startStatsLoop();
    this.callbacks.onState('connected');
    this.emitPeers();
  }

  private readPeersFromJoined(joined: ServerMessage): void {
    this.peers.clear();
    // The local user is rendered from the profile, never from the room roster.
    for (const peer of (joined.peers as SfuPeerInfo[] | undefined) ?? []) {
      if (peer.id === this.options?.peerId) continue;
      this.peers.set(peer.id, { id: peer.id, name: peer.name, color: peer.color });
    }
  }

  private async consumeExisting(joined: ServerMessage): Promise<void> {
    const producers = (joined.producers as Array<{ producerId: string; peerId: string }> | undefined) ?? [];
    for (const entry of producers) {
      if (entry.peerId === this.options?.peerId) continue;
      await this.consumeProducer(entry.producerId, entry.peerId);
    }
  }

  private handleServerMessage(raw: unknown): void {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(String(raw)) as ServerMessage;
    } catch {
      return;
    }

    this.settleWaiter(msg);

    switch (msg.t) {
      case 'peer-joined': {
        const peer = msg.peer as SfuPeerInfo;
        if (peer.id === this.options?.peerId) break;
        this.peers.set(peer.id, peer);
        this.emitPeers();
        break;
      }
      case 'peer-left': {
        const id = String(msg.id);
        this.peers.delete(id);
        this.dropPlayer(id);
        this.emitPeers();
        break;
      }
      case 'new-producer': {
        const producerId = String(msg.producerId);
        const peerId = String(msg.peerId);
        if (peerId === this.options?.peerId) break;
        this.consumeQueue = this.consumeQueue.then(() => this.consumeProducer(producerId, peerId));
        break;
      }
      case 'producer-closed': {
        this.dropPlayer(String(msg.peerId));
        break;
      }
      case 'broadcast': {
        this.callbacks.onMessage(String(msg.from), msg.payload);
        break;
      }
      case 'error': {
        this.callbacks.onState('error', String(msg.message ?? 'Ошибка SFU'));
        break;
      }
      default:
        break;
    }
  }

  private settleWaiter(msg: ServerMessage): void {
    if (msg.t === 'error') {
      const waiter = this.waiters.shift();
      if (waiter) {
        window.clearTimeout(waiter.timer);
        waiter.reject(new Error(String(msg.message ?? 'Ошибка SFU')));
      }
      return;
    }
    const index = this.waiters.findIndex((w) => w.type === msg.t);
    if (index === -1) return;
    const [waiter] = this.waiters.splice(index, 1);
    window.clearTimeout(waiter.timer);
    waiter.resolve(msg);
  }

  private send(payload: Record<string, unknown>): void {
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error('Нет связи с SFU-сервером');
    this.ws.send(JSON.stringify(payload));
  }

  private request(payload: Record<string, unknown>, expect: string): Promise<ServerMessage> {
    return new Promise<ServerMessage>((resolve, reject) => {
      const waiter: Waiter = {
        type: expect,
        resolve,
        reject,
        timer: window.setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new Error(`SFU не ответил на «${expect}»`));
        }, REQUEST_TIMEOUT_MS),
      };
      this.waiters.push(waiter);
      try {
        this.send(payload);
      } catch (err) {
        window.clearTimeout(waiter.timer);
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private async ensureSendTransport(): Promise<Transport> {
    if (this.sendTransport) return this.sendTransport;
    if (!this.device) throw new Error('SFU-устройство не готово');
    const created = await this.request({ t: 'create-transport', direction: 'send' }, 'transport-created');
    const transport = this.device.createSendTransport({
      id: String(created.id),
      iceParameters: created.iceParameters as Parameters<Device['createSendTransport']>[0]['iceParameters'],
      iceCandidates: created.iceCandidates as Parameters<Device['createSendTransport']>[0]['iceCandidates'],
      dtlsParameters: created.dtlsParameters as Parameters<Device['createSendTransport']>[0]['dtlsParameters'],
      iceServers: this.options?.iceServers,
    });
    transport.on('connect', ({ dtlsParameters }, callback, errback) => {
      this.request({ t: 'connect-transport', transportId: transport.id, dtlsParameters }, 'transport-connected')
        .then(() => callback())
        .catch((err: Error) => errback(err));
    });
    transport.on('produce', ({ kind, rtpParameters }, callback, errback) => {
      this.request({ t: 'produce', transportId: transport.id, kind, rtpParameters }, 'produced')
        .then((msg) => callback({ id: String(msg.id) }))
        .catch((err: Error) => errback(err));
    });
    this.sendTransport = transport;
    return transport;
  }

  private async ensureRecvTransport(): Promise<Transport> {
    if (this.recvTransport) return this.recvTransport;
    if (!this.device) throw new Error('SFU-устройство не готово');
    const created = await this.request({ t: 'create-transport', direction: 'recv' }, 'transport-created');
    const transport = this.device.createRecvTransport({
      id: String(created.id),
      iceParameters: created.iceParameters as Parameters<Device['createRecvTransport']>[0]['iceParameters'],
      iceCandidates: created.iceCandidates as Parameters<Device['createRecvTransport']>[0]['iceCandidates'],
      dtlsParameters: created.dtlsParameters as Parameters<Device['createRecvTransport']>[0]['dtlsParameters'],
      iceServers: this.options?.iceServers,
    });
    transport.on('connect', ({ dtlsParameters }, callback, errback) => {
      this.request({ t: 'connect-transport', transportId: transport.id, dtlsParameters }, 'transport-connected')
        .then(() => callback())
        .catch((err: Error) => errback(err));
    });
    this.recvTransport = transport;
    return transport;
  }

  async publishAudio(stream: MediaStream): Promise<void> {
    const track = stream.getAudioTracks()[0];
    if (!track) return;
    const transport = await this.ensureSendTransport();
    if (this.producer) {
      await this.producer.replaceTrack({ track });
      return;
    }
    this.producer = await transport.produce({ track, stopTracks: false });
  }

  async unpublishAudio(): Promise<void> {
    if (!this.producer) return;
    this.producer.close();
    this.producer = null;
  }

  private async consumeProducer(producerId: string, peerId: string): Promise<void> {
    if (this.consumers.has(producerId) || this.closed || !this.device) return;
    try {
      const transport = await this.ensureRecvTransport();
      const msg = await this.request(
        {
          t: 'consume',
          transportId: transport.id,
          producerId,
          rtpCapabilities: this.device.rtpCapabilities,
        },
        'consumed'
      );
      const consumer = await transport.consume({
        id: String(msg.id),
        producerId,
        kind: 'audio',
        rtpParameters: msg.rtpParameters as Parameters<Transport['consume']>[0]['rtpParameters'],
      });
      this.consumers.set(producerId, consumer);
      const peer = this.peers.get(peerId);
      const stream = new MediaStream([consumer.track]);
      const player = new PeerAudioPlayer(stream, this.options?.outputDeviceId);
      this.dropPlayer(peerId);
      this.players.set(peerId, player);
      if (peer) this.applyVolume(player, peerId);
      await this.request({ t: 'resume-consumer', consumerId: consumer.id }, 'resumed');
      this.emitPeers();
    } catch (err) {
      this.callbacks.onState('error', err instanceof Error ? err.message : 'Не удалось принять звук');
    }
  }

  private volumeByPeer = new Map<string, number>();

  setPeerVolume(peerId: string, volume: number): void {
    this.volumeByPeer.set(peerId, Math.max(0, Math.min(2, volume)));
    const player = this.players.get(peerId);
    if (player) player.setVolume(volume);
  }

  private applyVolume(player: PeerAudioPlayer, peerId: string): void {
    const volume = this.volumeByPeer.get(peerId);
    if (typeof volume === 'number') player.setVolume(volume);
  }

  private dropPlayer(peerId: string): void {
    const player = this.players.get(peerId);
    if (!player) return;
    player.dispose();
    this.players.delete(peerId);
  }

  private emitPeers(): void {
    const now = Date.now();
    const list: PeerPresence[] = [...this.peers.values()]
      .filter((peer) => peer.id !== this.options?.peerId)
      .map((peer) => ({
        peerId: peer.id,
        name: peer.name,
        avatarColor: peer.color,
        connectedAt: now,
        connectionState: 'connected' as const,
        transport: 'webrtc' as const,
        inVoice: true,
        virtual: false,
      }));
    this.callbacks.onPeers(list);
  }

  sendBroadcast(payload: unknown): number {
    try {
      this.send({ t: 'broadcast', payload });
      return 1;
    } catch {
      return 0;
    }
  }

  private startStatsLoop(): void {
    if (this.statsTimer) return;
    this.statsTimer = window.setInterval(() => {
      void this.refreshStats();
    }, 2000);
  }

  private async refreshStats(): Promise<void> {
    const pc = this.recvPc();
    if (!pc) return;
    try {
      const { stats, sample } = await readPeerAudioStats(pc, this.prevStats);
      this.prevStats = sample;
      this.callbacks.onAudioStats(stats);
    } catch {
      this.callbacks.onAudioStats(null);
    }
  }

  private recvPc(): RTCPeerConnection | null {
    const handler = (this.recvTransport as unknown as { _handler?: { _pc?: RTCPeerConnection } } | null)?._handler;
    return handler?._pc ?? null;
  }

  disconnect(): void {
    this.closed = true;
    if (this.statsTimer) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    for (const waiter of this.waiters) {
      window.clearTimeout(waiter.timer);
      waiter.reject(new Error('SFU отключён'));
    }
    this.waiters = [];
    try {
      this.producer?.close();
    } catch {
      /* already closed */
    }
    this.producer = null;
    for (const consumer of this.consumers.values()) {
      try {
        consumer.close();
      } catch {
        /* already closed */
      }
    }
    this.consumers.clear();
    for (const peerId of [...this.players.keys()]) this.dropPlayer(peerId);
    this.sendTransport?.close();
    this.recvTransport?.close();
    this.sendTransport = null;
    this.recvTransport = null;
    this.device = null;
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) this.send({ t: 'leave' });
      } catch {
        /* ignore */
      }
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }
    this.peers.clear();
    this.prevStats = undefined;
    this.callbacks.onAudioStats(null);
    this.callbacks.onState('closed');
  }
}
