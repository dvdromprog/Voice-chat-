const ICE_SCHEMES = ['stun:', 'stuns:', 'turn:', 'turns:'];

// Settings store ICE servers as plain lines: "stun:host:port", or
// "turn:host:port логин пароль" for relays that need long-term credentials.
export function parseIceServerLines(entries: string[]): RTCIceServer[] {
  const servers: RTCIceServer[] = [];
  for (const entry of entries) {
    const line = entry.trim();
    if (!line || line.startsWith('#')) continue;
    const [url, ...rest] = line.split(/\s+/);
    if (!ICE_SCHEMES.some((scheme) => url.toLowerCase().startsWith(scheme))) continue;
    servers.push(
      rest.length >= 2
        ? { urls: url, username: rest[0], credential: rest.slice(1).join(' ') }
        : { urls: url }
    );
  }
  return servers;
}

export function countIceServerKinds(entries: string[]): { stun: number; turn: number } {
  let stun = 0;
  let turn = 0;
  for (const { urls } of parseIceServerLines(entries)) {
    if (String(urls).toLowerCase().startsWith('turn')) turn += 1;
    else stun += 1;
  }
  return { stun, turn };
}

export interface IceProbeResult {
  host: boolean;
  srflx: boolean;
  relay: boolean;
  error?: string;
}

// Gathers candidates once and reports which types the browser actually got.
// Without a relay candidate a peer behind a strict NAT cannot be reached.
export async function probeIceServers(
  entries: string[],
  timeoutMs = 8000
): Promise<IceProbeResult> {
  const iceServers = parseIceServerLines(entries);
  if (iceServers.length === 0) {
    return { host: false, srflx: false, relay: false, error: 'Список ICE-серверов пуст' };
  }
  if (typeof RTCPeerConnection === 'undefined') {
    return { host: false, srflx: false, relay: false, error: 'WebRTC недоступен' };
  }

  const pc = new RTCPeerConnection({ iceServers });
  const types = new Set<string>();
  try {
    pc.createDataChannel('ice-probe');
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        pc.onicecandidate = null;
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      pc.onicecandidate = (ev) => {
        if (!ev.candidate) {
          finish();
          return;
        }
        const type = ev.candidate.type ?? /typ (\w+)/.exec(ev.candidate.candidate)?.[1];
        if (type) types.add(type);
      };
      if (pc.iceGatheringState === 'complete') finish();
    });
    // Safari reports gathered candidates only through the local SDP
    for (const match of (pc.localDescription?.sdp ?? '').matchAll(/typ (\w+)/g)) {
      types.add(match[1]);
    }
    return { host: types.has('host'), srflx: types.has('srflx'), relay: types.has('relay') };
  } catch (err) {
    return {
      host: false,
      srflx: false,
      relay: false,
      error: err instanceof Error ? err.message : 'Проверка не удалась',
    };
  } finally {
    pc.close();
  }
}
