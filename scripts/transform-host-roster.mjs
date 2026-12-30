import fs from 'fs';

const file = 'src/lib/p2p.ts';
let src = fs.readFileSync(file, 'utf8');

const oldStr = `    ch.onopen = () => {
      slot.presence.connectionState = 'connected';
      this.sendPresenceToSlot(slot);
      this.emitPeersForRoom(slot.roomSignalCode);
`;

const newStr = `    ch.onopen = () => {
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
`;

if (!src.includes(oldStr)) {
  console.error('Pattern not found in ' + file);
  process.exit(1);
}
src = src.replace(oldStr, newStr);
fs.writeFileSync(file, src);
console.log('Transformed ' + file);
