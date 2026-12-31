import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { WebSocketServer } from 'ws';
import * as mediasoup from 'mediasoup';

const PORT = Number(process.env.SFU_PORT || process.env.PORT || 4443);
const TOKEN = (process.env.SFU_TOKEN || '').trim();
const MAX_PEERS = Number(process.env.SFU_MAX_PEERS || 64);
const ANNOUNCED_IP = (process.env.SFU_ANNOUNCED_IP || '').trim();
const RTC_MIN_PORT = Number(process.env.SFU_RTC_MIN_PORT || 40000);
const RTC_MAX_PORT = Number(process.env.SFU_RTC_MAX_PORT || 40100);
const LISTEN_IP = process.env.SFU_LISTEN_IP || '0.0.0.0';

const MEDIA_CODECS = [
  {
    kind: 'audio',
    mimeType: 'audio/opus',
    clockRate: 48000,
    channels: 2,
    parameters: { minptime: 10, useinbandfec: 1, usedtx: 1 },
  },
];

const log = (...args) => console.log(new Date().toISOString(), ...args);

// Room-scoped ticket: the host mints one with the master token and puts it in the
// invite link, so guests join without ever seeing SFU_TOKEN.
function roomToken(roomId) {
  if (!TOKEN) return '';
  const digest = crypto.createHmac('sha256', TOKEN).update(roomId).digest('hex');
  return `rt_${digest.slice(0, 32)}`;
}

function tokenAllowed(token, roomId) {
  if (!TOKEN) return true;
  if (token === TOKEN) return true;
  return Boolean(roomId) && token === roomToken(roomId);
}

let worker;

async function getWorker() {
  if (worker && !worker.closed) return worker;
  worker = await mediasoup.createWorker({
    logLevel: process.env.SFU_LOG_LEVEL || 'warn',
    rtcMinPort: RTC_MIN_PORT,
    rtcMaxPort: RTC_MAX_PORT,
  });
  worker.on('died', () => {
    log('mediasoup worker died, exiting');
    setTimeout(() => process.exit(1), 500);
  });
  return worker;
}

const rooms = new Map();

async function getRoom(roomId) {
  let room = rooms.get(roomId);
  if (room) return room;
  const w = await getWorker();
  const router = await w.createRouter({ mediaCodecs: MEDIA_CODECS });
  room = { id: roomId, router, peers: new Map(), createdAt: Date.now() };
  rooms.set(roomId, room);
  log('room created', roomId);
  return room;
}

function closeRoomIfEmpty(room) {
  if (room.peers.size > 0) return;
  if (rooms.get(room.id) !== room) return;
  rooms.delete(room.id);
  room.router.close();
  log('room closed', room.id);
}

function send(ws, payload) {
  if (ws.readyState === 1) ws.send(JSON.stringify(payload));
}

function broadcast(room, payload, exceptPeerId) {
  const raw = JSON.stringify(payload);
  for (const peer of room.peers.values()) {
    if (peer.id === exceptPeerId) continue;
    if (peer.ws.readyState === 1) peer.ws.send(raw);
  }
}

function peerSummary(peer) {
  return { id: peer.id, name: peer.name, color: peer.color };
}

async function createWebRtcTransport(peer, direction) {
  const transport = await peer.room.router.createWebRtcTransport({
    listenInfos: [
      { protocol: 'udp', ip: LISTEN_IP, announcedAddress: ANNOUNCED_IP || undefined },
      { protocol: 'tcp', ip: LISTEN_IP, announcedAddress: ANNOUNCED_IP || undefined },
    ],
    enableUdp: true,
    enableTcp: true,
    preferUdp: true,
    initialAvailableOutgoingBitrate: 512000,
  });
  transport.appData.direction = direction;
  transport.on('dtlsstatechange', (state) => {
    if (state === 'closed') transport.close();
  });
  peer.transports.set(transport.id, transport);
  return transport;
}

function closePeer(peer) {
  const { room } = peer;
  for (const producer of peer.producers.values()) {
    producer.close();
  }
  peer.producers.clear();
  for (const consumer of peer.consumers.values()) {
    consumer.close();
  }
  peer.consumers.clear();
  for (const transport of peer.transports.values()) {
    transport.close();
  }
  peer.transports.clear();
  room.peers.delete(peer.id);
  broadcast(room, { t: 'peer-left', id: peer.id });
  log('peer left', room.id, peer.id, 'peers:', room.peers.size);
  closeRoomIfEmpty(room);
}

async function handleMessage(peer, msg) {
  const { room } = peer;

  switch (msg.t) {
    case 'ping':
      send(peer.ws, { t: 'pong', ts: Date.now() });
      return;

    case 'create-transport': {
      const transport = await createWebRtcTransport(peer, msg.direction === 'recv' ? 'recv' : 'send');
      if (msg.direction === 'recv') peer.recvTransport = transport;
      else peer.sendTransport = transport;
      send(peer.ws, {
        t: 'transport-created',
        direction: msg.direction,
        id: transport.id,
        iceParameters: transport.iceParameters,
        iceCandidates: transport.iceCandidates,
        dtlsParameters: transport.dtlsParameters,
      });
      return;
    }

    case 'connect-transport': {
      const transport = peer.transports.get(msg.transportId);
      if (!transport) throw new Error('transport not found');
      await transport.connect({ dtlsParameters: msg.dtlsParameters });
      send(peer.ws, { t: 'transport-connected', transportId: transport.id });
      return;
    }

    case 'produce': {
      const transport = peer.transports.get(msg.transportId);
      if (!transport) throw new Error('transport not found');
      const producer = await transport.produce({
        kind: msg.kind || 'audio',
        rtpParameters: msg.rtpParameters,
        appData: { peerId: peer.id, source: msg.source || 'mic' },
      });
      peer.producers.set(producer.id, producer);
      producer.on('transportclose', () => peer.producers.delete(producer.id));
      send(peer.ws, { t: 'produced', id: producer.id });
      broadcast(room, { t: 'new-producer', producerId: producer.id, peerId: peer.id, source: producer.appData.source }, peer.id);
      log('produce', room.id, peer.id, producer.id);
      return;
    }

    case 'close-producer': {
      const producer = peer.producers.get(msg.producerId);
      if (producer) {
        producer.close();
        peer.producers.delete(producer.id);
        broadcast(room, { t: 'producer-closed', producerId: producer.id, peerId: peer.id }, peer.id);
      }
      return;
    }

    case 'consume': {
      if (!peer.recvTransport) throw new Error('recv transport not created');
      if (!room.router.canConsume({ producerId: msg.producerId, rtpCapabilities: msg.rtpCapabilities })) {
        throw new Error('cannot consume this producer');
      }
      const consumer = await peer.recvTransport.consume({
        producerId: msg.producerId,
        rtpCapabilities: msg.rtpCapabilities,
        paused: true,
      });
      peer.consumers.set(consumer.id, consumer);
      consumer.on('transportclose', () => peer.consumers.delete(consumer.id));
      consumer.on('producerclose', () => {
        peer.consumers.delete(consumer.id);
        send(peer.ws, { t: 'consumer-closed', id: consumer.id });
      });
      send(peer.ws, {
        t: 'consumed',
        id: consumer.id,
        producerId: msg.producerId,
        kind: consumer.kind,
        rtpParameters: consumer.rtpParameters,
        peerId: room.peers.size ? peerOfProducer(room, msg.producerId) : null,
      });
      return;
    }

    case 'resume-consumer': {
      const consumer = peer.consumers.get(msg.consumerId);
      if (consumer) await consumer.resume();
      send(peer.ws, { t: 'resumed', consumerId: msg.consumerId });
      return;
    }

    // Chat and file metadata are end-to-end encrypted, the SFU only forwards them.
    case 'broadcast': {
      broadcast(room, { t: 'broadcast', from: peer.id, payload: msg.payload }, peer.id);
      return;
    }

    case 'leave':
      closePeer(peer);
      return;

    default:
      throw new Error(`unknown message ${msg.t}`);
  }
}

function peerOfProducer(room, producerId) {
  for (const p of room.peers.values()) {
    if (p.producers.has(producerId)) return p.id;
  }
  return null;
}

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'x-sfu-token, content-type',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-max-age': '600',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  if (url.pathname === '/room-token') {
    const room = String(url.searchParams.get('room') || '').slice(0, 64);
    const provided = String(req.headers['x-sfu-token'] || url.searchParams.get('token') || '');
    const allowed = !TOKEN || provided === TOKEN;
    res.writeHead(allowed ? 200 : 403, {
      ...CORS_HEADERS,
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
    res.end(
      JSON.stringify(
        allowed && /^[a-zA-Z0-9_-]{3,64}$/.test(room)
          ? { ok: true, room, roomToken: roomToken(room) }
          : { ok: false, error: allowed ? 'bad-room' : 'bad-token' }
      )
    );
    return;
  }

  if (url.pathname === '/health') {
    const peers = [...rooms.values()].reduce((sum, r) => sum + r.peers.size, 0);
    res.writeHead(200, {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'gamers-speak-sfu',
        version: 1,
        rooms: rooms.size,
        peers,
        maxPeersPerRoom: MAX_PEERS,
        authRequired: Boolean(TOKEN),
        roomTickets: Boolean(TOKEN),
        announcedIp: ANNOUNCED_IP || null,
        load1: Number(os.loadavg()[0].toFixed(2)),
        uptimeSec: Math.round(process.uptime()),
      })
    );
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('gamers-speak-sfu: use /health or the websocket endpoint');
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 512 * 1024, perMessageDeflate: false });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const token = url.searchParams.get('token') || '';
  if (TOKEN && token !== TOKEN && !token.startsWith('rt_')) {
    send(ws, {
      t: 'error',
      code: 'bad-token',
      message: 'Неверный токен SFU-сервера. Впишите его в Настройки → «Свой SFU».',
    });
    ws.close(4401, 'unauthorized');
    return;
  }

  let peer = null;
  let alive = true;
  ws.on('pong', () => {
    alive = true;
  });

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    try {
      if (!peer) {
        if (msg.t !== 'join') {
          send(ws, { t: 'error', message: 'Сначала отправьте join' });
          return;
        }
        const roomId = String(msg.room || '').slice(0, 64);
        const id = String(msg.peerId || '').slice(0, 64);
        if (!/^[a-zA-Z0-9_-]{3,64}$/.test(roomId) || !id) {
          send(ws, { t: 'error', message: 'Некорректный код комнаты или идентификатор' });
          return;
        }
        if (!tokenAllowed(token, roomId)) {
          send(ws, {
            t: 'error',
            code: 'bad-token',
            message: 'Ссылка-приглашение устарела или токен сервера неверен. Попросите новую ссылку.',
          });
          ws.close(4401, 'unauthorized');
          return;
        }
        const room = await getRoom(roomId);
        if (room.peers.size >= MAX_PEERS) {
          send(ws, { t: 'error', code: 'room-full', message: `Сервер держит до ${MAX_PEERS} участников` });
          ws.close(4409, 'room-full');
          return;
        }
        peer = {
          id,
          name: String(msg.name || 'Участник').slice(0, 48),
          color: String(msg.color || '#3B82F6').slice(0, 16),
          ws,
          room,
          transports: new Map(),
          producers: new Map(),
          consumers: new Map(),
          sendTransport: null,
          recvTransport: null,
        };
        room.peers.set(id, peer);
        log('peer joined', roomId, id, 'peers:', room.peers.size);
        send(ws, {
          t: 'joined',
          self: peerSummary(peer),
          routerRtpCapabilities: room.router.rtpCapabilities,
          peers: [...room.peers.values()].filter((p) => p.id !== id).map(peerSummary),
          producers: [...room.peers.values()].flatMap((p) =>
            [...p.producers.keys()].map((pid) => ({ producerId: pid, peerId: p.id }))
          ),
          maxPeers: MAX_PEERS,
        });
        broadcast(room, { t: 'peer-joined', peer: peerSummary(peer) }, id);
        return;
      }
      await handleMessage(peer, msg);
    } catch (err) {
      send(ws, { t: 'error', message: err?.message || 'Ошибка SFU' });
    }
  });

  const heartbeat = setInterval(() => {
    if (!alive) {
      ws.terminate();
      return;
    }
    alive = false;
    try {
      ws.ping();
    } catch {
      /* socket already gone */
    }
  }, 30000);

  ws.on('close', () => {
    clearInterval(heartbeat);
    if (peer) {
      closePeer(peer);
      peer = null;
    }
  });

  ws.on('error', () => {
    clearInterval(heartbeat);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  log(`gamers-speak-sfu on :${PORT} (rtc ${RTC_MIN_PORT}-${RTC_MAX_PORT}, max ${MAX_PEERS} peers/room)`);
  if (!TOKEN) log('WARNING: SFU_TOKEN is empty — anyone who knows the address can use this server');
  if (!ANNOUNCED_IP) log('WARNING: SFU_ANNOUNCED_IP is empty — set it to the public IP of this VPS');
});
