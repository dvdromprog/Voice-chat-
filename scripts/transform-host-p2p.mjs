import fs from 'fs';

const file = 'src/lib/p2p.ts';
let src = fs.readFileSync(file, 'utf8');

const reps = [
  [
"import type { PrevAudioByteSample } from './audio';\n",
"import type { PrevAudioByteSample } from './audio';\nimport { HostMixer } from './host-mixer';\n"
  ],
  [
"  private disposed = false;\n",
"  private disposed = false;\n  private hostRooms = new Map<string, { isHost: boolean; hostPeerId?: string }>();\n  private roster = new Map<string, Map<string, PeerPresence>>();\n  private hostMixer: HostMixer | null = null;\n"
  ],
  [
"  updateProfile(profile: UserProfile): void {\n",
"  setRoomHostMode(roomSignalCode: string, isHost: boolean, hostPeerId?: string): void {\n    this.hostRooms.set(roomSignalCode, { isHost, hostPeerId });\n    if (isHost && !this.hostMixer) this.hostMixer = new HostMixer();\n  }\n\n  private isHostOf(roomSignalCode: string): boolean {\n    return this.hostRooms.get(roomSignalCode)?.isHost === true;\n  }\n\n  private isGuestOf(roomSignalCode: string): boolean {\n    const mode = this.hostRooms.get(roomSignalCode);\n    return !!mode && !mode.isHost;\n  }\n\n  updateProfile(profile: UserProfile): void {\n"
  ],
  [
"    // Attach active voice stream tracks if we are currently in voice in this room\n",
"    // Host mode: send this guest a personal mix (everyone except themselves)\n    if (this.isHostOf(roomSignalCode) && this.hostMixer) {\n      const mix = this.hostMixer.getMixFor(remote.peerId);\n      for (const track of mix.getAudioTracks()) {\n        pc.addTrack(track, mix);\n      }\n    }\n\n    // Attach active voice stream tracks if we are currently in voice in this room\n"
  ],
  [
"      slot.audioPlayer = player;\n      slot.presence.inVoice = true;\n      this.emitPeersForRoom(roomSignalCode);\n    };\n",
"      slot.audioPlayer = player;\n      slot.presence.inVoice = true;\n      // Host mode: feed this guest's audio into the mixes for other guests\n      if (this.isHostOf(roomSignalCode) && this.hostMixer) {\n        this.hostMixer.addSource(remote.peerId, stream);\n      }\n      this.emitPeersForRoom(roomSignalCode);\n    };\n"
  ],
  [
"    for (const slot of this.peers.values()) {\n      if (slot.roomSignalCode !== roomSignalCode) continue;\n      const senders = slot.pc.getSenders();\n",
"    if (this.isHostOf(roomSignalCode) && this.hostMixer) {\n      // Host mic goes into every guest mix, not as a separate track\n      this.hostMixer.setMic(stream);\n      this.hostMixer.resume();\n      this.broadcastLocalPresence();\n      return;\n    }\n\n    for (const slot of this.peers.values()) {\n      if (slot.roomSignalCode !== roomSignalCode) continue;\n      const senders = slot.pc.getSenders();\n"
  ],
  [
"  leaveVoice(): void {\n    const prevCode = this.activeVoiceRoomCode;\n    this.activeVoiceRoomCode = null;\n",
"  leaveVoice(): void {\n    const prevCode = this.activeVoiceRoomCode;\n    this.activeVoiceRoomCode = null;\n    if (prevCode && this.isHostOf(prevCode) && this.hostMixer) {\n      this.hostMixer.setMic(null);\n    }\n"
  ],
  [
"  private removePeer(peerId: string): void {\n    const slot = this.peers.get(peerId);\n    if (!slot) return;\n    slot.audioPlayer?.dispose();\n",
"  private removePeer(peerId: string): void {\n    const slot = this.peers.get(peerId);\n    if (!slot) return;\n    if (this.hostMixer) {\n      this.hostMixer.removeSource(peerId);\n      this.hostMixer.removeOutput(peerId);\n    }\n    slot.audioPlayer?.dispose();\n"
  ],
  [
"    this.incomingFiles.clear();\n  }\n}\n",
"    this.incomingFiles.clear();\n    this.hostMixer?.dispose();\n    this.hostMixer = null;\n  }\n}\n"
  ],
  [
"      for (const slot of this.peers.values()) {\n        if (slot.audioPlayer) {\n          const { db } = slot.audioPlayer.getSpeakingLevel();\n",
"      for (const slot of this.peers.values()) {\n        if (slot.audioPlayer && !this.isGuestOf(slot.roomSignalCode)) {\n          const { db } = slot.audioPlayer.getSpeakingLevel();\n"
  ],
  [
"  private handleWirePacket(slot: PeerSlot, rawJson: string): void {\n    let packet: WirePacket;\n    try {\n      packet = JSON.parse(rawJson) as WirePacket;\n    } catch {\n      return;\n    }\n\n    if (packet.kind === 'presence') {\n",
"  private handleWirePacket(slot: PeerSlot, rawJson: string): void {\n    let packet: WirePacket;\n    try {\n      packet = JSON.parse(rawJson) as WirePacket;\n    } catch {\n      return;\n    }\n\n    // Host mode: relay packets from one guest to all other guests\n    if (this.isHostOf(slot.roomSignalCode)) {\n      for (const other of this.peers.values()) {\n        if (\n          other.roomSignalCode === slot.roomSignalCode &&\n          other.peerId !== slot.peerId &&\n          other.dataChannel?.readyState === 'open'\n        ) {\n          other.dataChannel.send(rawJson);\n        }\n      }\n    }\n\n    if (packet.kind === 'presence') {\n      // Relayed presence for peers without a direct connection (host mode guests)\n      if (packet.peerId !== slot.peerId) {\n        let roomRoster = this.roster.get(slot.roomSignalCode);\n        if (!roomRoster) {\n          roomRoster = new Map();\n          this.roster.set(slot.roomSignalCode, roomRoster);\n        }\n        roomRoster.set(packet.peerId, {\n          peerId: packet.peerId,\n          name: packet.name,\n          avatarColor: packet.avatarColor,\n          fingerprint: packet.fingerprint,\n          publicKeyJwk: packet.publicKeyJwk,\n          connectedAt: Date.now(),\n          connectionState: 'connected',\n          transport: 'webrtc',\n          inVoice: packet.inVoice,\n          muted: packet.muted,\n          speaking: packet.speaking,\n          volume: 1,\n          virtual: true,\n        });\n        this.emitPeersForRoom(slot.roomSignalCode);\n        return;\n      }\n"
  ],
  [
"  private emitPeersForRoom(roomSignalCode: string): void {\n    this.callbacks.onPeersChanged(roomSignalCode, this.getPeersForRoom(roomSignalCode));\n  }\n",
"  private emitPeersForRoom(roomSignalCode: string): void {\n    const peers = this.getPeersForRoom(roomSignalCode);\n    const roomRoster = this.roster.get(roomSignalCode);\n    if (roomRoster) {\n      const known = new Set(peers.map((p) => p.peerId));\n      known.add(this.profile.peerId);\n      for (const p of roomRoster.values()) {\n        if (!known.has(p.peerId)) peers.push({ ...p });\n      }\n    }\n    this.callbacks.onPeersChanged(roomSignalCode, peers);\n  }\n"
  ],
  [
"  ): Promise<void> {\n    const slot = this.createPeerSlot(roomSignalCode, remote);\n    if (slot.dataChannel) return;\n",
"  ): Promise<void> {\n    const hostMode = this.hostRooms.get(roomSignalCode);\n    if (hostMode && !hostMode.isHost && remote.peerId !== hostMode.hostPeerId) {\n      return; // guests only connect to the host\n    }\n    const slot = this.createPeerSlot(roomSignalCode, remote);\n    if (slot.dataChannel) return;\n"
  ],
  [
"    if (payload.sdp) {\n      let slot = this.peers.get(fromPeerId);\n",
"    if (payload.sdp) {\n      const hostMode = this.hostRooms.get(roomSignalCode);\n      if (hostMode && !hostMode.isHost && fromPeerId !== hostMode.hostPeerId) {\n        return; // guests only accept offers from the host\n      }\n      let slot = this.peers.get(fromPeerId);\n"
  ],
  [
"      roomName: room.name,\n      signalCode: room.signalCode,\n      roomKeyJwk: room.kind === 'dm' ? undefined : room.aesKeyJwk,\n    };\n",
"      roomName: room.name,\n      signalCode: room.signalCode,\n      roomKeyJwk: room.kind === 'dm' ? undefined : room.aesKeyJwk,\n      hostMode: this.isHostOf(room.signalCode) || undefined,\n    };\n"
  ],
  [
"    const remote = decodeInviteCode<ManualOfferPayload>(inviteCode);\n    if (remote.type !== 'offer' || !remote.sdp) {\n      throw new Error('Вставлен неверный код приглашения (ожидался Offer).');\n    }\n",
"    const remote = decodeInviteCode<ManualOfferPayload>(inviteCode);\n    if (remote.type !== 'offer' || !remote.sdp) {\n      throw new Error('Вставлен неверный код приглашения (ожидался Offer).');\n    }\n\n    if (remote.hostMode) {\n      this.setRoomHostMode(targetSignalCode, false, remote.peerId);\n    }\n"
  ],
];

for (const [oldStr, newStr] of reps) {
  if (!src.includes(oldStr)) {
    console.error('Pattern not found in ' + file + ':\n' + oldStr.slice(0, 120));
    process.exit(1);
  }
  src = src.replace(oldStr, newStr);
}

fs.writeFileSync(file, src);
console.log('Transformed ' + file);
