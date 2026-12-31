import type { RoomKind } from '../types/volna';

export interface InviteTarget {
  code: string;
  kind: RoomKind;
}

// Ambiguous characters (0/o, 1/l/i) are excluded so codes stay easy to retype.
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function makeRoomCode(length = 6): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

// Hash routes keep relative asset paths working on any host (web server, Tauri
// shell, sub-path deployment) without a server-side rewrite rule.
// `#/j/<code>` for text and dm rooms, `#/v/<code>` for voice rooms.
export function inviteRoutePath(code: string, kind: RoomKind): string {
  return (kind === 'voice' ? '/#/v/' : '/#/j/') + encodeURIComponent(code);
}

// A shared link should open the web client: prefer the signaling server (it
// serves the frontend), otherwise the current origin.
function linkBase(signalServerUrl: string): string | null {
  const configured = signalServerUrl.trim();
  if (configured) {
    try {
      const u = new URL(configured);
      const secure = u.protocol === 'wss:' || u.protocol === 'https:';
      return (secure ? 'https://' : 'http://') + u.host;
    } catch {
      // fall through
    }
  }
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    return window.location.origin;
  }
  // Native shells (tauri://, file://) cannot host a shareable link.
  return null;
}

export function buildInviteLink(
  code: string,
  kind: RoomKind,
  signalServerUrl: string
): string | null {
  const base = linkBase(signalServerUrl);
  return base ? base + inviteRoutePath(code, kind) : null;
}

function parsePathname(pathname: string): InviteTarget | null {
  const match = pathname.match(/\/(j|v)\/([^/]+)\/?$/);
  if (!match) return null;
  return {
    kind: match[1] === 'v' ? 'voice' : 'text',
    code: decodeURIComponent(match[2]),
  };
}

function parseLegacyHash(hash: string): InviteTarget | null {
  const raw = hash.replace(/^#/, '');
  if (!raw.startsWith('join=')) return null;
  const params = new URLSearchParams(raw);
  const code = params.get('join');
  if (!code) return null;
  const kindRaw = params.get('kind');
  return { code, kind: kindRaw === 'text' || kindRaw === 'dm' ? kindRaw : 'voice' };
}

function parseHashRoute(hash: string): InviteTarget | null {
  const match = hash.match(/^#\/?(j|v)\/([^/?#&]+)/);
  if (!match) return null;
  return {
    kind: match[1] === 'v' ? 'voice' : 'text',
    code: decodeURIComponent(match[2]),
  };
}

export function parseInviteLocation(): InviteTarget | null {
  return (
    parseHashRoute(window.location.hash) ||
    parsePathname(window.location.pathname) ||
    parseLegacyHash(window.location.hash)
  );
}

// Accepts a full link, an app path (/j/code) or a bare code.
export function parseInviteInput(input: string): InviteTarget | null {
  const text = input.trim();
  if (!text) return null;

  if (/^(https?:\/\/|\/)/i.test(text)) {
    try {
      const url = new URL(text, window.location.origin);
      const fromHashRoute = parseHashRoute(url.hash);
      if (fromHashRoute) return fromHashRoute;
      const fromPath = parsePathname(url.pathname);
      if (fromPath) return fromPath;
      const fromLegacy = parseLegacyHash(url.hash);
      if (fromLegacy) return fromLegacy;
    } catch {
      // fall through to the bare-code check
    }
  }

  if (/^[a-zA-Z0-9_-]{3,64}$/.test(text)) return { code: text, kind: 'text' };
  return null;
}

export async function shareInvite(
  link: string | null,
  code: string,
  roomName: string
): Promise<'shared' | 'copied' | 'failed'> {
  const nav = navigator as Navigator & { share?: (data: ShareData) => Promise<void> };
  if (nav.share) {
    try {
      await nav.share({
        title: `Gamers Speak · ${roomName}`,
        text: link ? `Присоединяйтесь к «${roomName}»` : `Код приглашения: ${code}`,
        url: link ?? undefined,
      });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'failed';
    }
  }
  try {
    await navigator.clipboard.writeText(link ?? code);
    return 'copied';
  } catch {
    return 'failed';
  }
}

export function inviteLinkLabel(link: string | null, code: string): string {
  if (!link) return code;
  try {
    const u = new URL(link);
    return u.host + u.pathname + u.hash;
  } catch {
    return link;
  }
}
