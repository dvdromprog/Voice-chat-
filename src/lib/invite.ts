import type { RoomKind } from '../types/volna';

export interface InviteTarget {
  code: string;
  kind: RoomKind;
}

// Build a short shareable invite link. When a signaling server is configured we
// point at its web origin (server.ts serves the web client there); otherwise we
// fall back to the current origin (web build opened in a browser).
export function buildInviteLink(
  signalCode: string,
  kind: RoomKind,
  signalServerUrl: string
): string {
  let base = window.location.origin;
  const configured = signalServerUrl.trim();
  if (configured) {
    try {
      const u = new URL(configured);
      const proto = u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:' : 'http:';
      base = proto + '//' + u.host;
    } catch {
      // keep window.location.origin
    }
  }
  return base + '/#join=' + encodeURIComponent(signalCode) + '&kind=' + kind;
}

export function parseInviteHash(): InviteTarget | null {
  const hash = window.location.hash.replace(/^#/, '');
  if (!hash.startsWith('join=')) return null;
  const params = new URLSearchParams(hash);
  const code = params.get('join');
  if (!code) return null;
  const kindRaw = params.get('kind');
  const kind: RoomKind = kindRaw === 'text' || kindRaw === 'dm' ? kindRaw : 'voice';
  return { code, kind };
}

export function clearInviteHash(): void {
  try {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  } catch {
    window.location.hash = '';
  }
}
