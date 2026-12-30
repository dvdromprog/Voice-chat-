import fs from 'fs';

const file = 'src/App.tsx';
let src = fs.readFileSync(file, 'utf8');

const reps = [
  [
`  const handleCreateRoom = async (name: string, kind: RoomKind, topic: string) => {
    if (!activeGroup) return;
    const signalCode = \`\${activeGroup.inviteCode}-\${generateShortId('', 5)}\`;
`,
`  const handleCreateRoom = async (name: string, kind: RoomKind, topic: string, hostMode = false) => {
    if (!activeGroup) return;
    const signalCode = \`\${activeGroup.inviteCode}-\${generateShortId('', 5)}\`;
`
  ],
  [
`      topic: topic || undefined,
      kind,
      signalCode,
      aesKeyJwk: keys.keyJwk,
      keyFingerprint: keys.keyFingerprint,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      unreadCount: 0,
    };
    await saveRoom(room);
    setRooms((prev) => [...prev, room]);
    setActiveRoomId(room.id);
    setSidebarView('rooms');
  };
`,
`      topic: topic || undefined,
      kind,
      signalCode,
      aesKeyJwk: keys.keyJwk,
      keyFingerprint: keys.keyFingerprint,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      unreadCount: 0,
      hostMode: hostMode && kind === 'voice' ? true : undefined,
    };
    await saveRoom(room);
    if (room.hostMode) {
      engineRef.current?.setRoomHostMode(signalCode, true);
    }
    setRooms((prev) => [...prev, room]);
    setActiveRoomId(room.id);
    setSidebarView('rooms');
  };
`
  ],
  [
`    engineRef.current = engine;
    engine.syncRoomSubscriptions(roomsRef.current);
`,
`    engineRef.current = engine;
    engine.syncRoomSubscriptions(roomsRef.current);
    for (const r of roomsRef.current) {
      if (r.hostMode) {
        engine.setRoomHostMode(r.signalCode, !r.hostPeerId, r.hostPeerId);
      }
    }
`
  ],
  [
`    return { answerCode: res.answerCode };
  };
`,
`    if (res.remote.hostMode) {
      const updated: Room = { ...room, hostMode: true, hostPeerId: res.remote.peerId };
      await saveRoom(updated);
      setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    }
    return { answerCode: res.answerCode };
  };
`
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
