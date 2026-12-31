import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'http';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

// Stateless ephemeral WebRTC signaling rooms.
// ZERO messages, ZERO files, and ZERO chat history are ever stored on the server.
interface SignalClient {
  ws: WebSocket;
  peerId: string;
  name: string;
  publicKey?: string;
  fingerprint?: string;
  roomCode: string;
  avatarColor?: string;
  hostMode?: boolean;
}

interface SignalPayload {
  type: 'join' | 'leave' | 'signal' | 'ping';
  roomCode?: string;
  peerId?: string;
  to?: string;
  name?: string;
  publicKey?: string;
  fingerprint?: string;
  avatarColor?: string;
  hostMode?: boolean;
  data?: unknown;
}

const rooms = new Map<string, Map<string, SignalClient>>();

function safeSend(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function removeClientFromRoom(client: SignalClient): void {
  const room = rooms.get(client.roomCode);
  if (!room) return;
  room.delete(client.peerId);
  for (const member of room.values()) {
    safeSend(member.ws, {
      type: 'peer-left',
      roomCode: client.roomCode,
      peerId: client.peerId,
    });
  }
  if (room.size === 0) {
    rooms.delete(client.roomCode);
  }
}

function isValidRoomCode(code: unknown): code is string {
  return typeof code === 'string' && code.length >= 3 && code.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(code);
}

function sanitizeText(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.slice(0, maxLen).trim();
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, mode: 'stateless-signal-relay' });
  });

  // Legacy pretty links (/j/<code>) become hash routes so the relative asset
  // paths of the built frontend keep resolving.
  app.get(/^\/(j|v)\/([^/]+)\/?$/, (req, res) => {
    res.redirect(302, `/#/${req.params[0]}/${req.params[1]}`);
  });

  const server = http.createServer(app);

  // Ephemeral signaling WebSocket on /ws/signal
  const wss = new WebSocketServer({ server, path: '/ws/signal', maxPayload: 128 * 1024 });

  wss.on('connection', (ws: WebSocket, _req: IncomingMessage) => {
    const joinedRooms = new Map<string, SignalClient>();

    ws.on('message', (raw) => {
      let msg: SignalPayload;
      try {
        msg = JSON.parse(raw.toString()) as SignalPayload;
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        safeSend(ws, { type: 'pong', ts: Date.now() });
        return;
      }

      if (msg.type === 'join') {
        if (!isValidRoomCode(msg.roomCode) || typeof msg.peerId !== 'string' || !msg.peerId) {
          return;
        }
        const roomCode = msg.roomCode;
        const peerId = sanitizeText(msg.peerId, 64);
        const name = sanitizeText(msg.name, 48) || 'Участник';
        const publicKey = typeof msg.publicKey === 'string' ? msg.publicKey.slice(0, 1024) : undefined;
        const fingerprint = typeof msg.fingerprint === 'string' ? msg.fingerprint.slice(0, 64) : undefined;
        const avatarColor = typeof msg.avatarColor === 'string' ? msg.avatarColor.slice(0, 16) : undefined;
        // The host is the room's server; announcing it in the roster lets guests
        // pick the star topology before any WebRTC handshake happens.
        const hostMode = msg.hostMode === true;

        let room = rooms.get(roomCode);
        if (!room) {
          room = new Map();
          rooms.set(roomCode, room);
        }

        // Send existing peers to the newcomer
        const peers = Array.from(room.values())
          .filter((p) => p.peerId !== peerId)
          .map((p) => ({
            peerId: p.peerId,
            name: p.name,
            publicKey: p.publicKey,
            fingerprint: p.fingerprint,
            avatarColor: p.avatarColor,
            hostMode: p.hostMode === true,
          }));

        const client: SignalClient = {
          ws,
          peerId,
          name,
          publicKey,
          fingerprint,
          roomCode,
          avatarColor,
          hostMode,
        };
        room.set(peerId, client);
        joinedRooms.set(roomCode, client);

        safeSend(ws, {
          type: 'peers',
          roomCode,
          peers,
        });

        // Notify existing peers
        for (const member of room.values()) {
          if (member.peerId !== peerId) {
            safeSend(member.ws, {
              type: 'peer-joined',
              roomCode,
              peer: {
                peerId,
                name,
                publicKey,
                fingerprint,
                avatarColor,
                hostMode,
              },
            });
          }
        }
        return;
      }

      if (msg.type === 'leave') {
        if (!isValidRoomCode(msg.roomCode)) return;
        const existing = joinedRooms.get(msg.roomCode);
        if (existing) {
          removeClientFromRoom(existing);
          joinedRooms.delete(msg.roomCode);
        }
        return;
      }

      if (msg.type === 'signal') {
        if (!isValidRoomCode(msg.roomCode) || typeof msg.to !== 'string' || typeof msg.peerId !== 'string') {
          return;
        }
        const room = rooms.get(msg.roomCode);
        if (!room) return;
        const target = room.get(msg.to);
        if (!target) return;

        safeSend(target.ws, {
          type: 'signal',
          roomCode: msg.roomCode,
          from: msg.peerId,
          data: msg.data,
        });
      }
    });

    ws.on('close', () => {
      for (const client of joinedRooms.values()) {
        removeClientFromRoom(client);
      }
      joinedRooms.clear();
    });

    ws.on('error', () => {
      for (const client of joinedRooms.values()) {
        removeClientFromRoom(client);
      }
      joinedRooms.clear();
    });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Volna server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
