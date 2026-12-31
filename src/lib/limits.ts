// Room capacity model.
//
// With a host the room is a star: every guest holds one WebRTC connection to
// the host, which relays chat/files and mixes voice, so the room scales to 32.
// Without a host everyone connects to everyone (full mesh), where the number of
// connections grows as N*(N-1)/2 — practical only for small calls.
export const MAX_ROOM_PEERS = 32;
export const MAX_MESH_PEERS = 8;

export function roomCapacity(hostMode: boolean): number {
  return hostMode ? MAX_ROOM_PEERS : MAX_MESH_PEERS;
}

export function capacityLabel(peers: number, hostMode: boolean): string {
  return peers + '/' + roomCapacity(hostMode);
}
