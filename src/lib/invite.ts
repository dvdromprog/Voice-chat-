import type { RoomKind } from '../types/volna';

export interface InviteTarget {
  code: string;
  kind: RoomKind;
  // Present when the room lives on an SFU server: guests must reach the same host.
  sfuUrl?: string;
  sfuToken?: string;
  roomName?: string;
}

export interface InviteContext {
  signalServerUrl: string;
  sfuUrl?: string;
  sfuToken?: string;
  roomName?: string;
}

function readSfuUrl(params: URLSearchParams): string | undefined {
  const raw = params.get('sfu');
  if (!raw) return undefined;
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    if (!/^https?:$/.test(url.protocol)) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

// Build a short shareable invite link. When a signaling server is configured we
// point at its web origin (server.ts serves the web client there); otherwise we
// fall back to the current origin (web build opened in a browser).
export function buildInviteLink(signalCode: string, kind: RoomKind, ctx: InviteContext): string {
  let base = window.location.origin;
  const configured = ctx.signalServerUrl.trim();
  if (configured) {
    try {
      const u = new URL(configured);
      const proto = u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:' : 'http:';
      base = proto + '//' + u.host;
    } catch {
      // keep window.location.origin
    }
  }
  const sfuPart = ctx.sfuUrl ? '&sfu=' + encodeURIComponent(ctx.sfuUrl) : '';
  const tokenPart = ctx.sfuToken ? '&t=' + encodeURIComponent(ctx.sfuToken) : '';
  const namePart = ctx.roomName ? '&name=' + encodeURIComponent(ctx.roomName) : '';
  return (
    base + '/#join=' + encodeURIComponent(signalCode) + '&kind=' + kind + sfuPart + tokenPart + namePart
  );
}

export function parseInviteHash(): InviteTarget | null {
  const hash = window.location.hash.replace(/^#/, '');
  if (!hash.startsWith('join=')) return null;
  const params = new URLSearchParams(hash);
  const code = params.get('join');
  if (!code) return null;
  const kindRaw = params.get('kind');
  const kind: RoomKind = kindRaw === 'text' || kindRaw === 'dm' ? kindRaw : 'voice';
  return {
    code,
    kind,
    sfuUrl: readSfuUrl(params),
    sfuToken: params.get('t')?.slice(0, 80) || undefined,
    roomName: params.get('name')?.slice(0, 60) || undefined,
  };
}

// Accepts anything a user may paste: a full invite link, a link without the
// scheme, or the bare room code with stray spaces (e.g. "volna ab12cd gen").
export function parseJoinInput(raw: string): InviteTarget | null {
  const input = raw.trim();
  if (!input) return null;

  const hashIndex = input.indexOf('join=');
  if (hashIndex >= 0) {
    const params = new URLSearchParams(input.slice(hashIndex).replace(/^[#?]/, ''));
    const code = params.get('join')?.trim();
    if (!code) return null;
    const kindRaw = params.get('kind');
    const kind: RoomKind = kindRaw === 'text' || kindRaw === 'dm' ? kindRaw : 'voice';
    return {
      code,
      kind,
      sfuUrl: readSfuUrl(params),
      sfuToken: params.get('t')?.slice(0, 80) || undefined,
      roomName: params.get('name')?.slice(0, 60) || undefined,
    };
  }

  const code = input.replace(/\s+/g, '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,}$/.test(code)) return null;
  return { code, kind: 'voice' };
}

export function isWebOrigin(): boolean {
  return typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol);
}

// Link is only meaningful when the app runs on the web or a signaling server is
// configured; the packaged desktop/Android build has no shareable origin.
export function buildInviteLinkOrEmpty(
  signalCode: string,
  kind: RoomKind,
  ctx: InviteContext
): string {
  if (!ctx.signalServerUrl.trim() && !isWebOrigin()) return '';
  return buildInviteLink(signalCode, kind, ctx);
}

export function buildShareText(
  roomName: string,
  signalCode: string,
  kind: RoomKind,
  ctx: InviteContext
): string {
  const link = buildInviteLinkOrEmpty(signalCode, kind, { ...ctx, roomName: roomName || ctx.roomName });
  return link
    ? `Присоединяйся в Gamers Speak — «${roomName}»: ${link}`
    : `Присоединяйся в Gamers Speak — «${roomName}». Код комнаты: ${signalCode}`;
}

export function clearInviteHash(): void {
  try {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  } catch {
    window.location.hash = '';
  }
}
