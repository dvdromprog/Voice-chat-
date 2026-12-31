import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  Globe,
  Hash,
  Headphones,
  HeadphoneOff,
  Lock,
  Menu,
  MessageSquare,
  Mic,
  MicOff,
  Paperclip,
  PhoneOff,
  Plus,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import { AVATAR_COLORS, DEFAULT_SETTINGS, HOST_MAX_GUESTS } from './types/volna';
import type {
  AppSettings,
  AudioStats,
  ChatMessage,
  FileAttachmentMeta,
  GroupSpace,
  PeerPresence,
  Room,
  RoomKind,
  RoomTransport,
  StoredMessageRecord,
  UserProfile,
} from './types/volna';
import {
  computeRoomKeyFingerprint,
  decryptText,
  deriveRoomKeyFromSignalCode,
  deriveSharedSecretKey,
  encryptText,
  generateShortId,
} from './lib/crypto';
import { backupIntervalMs, isScopeEmpty } from './lib/backup';
import {
  clearRoomMessages,
  createSnapshot,
  deleteRoom,
  ensureInitialWorkspace,
  getOrCreateProfile,
  loadMessagesForRoom,
  loadSettings,
  pruneSnapshots,
  saveFileBlob,
  saveGroup,
  saveMessage,
  saveProfile,
  saveRoom,
  saveSettings,
} from './lib/db';
import {
  computeIpfsCidV1,
  extractIpfsCid,
  fetchFromIpfsGateways,
  uploadToKuboNode,
} from './lib/ipfs';
import { StreamLevelMonitor, createMicStream } from './lib/audio';
import { brandLogoUrl } from './lib/brand';
import { VolnaP2PEngine } from './lib/p2p';
import type { P2PCallbacks } from './lib/p2p';
import { SfuClient, fetchRoomToken } from './lib/sfu';
import { analyzeDeviceWithBattery } from './lib/device';
import type { DeviceAnalysis } from './lib/device';
import { parseIceServerLines } from './lib/ice';
import type { InviteTarget } from './lib/invite';
import { parseInviteHash, parseJoinInput, clearInviteHash } from './lib/invite';
import { MessageAttachment } from './components/MessageAttachment';
import { VoiceStage } from './components/VoiceStage';
import type { SettingsTab } from './components/SettingsModal';
import type { CreateModalMode } from './components/CreateModal';

const RightInspector = lazy(() =>
  import('./components/RightInspector').then((m) => ({ default: m.RightInspector }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const CreateModal = lazy(() =>
  import('./components/CreateModal').then((m) => ({ default: m.CreateModal }))
);

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase() || 'VN';
}

type IncomingPacket = Parameters<P2PCallbacks['onMessageReceived']>[1];

export default function App() {
  const [ready, setReady] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [groups, setGroups] = useState<GroupSpace[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string>('');
  const [activeRoomId, setActiveRoomId] = useState<string>('');
  const [sidebarView, setSidebarView] = useState<'rooms' | 'dms'>('rooms');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [composerText, setComposerText] = useState('');
  const [uploadMode, setUploadMode] = useState<'p2p' | 'ipfs'>('p2p');
  const [peersByCode, setPeersByCode] = useState<Record<string, PeerPresence[]>>({});
  const [fileProgress, setFileProgress] = useState<Record<string, number>>({});
  const [signalingState, setSignalingState] = useState<'connected' | 'local-only' | 'connecting'>(
    'local-only'
  );
  const [inspectorTab, setInspectorTab] = useState<'p2p' | 'files' | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<SettingsTab | null>(null);
  const [createMode, setCreateMode] = useState<CreateModalMode | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [revealedCipherId, setRevealedCipherId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmClearChat, setConfirmClearChat] = useState(false);

  // Voice state
  const [voiceRoomId, setVoiceRoomId] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [localLevel, setLocalLevel] = useState(0);
  const [pttActive, setPttActive] = useState(false);
  const [audioStats, setAudioStats] = useState<AudioStats | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [device, setDevice] = useState<DeviceAnalysis | null>(null);
  const [sfuState, setSfuState] = useState<'off' | 'connecting' | 'connected' | 'error'>('off');
  // Never above HOST_MAX_GUESTS: the hard cap stays even on a desktop.
  const hostGuestLimit = device?.maxHostGuests ?? HOST_MAX_GUESTS;

  const engineRef = useRef<VolnaP2PEngine | null>(null);
  const sfuRef = useRef<SfuClient | null>(null);
  const sfuRoomCodeRef = useRef<string | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const levelMonitorRef = useRef<StreamLevelMonitor | null>(null);
  const vadRafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const activeRoomRef = useRef<Room | null>(null);
  const roomsRef = useRef<Room[]>([]);
  const voiceRoomCodeRef = useRef<string | null>(null);
  const stopLocalAudioLoopRef = useRef<() => void>(() => {});
  const settingsRef = useRef<AppSettings>(settings);
  const profileRef = useRef<UserProfile | null>(null);

  roomsRef.current = rooms;
  settingsRef.current = settings;
  profileRef.current = profile;

  const showToast = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => {
      setToast((prev) => (prev === text ? null : prev));
    }, 3200);
  }, []);

  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) || null,
    [rooms, activeRoomId]
  );
  activeRoomRef.current = activeRoom;

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === activeGroupId) || null,
    [groups, activeGroupId]
  );

  const groupRooms = useMemo(
    () => rooms.filter((r) => r.groupId === activeGroupId && r.kind !== 'dm'),
    [rooms, activeGroupId]
  );

  const dmRooms = useMemo(() => rooms.filter((r) => r.kind === 'dm'), [rooms]);

  const activeRoomPeers = useMemo(
    () => (activeRoom ? peersByCode[activeRoom.signalCode] || [] : []),
    [activeRoom, peersByCode]
  );

  const voiceRoom = useMemo(
    () => (voiceRoomId ? rooms.find((r) => r.id === voiceRoomId) || null : null),
    [rooms, voiceRoomId]
  );

  const decryptRecord = useCallback(
    async (record: StoredMessageRecord, room: Room): Promise<ChatMessage> => {
      try {
        const text = await decryptText(record.encrypted, room.aesKeyJwk);
        return { ...record, text };
      } catch {
        return {
          ...record,
          text: '[Не удалось расшифровать сообщение ключом этой комнаты]',
          decryptError: true,
        };
      }
    },
    []
  );

  const bootstrap = useCallback(async () => {
    const p = await getOrCreateProfile();
    const s = await loadSettings();
    const { groups: loadedGroups, rooms: loadedRooms } = await ensureInitialWorkspace(p);
    setProfile(p);
    setSettings(s);
    setGroups(loadedGroups);
    setRooms(loadedRooms);
    if (loadedGroups.length > 0) {
      setActiveGroupId(loadedGroups[0].id);
      const firstRoom =
        loadedRooms.find((r) => r.groupId === loadedGroups[0].id) || loadedRooms[0];
      if (firstRoom) setActiveRoomId(firstRoom.id);
    }
    setReady(true);
  }, []);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Shared for P2P data channels and the SFU broadcast relay: the payload is
  // already an encrypted blob, the transport only moves bytes.
  const handleIncomingPacket = useCallback(
    (signalCode: string, packet: IncomingPacket) => {
      const targetRoom = roomsRef.current.find((r) => r.signalCode === signalCode);
      if (!targetRoom) return;

      const record: StoredMessageRecord = {
        id: packet.id,
        roomId: targetRoom.id,
        senderId: packet.senderId,
        senderName: packet.senderName,
        senderColor: packet.senderColor,
        senderFingerprint: packet.senderFingerprint,
        timestamp: packet.timestamp,
        encrypted: packet.encrypted,
        file: packet.file,
      };
      void saveMessage(record);

      if (activeRoomRef.current?.id === targetRoom.id) {
        void decryptRecord(record, targetRoom).then((decoded) => {
          setMessages((prev) => {
            if (prev.some((m) => m.id === decoded.id)) return prev;
            return [...prev, decoded];
          });
        });
      } else {
        setRooms((prev) =>
          prev.map((r) =>
            r.id === targetRoom.id
              ? { ...r, unreadCount: (r.unreadCount || 0) + 1, lastActivityAt: Date.now() }
              : r
          )
        );
      }
    },
    [decryptRecord]
  );

  // Which device we run on decides how many guests the host mode can mix.
  useEffect(() => {
    let cancelled = false;
    void analyzeDeviceWithBattery().then((analysis) => {
      if (!cancelled) setDevice(analysis);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const sfuClient = useCallback(() => {
    if (sfuRef.current) return sfuRef.current;
    sfuRef.current = new SfuClient({
      onPeers: (peers) => {
        const code = sfuRoomCodeRef.current;
        if (!code) return;
        setPeersByCode((prev) => ({ ...prev, [code]: peers }));
      },
      onMessage: (from, payload) => {
        const code = sfuRoomCodeRef.current;
        if (!code) return;
        handleIncomingPacket(code, payload as IncomingPacket);
      },
      onAudioStats: (stats) => setAudioStats(stats),
      onState: (state, detail) => {
        setSfuState(state === 'closed' ? 'off' : state);
        if (state === 'error' && detail) setVoiceError(detail);
      },
    });
    return sfuRef.current;
  }, [handleIncomingPacket]);

  // Initialize WebRTC P2P Engine once profile is ready
  useEffect(() => {
    if (!ready || !profile) return;
    if (engineRef.current) return;

    const engine = new VolnaP2PEngine(profile, settingsRef.current, {
      onPeersChanged: (signalCode, peers) => {
        setPeersByCode((prev) => ({ ...prev, [signalCode]: peers }));
      },
      onMessageReceived: (signalCode, packet) => handleIncomingPacket(signalCode, packet),
      onFileReceived: (signalCode, meta, blob) => {
        const targetRoom = roomsRef.current.find((r) => r.signalCode === signalCode);
        if (!targetRoom) return;
        void saveFileBlob({
          fileId: meta.fileId,
          roomId: targetRoom.id,
          cid: meta.cid,
          name: meta.name,
          mimeType: meta.mimeType,
          blob,
        }).then(() => {
          setFileProgress((prev) => ({ ...prev, [meta.fileId]: 100 }));
          showToast(`Получен файл: ${meta.name}`);
        });
      },
      onFileProgress: (fileId, pct) => {
        setFileProgress((prev) => ({ ...prev, [fileId]: pct }));
      },
      onAudioStats: (stats) => {
        setAudioStats(stats);
      },
      onSignalingState: (st) => {
        setSignalingState(st);
      },
      onHostModeDetected: (signalCode, hostPeerId) => {
        const room = roomsRef.current.find((r) => r.signalCode === signalCode);
        if (!room || (room.hostMode && room.hostPeerId === hostPeerId)) return;
        const updated: Room = { ...room, hostMode: true, hostPeerId };
        roomsRef.current = roomsRef.current.map((r) => (r.id === updated.id ? updated : r));
        setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        void saveRoom(updated);
      },
      onRoomFull: (signalCode, limit) => {
        const room = roomsRef.current.find((r) => r.signalCode === signalCode);
        showToast(`«${room?.name ?? 'Комната'}» заполнена: хост держит до ${limit} участников`);
        if (voiceRoomCodeRef.current === signalCode) {
          stopLocalAudioLoopRef.current();
          setVoiceRoomId(null);
          setVoiceError(
            `Хост уже держит ${limit} участников. Попросите его освободить слот или создайте свою комнату с хост-режимом.`
          );
        }
      },
      onSyncRequested: (_signalCode, _fromPeerId) => {
        // Lightweight presence sync only; history remains strictly local on each computer
      },
    });

    engineRef.current = engine;
    engine.syncRoomSubscriptions(roomsRef.current);
    for (const r of roomsRef.current) {
      if (r.hostMode) {
        engine.setRoomHostMode(r.signalCode, !r.hostPeerId, r.hostPeerId);
      }
    }

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [ready, profile, handleIncomingPacket, showToast]);

  // Keep P2P engine subscribed to all rooms whenever rooms list updates
  useEffect(() => {
    engineRef.current?.syncRoomSubscriptions(rooms);
  }, [rooms]);

  // Device benchmark lands after the engine starts: re-apply host ceilings.
  useEffect(() => {
    for (const room of roomsRef.current) {
      if (room.transport === 'sfu') continue;
      if (room.hostMode && !room.hostPeerId) {
        engineRef.current?.setRoomHostMode(room.signalCode, true, undefined, hostGuestLimit);
      }
    }
  }, [hostGuestLimit]);

  // Load & decrypt messages when switching rooms
  useEffect(() => {
    if (!activeRoom) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    setConfirmClearChat(false);
    setRevealedCipherId(null);

    async function load() {
      const records = await loadMessagesForRoom(activeRoom!.id, 200);
      const decoded = await Promise.all(records.map((r) => decryptRecord(r, activeRoom!)));
      if (!cancelled) {
        setMessages(decoded);
        if (activeRoom!.unreadCount > 0) {
          const updated = { ...activeRoom!, unreadCount: 0 };
          await saveRoom(updated);
          setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [activeRoom?.id, activeRoom?.aesKeyJwk, decryptRecord]);

  // Auto-scroll to newest message
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [messages.length, activeRoomId]);

  // --- Voice Call Logic (VAD + PTT + Opus low latency) ---
  const stopLocalAudioLoop = useCallback(() => {
    if (vadRafRef.current !== null) cancelAnimationFrame(vadRafRef.current);
    vadRafRef.current = null;
    levelMonitorRef.current?.stop();
    levelMonitorRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    setLocalSpeaking(false);
    setLocalLevel(0);
    setPttActive(false);
  }, []);

  stopLocalAudioLoopRef.current = stopLocalAudioLoop;

  const handleLeaveVoice = useCallback(() => {
    stopLocalAudioLoop();
    engineRef.current?.leaveVoice();
    if (sfuRef.current) {
      sfuRef.current.disconnect();
      sfuRoomCodeRef.current = null;
    }
    voiceRoomCodeRef.current = null;
    setVoiceRoomId(null);
    setAudioStats(null);
    setVoiceError(null);
  }, [stopLocalAudioLoop]);

  const handleJoinVoice = useCallback(
    async (room: Room) => {
      setVoiceError(null);
      try {
        stopLocalAudioLoop();
        const stream = await createMicStream(settingsRef.current.audio);
        localStreamRef.current = stream;

        const isPtt = settingsRef.current.audio.inputMode === 'ptt';
        stream.getAudioTracks().forEach((t) => {
          t.enabled = !micMuted && !isPtt;
        });

        const monitor = new StreamLevelMonitor(stream);
        levelMonitorRef.current = monitor;

        if (room.transport === 'sfu') {
          if (!profile) throw new Error('Профиль ещё не готов.');
          const serverUrl = room.sfuUrl || settingsRef.current.sfu.url;
          if (!serverUrl) throw new Error('Не указан адрес SFU-сервера. Откройте Настройки → «Свой SFU».');
          const client = sfuClient();
          sfuRoomCodeRef.current = room.signalCode;
          await client.connect({
            url: serverUrl,
            token: settingsRef.current.sfu.token,
            roomToken: room.sfuToken,
            roomId: room.signalCode,
            peerId: profile.peerId,
            name: profile.name,
            color: profile.avatarColor,
            outputDeviceId: settingsRef.current.audio.outputDeviceId,
            iceServers: parseIceServerLines(settingsRef.current.iceServers),
          });
          await client.publishAudio(stream);
        } else {
          await engineRef.current?.joinVoice(room.signalCode, stream);
        }

        voiceRoomCodeRef.current = room.signalCode;
        setVoiceRoomId(room.id);

        let lastSpeaking = false;
        const tick = () => {
          if (!levelMonitorRef.current || !localStreamRef.current) return;
          const { db, normalized } = levelMonitorRef.current.getDbLevel();
          setLocalLevel(normalized);

          const isNowPtt = settingsRef.current.audio.inputMode === 'ptt';
          if (!isNowPtt) {
            const speaking = db > settingsRef.current.audio.vadThresholdDb;
            if (speaking !== lastSpeaking) {
              lastSpeaking = speaking;
              setLocalSpeaking(speaking);
              engineRef.current?.setLocalVoiceFlags({ speaking });
            }
          }
          vadRafRef.current = requestAnimationFrame(tick);
        };
        vadRafRef.current = requestAnimationFrame(tick);
      } catch (err) {
        setVoiceError(
          err instanceof Error
            ? err.message
            : 'Не удалось получить доступ к микрофону.'
        );
      }
    },
    [micMuted, stopLocalAudioLoop, profile, sfuClient]
  );

  const startPtt = useCallback(() => {
    if (micMuted || !localStreamRef.current) return;
    setPttActive(true);
    setLocalSpeaking(true);
    localStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = true;
    });
    engineRef.current?.setLocalVoiceFlags({ speaking: true });
  }, [micMuted]);

  const stopPtt = useCallback(() => {
    setPttActive(false);
    setLocalSpeaking(false);
    localStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = false;
    });
    engineRef.current?.setLocalVoiceFlags({ speaking: false });
  }, []);

  // Push-to-Talk keyboard listener
  useEffect(() => {
    if (!voiceRoomId || settings.audio.inputMode !== 'ptt') return;
    const keyCode = settings.audio.pttKey || 'Space';

    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onDown = (e: KeyboardEvent) => {
      if (e.code !== keyCode || isEditable(e.target) || e.repeat) return;
      e.preventDefault();
      startPtt();
    };

    const onUp = (e: KeyboardEvent) => {
      if (e.code !== keyCode) return;
      stopPtt();
    };

    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    };
  }, [voiceRoomId, settings.audio.inputMode, settings.audio.pttKey, startPtt, stopPtt]);

  const handleToggleMute = () => {
    const next = !micMuted;
    setMicMuted(next);
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = !next && (settings.audio.inputMode === 'vad' || pttActive);
      });
    }
    engineRef.current?.setLocalVoiceFlags({ muted: next, speaking: next ? false : localSpeaking });
  };

  const handleToggleDeafen = () => {
    const next = !deafened;
    setDeafened(next);
    engineRef.current?.setLocalVoiceFlags({ deafened: next });
  };

  // --- Messaging & File Sending (Encrypted + IPFS CIDv1) ---
  const dispatchPacket = (room: Room, packet: IncomingPacket): number => {
    if (room.transport === 'sfu') {
      return sfuRef.current?.sendBroadcast(packet) ?? 0;
    }
    return engineRef.current?.sendEncryptedMessage(room.signalCode, packet) ?? 0;
  };

  const sendTextOrCidMessage = async (rawText: string) => {
    if (!activeRoom || !profile) return;
    const text = rawText.trim();
    if (!text) return;

    const encrypted = await encryptText(text, activeRoom.aesKeyJwk, activeRoom.keyFingerprint);
    const record: StoredMessageRecord = {
      id: generateShortId('msg', 10),
      roomId: activeRoom.id,
      senderId: profile.peerId,
      senderName: profile.name,
      senderColor: profile.avatarColor,
      senderFingerprint: profile.fingerprint,
      timestamp: Date.now(),
      encrypted,
    };

    await saveMessage(record);
    setMessages((prev) => [...prev, { ...record, text }]);
    dispatchPacket(activeRoom, {
      id: record.id,
      roomSignalCode: activeRoom.signalCode,
      roomId: activeRoom.id,
      senderId: record.senderId,
      senderName: record.senderName,
      senderColor: record.senderColor,
      senderFingerprint: profile.fingerprint,
      timestamp: record.timestamp,
      encrypted: record.encrypted,
    } as IncomingPacket);
    setComposerText('');

    // Auto-hint if user pasted an IPFS link
    const cid = extractIpfsCid(text);
    if (cid) {
      showToast('Обнаружена ссылка IPFS. Можно загрузить файл во вкладке «Файлы».');
    }
  };

  const handleSendFile = async (file: File) => {
    if (!activeRoom || !profile) return;

    const fileId = generateShortId('file', 10);
    let cid = await computeIpfsCidV1(file);
    let ipfsPinned = false;
    let mode: 'p2p' | 'ipfs' | 'local' = uploadMode;

    // Optional Kubo RPC upload if configured
    if (uploadMode === 'ipfs' && settings.ipfs.autoPinToKubo && settings.ipfs.kuboApiUrl) {
      try {
        const res = await uploadToKuboNode(file, file.name, settings.ipfs.kuboApiUrl);
        cid = res.cid;
        ipfsPinned = true;
        showToast(`Закреплено в локальном Kubo: ${cid.slice(0, 12)}…`);
      } catch {
        showToast('Локальный Kubo недоступен — файл сохранён локально с вычисленным CIDv1.');
      }
    }

    await saveFileBlob({
      fileId,
      roomId: activeRoom.id,
      cid,
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      blob: file,
    });

    const connectedPeersCount = (peersByCode[activeRoom.signalCode] || []).filter(
      (p) => p.connectionState === 'connected'
    ).length;

    if (mode === 'p2p' && connectedPeersCount === 0) {
      mode = 'local';
    }
    if (mode === 'p2p' && activeRoom.transport === 'sfu') {
      mode = 'local';
      showToast('В SFU-комнате файл остаётся у вас (CID в сообщении). Для передачи включите IPFS.');
    }

    const fileMeta: FileAttachmentMeta = {
      fileId,
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      cid,
      transferMode: mode,
      ipfsPinned,
      gatewayUrl: settings.ipfs.gatewayUrl,
      encrypted: mode !== 'ipfs',
      transferProgress: connectedPeersCount > 0 ? 0 : 100,
    };

    const caption = composerText.trim() || `Файл: ${file.name}`;
    const encrypted = await encryptText(caption, activeRoom.aesKeyJwk, activeRoom.keyFingerprint);

    const record: StoredMessageRecord = {
      id: generateShortId('msg', 10),
      roomId: activeRoom.id,
      senderId: profile.peerId,
      senderName: profile.name,
      senderColor: profile.avatarColor,
      senderFingerprint: profile.fingerprint,
      timestamp: Date.now(),
      encrypted,
      file: fileMeta,
    };

    await saveMessage(record);
    setMessages((prev) => [...prev, { ...record, text: caption }]);
    setComposerText('');

    // Send metadata message over P2P DataChannel
    dispatchPacket(activeRoom, {
      id: record.id,
      roomSignalCode: activeRoom.signalCode,
      roomId: activeRoom.id,
      senderId: record.senderId,
      senderName: record.senderName,
      senderColor: record.senderColor,
      senderFingerprint: profile.fingerprint,
      timestamp: record.timestamp,
      encrypted: record.encrypted,
      file: fileMeta,
    } as IncomingPacket);

    // Stream encrypted chunks directly over WebRTC file DataChannel
    if (connectedPeersCount > 0 && engineRef.current) {
      await engineRef.current.sendEncryptedFile(
        activeRoom.signalCode,
        activeRoom.id,
        fileMeta,
        file,
        activeRoom.aesKeyJwk
      );
    }
  };

  const handleFetchIpfsCid = async (cid: string) => {
    if (!activeRoom || !profile) return;
    const { blob, gatewayUsed, mimeType } = await fetchFromIpfsGateways(cid, settings.ipfs);
    const fileId = generateShortId('file', 10);
    const ext = mimeType.split('/')[1]?.split(';')[0] || 'bin';
    const fileName = `ipfs-${cid.slice(0, 10)}.${ext}`;

    await saveFileBlob({
      fileId,
      roomId: activeRoom.id,
      cid,
      name: fileName,
      mimeType,
      blob,
    });

    const fileMeta: FileAttachmentMeta = {
      fileId,
      name: fileName,
      size: blob.size,
      mimeType,
      cid,
      transferMode: 'ipfs',
      gatewayUrl: gatewayUsed,
      transferProgress: 100,
    };

    const caption = `Загружено из IPFS: ${cid}`;
    const encrypted = await encryptText(caption, activeRoom.aesKeyJwk, activeRoom.keyFingerprint);
    const record: StoredMessageRecord = {
      id: generateShortId('msg', 10),
      roomId: activeRoom.id,
      senderId: profile.peerId,
      senderName: profile.name,
      senderColor: profile.avatarColor,
      senderFingerprint: profile.fingerprint,
      timestamp: Date.now(),
      encrypted,
      file: fileMeta,
    };
    await saveMessage(record);
    setMessages((prev) => [...prev, { ...record, text: caption }]);
  };

  // --- Create / Join Groups, Rooms, Private P2P Chats ---
  const handleCreateGroup = async (name: string, color: string) => {
    const group: GroupSpace = {
      id: generateShortId('grp', 8),
      name,
      color,
      inviteCode: generateShortId('volna', 6),
      createdAt: Date.now(),
    };
    await saveGroup(group);

    const signalCode = `${group.inviteCode}-main`;
    const keys = await deriveRoomKeyFromSignalCode(signalCode);
    const room: Room = {
      id: generateShortId('room', 8),
      groupId: group.id,
      name: 'общий',
      topic: 'Локальная зашифрованная комната',
      kind: 'text',
      signalCode,
      aesKeyJwk: keys.keyJwk,
      keyFingerprint: keys.keyFingerprint,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      unreadCount: 0,
    };
    await saveRoom(room);

    setGroups((prev) => [...prev, group]);
    setRooms((prev) => [...prev, room]);
    setActiveGroupId(group.id);
    setActiveRoomId(room.id);
    setSidebarView('rooms');
  };

  const handleCreateRoom = async (
    name: string,
    kind: RoomKind,
    topic: string,
    hostMode = false,
    transport: RoomTransport = 'p2p',
    sfuUrl?: string
  ) => {
    if (!activeGroup) return;
    const signalCode = `${activeGroup.inviteCode}-${generateShortId('', 5)}`;
    const keys = await deriveRoomKeyFromSignalCode(signalCode);
    const useSfu = kind === 'voice' && transport === 'sfu';
    const sfuServer = useSfu ? sfuUrl || settings.sfu.url : '';
    let roomTicket: string | undefined;
    if (useSfu && sfuServer && settings.sfu.token.trim()) {
      // Mint a room-scoped ticket so the invite link works for guests without
      // handing out the server's master token.
      roomTicket = await fetchRoomToken(sfuServer, settings.sfu.token, signalCode).catch(
        () => undefined
      );
    }
    const room: Room = {
      id: generateShortId('room', 8),
      groupId: activeGroup.id,
      name,
      topic: topic || undefined,
      kind,
      signalCode,
      aesKeyJwk: keys.keyJwk,
      keyFingerprint: keys.keyFingerprint,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      unreadCount: 0,
      hostMode: !useSfu && hostMode && kind === 'voice' ? true : undefined,
      transport: useSfu ? 'sfu' : 'p2p',
      sfuUrl: useSfu ? sfuServer || undefined : undefined,
      sfuToken: roomTicket,
      maxPeers: useSfu ? settings.sfu.maxPeers || undefined : undefined,
    };
    await saveRoom(room);
    if (room.hostMode) {
      engineRef.current?.setRoomHostMode(signalCode, true, undefined, hostGuestLimit);
    }
    setRooms((prev) => [...prev, room]);
    setActiveRoomId(room.id);
    setSidebarView('rooms');
  };

  const handleCreateDm = async (name: string, customSignalCode?: string) => {
    const signalCode = customSignalCode || generateShortId('dm', 8);
    const keys = await deriveRoomKeyFromSignalCode(signalCode);
    const room: Room = {
      id: generateShortId('dm', 8),
      groupId: 'dm',
      name,
      topic: 'Приватный P2P-чат · E2EE',
      kind: 'dm',
      signalCode,
      aesKeyJwk: keys.keyJwk,
      keyFingerprint: keys.keyFingerprint,
      peerName: name,
      peerColor: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      unreadCount: 0,
    };
    await saveRoom(room);
    setRooms((prev) => [...prev, room]);
    setSidebarView('dms');
    setActiveRoomId(room.id);
    setInspectorTab('p2p');
  };

  const handleJoinByCode = async (
    name: string,
    rawCode: string,
    kind: RoomKind,
    hints?: Partial<Pick<InviteTarget, 'sfuUrl' | 'sfuToken' | 'roomName'>>
  ) => {
    const parsedInvite = parseJoinInput(rawCode);
    const signalCode = parsedInvite?.code ?? rawCode.trim();
    const sfuUrl = parsedInvite?.sfuUrl ?? hints?.sfuUrl;
    const sfuToken = parsedInvite?.sfuToken ?? hints?.sfuToken;
    const invitedName = parsedInvite?.roomName?.trim() ?? hints?.roomName?.trim();
    const existing = rooms.find((r) => r.signalCode === signalCode);
    if (existing) {
      if (existing.kind === 'dm') setSidebarView('dms');
      else {
        setActiveGroupId(existing.groupId);
        setSidebarView('rooms');
      }
      setActiveRoomId(existing.id);
      return;
    }

    const keys = await deriveRoomKeyFromSignalCode(signalCode);
    const targetGroupId = activeGroup?.id || groups[0]?.id || 'dm';
    const room: Room = {
      id: generateShortId('room', 8),
      groupId: targetGroupId,
      name: invitedName || name,
      topic: sfuUrl ? `SFU-комната · ${signalCode}` : `P2P-комната · ${signalCode}`,
      kind,
      signalCode,
      aesKeyJwk: keys.keyJwk,
      keyFingerprint: keys.keyFingerprint,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      unreadCount: 0,
      transport: sfuUrl ? 'sfu' : 'p2p',
      sfuUrl,
      sfuToken,
    };
    await saveRoom(room);
    setRooms((prev) => [...prev, room]);
    setSidebarView('rooms');
    setActiveRoomId(room.id);
    showToast(
      sfuUrl
        ? `Подключена SFU-комната: ${signalCode} (сервер ${sfuUrl})`
        : `Подключена P2P-комната: ${signalCode}`
    );
  };

  // Auto-join from an invite link (#join=CODE&kind=voice)
  useEffect(() => {
    if (!ready) return;
    const invite = parseInviteHash();
    if (!invite) return;
    clearInviteHash();
    void handleJoinByCode(invite.code, invite.code, invite.kind, invite);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // Автосохранение истории в локальную память: интервал задан в часах/днях/неделях.
  useEffect(() => {
    if (!ready || !profile) return;
    let cancelled = false;
    let running = false;

    const runBackup = async () => {
      const config = settingsRef.current.backup;
      if (!config?.autoEnabled || running) return;
      if (isScopeEmpty(config.scope)) return;
      if (config.lastSavedAt && Date.now() - config.lastSavedAt < backupIntervalMs(config)) return;
      running = true;
      try {
        const meta = await createSnapshot('auto', config.scope);
        await pruneSnapshots(config.keep);
        const next = { ...settingsRef.current, backup: { ...config, lastSavedAt: meta.createdAt } };
        await saveSettings(next);
        if (!cancelled) setSettings(next);
      } catch {
        // Квота или приватный режим — просто пробуем на следующем тике.
      } finally {
        running = false;
      }
    };

    void runBackup();
    const timer = window.setInterval(() => void runBackup(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [ready, profile]);

  // Hardware keyboards and desktop windows: Escape leaves the overlays.
  useEffect(() => {
    if (!mobileMenuOpen && !inspectorTab) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (mobileMenuOpen) setMobileMenuOpen(false);
      else setInspectorTab(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen, inspectorTab]);

  const handleDeleteCurrentRoom = async () => {
    if (!activeRoom) return;
    if (voiceRoomId === activeRoom.id) handleLeaveVoice();
    await deleteRoom(activeRoom.id);
    setRooms((prev) => {
      const next = prev.filter((r) => r.id !== activeRoom.id);
      const fallback = next.find((r) => r.groupId === activeGroupId) || next[0];
      setActiveRoomId(fallback?.id || '');
      return next;
    });
    showToast(`Комната «${activeRoom.name}» удалена с устройства.`);
  };

  const handleClearCurrentChat = async () => {
    if (!activeRoom) return;
    await clearRoomMessages(activeRoom.id);
    setMessages([]);
    setConfirmClearChat(false);
    showToast('Локальная история комнаты очищена.');
  };

  // Manual serverless Offer/Answer callbacks (with ECDH key upgrade for DMs!)
  const handleManualCreateOffer = async (room: Room) => {
    if (!engineRef.current) throw new Error('P2P-движок не готов.');
    return engineRef.current.createManualOffer(room);
  };

  const handleManualAcceptOffer = async (inviteCode: string, room: Room) => {
    if (!engineRef.current || !profile) throw new Error('P2P-движок не готов.');
    const res = await engineRef.current.acceptManualOffer(inviteCode, room.signalCode);

    // Upgrade room AES key via ECDH P-256 for private DMs or apply shared group key
    if (room.kind === 'dm' && res.remote.publicKeyJwk) {
      const shared = await deriveSharedSecretKey(
        profile.privateKeyJwk,
        res.remote.publicKeyJwk
      );
      const updated: Room = {
        ...room,
        aesKeyJwk: shared.keyJwk,
        keyFingerprint: shared.keyFingerprint,
        peerFingerprint: res.remote.fingerprint,
        peerPublicKeyJwk: res.remote.publicKeyJwk,
        peerName: res.remote.name,
      };
      await saveRoom(updated);
      setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    } else if (res.remote.roomKeyJwk) {
      const fp = await computeRoomKeyFingerprint(res.remote.roomKeyJwk);
      const updated: Room = {
        ...room,
        aesKeyJwk: res.remote.roomKeyJwk,
        keyFingerprint: fp,
      };
      await saveRoom(updated);
      setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    }
    if (res.remote.hostMode) {
      const updated: Room = { ...room, hostMode: true, hostPeerId: res.remote.peerId };
      await saveRoom(updated);
      setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    }
    return { answerCode: res.answerCode };
  };

  const handleManualApplyAnswer = async (tempPeerId: string, answerCode: string) => {
    if (!engineRef.current || !profile || !activeRoom) throw new Error('P2P-движок не готов.');
    const remote = await engineRef.current.applyManualAnswer(tempPeerId, answerCode);

    if (activeRoom.kind === 'dm' && remote.publicKeyJwk) {
      const shared = await deriveSharedSecretKey(
        profile.privateKeyJwk,
        remote.publicKeyJwk
      );
      const updated: Room = {
        ...activeRoom,
        aesKeyJwk: shared.keyJwk,
        keyFingerprint: shared.keyFingerprint,
        peerFingerprint: remote.fingerprint,
        peerPublicKeyJwk: remote.publicKeyJwk,
        peerName: remote.name,
      };
      await saveRoom(updated);
      setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    }
  };

  if (!ready || !profile) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0E1116] text-sm text-[#8B95A5]">
        Загрузка локального хранилища и ключей шифрования…
      </div>
    );
  }

  return (
    <div
      className="app-shell flex w-full overflow-hidden bg-[#0E1116] text-[#E8EDF4]"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void handleSendFile(f);
      }}
    >
      {/* Mobile backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Rail + Sidebar */}
      <div
        className={`safe-y fixed inset-y-0 left-0 z-40 flex h-[100dvh] transition-transform duration-200 md:static md:h-full md:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Column 1: Group Rail */}
        <nav className="flex h-full w-[60px] shrink-0 flex-col items-center border-r border-white/[0.06] bg-[#080A0E] py-3 gap-2.5">
          {/* GS Brand Mark */}
          <button
            type="button"
            onClick={() => {
              setSidebarView('rooms');
              if (groups[0]) setActiveGroupId(groups[0].id);
            }}
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#151B24] text-[#3B82F6] hover:bg-[#1C2430] transition-colors"
            title="Gamers Speak — приватный P2P-голос и чат"
          >
            <img src={brandLogoUrl(settings.logo)} alt="GS" className="h-7 w-7" />
          </button>

          <div className="h-px w-7 bg-white/[0.08]" />

          {/* Direct P2P Chats shortcut */}
          <button
            type="button"
            onClick={() => {
              setSidebarView('dms');
              if (dmRooms.length > 0 && activeRoom?.kind !== 'dm') {
                setActiveRoomId(dmRooms[0].id);
              }
            }}
            className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
              sidebarView === 'dms'
                ? 'bg-[#3B82F6] text-white'
                : 'bg-[#151A22] text-[#8B95A5] hover:bg-[#1E2530] hover:text-white'
            }`}
            title="Личные P2P-чаты"
          >
            <MessageSquare className="h-4 w-4" />
          </button>

          <div className="h-px w-7 bg-white/[0.08]" />

          {/* Groups */}
          <div className="volna-scroll flex flex-1 flex-col items-center gap-2 overflow-y-auto px-1">
            {groups.map((g) => {
              const active = sidebarView === 'rooms' && activeGroupId === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    setActiveGroupId(g.id);
                    setSidebarView('rooms');
                    const first = rooms.find((r) => r.groupId === g.id);
                    if (first) setActiveRoomId(first.id);
                  }}
                  className={`flex h-10 w-10 shrink-0 items-center justify-center text-xs font-bold text-white transition-all ${
                    active ? 'rounded-xl ring-2 ring-white/80' : 'rounded-2xl opacity-75 hover:opacity-100 hover:rounded-xl'
                  }`}
                  style={{ backgroundColor: g.color }}
                  title={g.name}
                >
                  {getInitials(g.name)}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setCreateMode('group')}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-dashed border-white/[0.18] text-[#8B95A5] hover:border-[#3B82F6] hover:text-white hover:rounded-xl transition-colors"
              title="Создать группу или войти по коду"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen('audio')}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[#8B95A5] hover:bg-white/[0.06] hover:text-white transition-colors"
            title="Настройки"
          >
            <Settings className="h-4 w-4" />
          </button>
        </nav>

        {/* Column 2: Rooms / Private P2P Chats */}
        <aside className="flex h-full w-[min(20rem,calc(100vw-3.75rem))] shrink-0 flex-col border-r border-white/[0.06] bg-[#11151B] md:w-60">
          {/* Header */}
          <div className="flex h-[52px] items-center justify-between border-b border-white/[0.06] px-3.5">
            <h1 className="truncate text-sm font-semibold text-[#E8EDF4]">
              {sidebarView === 'dms' ? 'Личные P2P' : activeGroup?.name || 'Gamers Speak'}
            </h1>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setCreateMode(sidebarView === 'dms' ? 'dm' : 'room')}
                className="flex h-8 w-8 items-center justify-center rounded-md text-[#8B95A5] transition-colors hover:bg-white/[0.06] hover:text-white"
                title={sidebarView === 'dms' ? 'Новый личный P2P-чат' : 'Создать комнату'}
              >
                <Plus className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md text-[#8B95A5] transition-colors hover:bg-white/[0.06] hover:text-white md:hidden"
                title="Закрыть меню"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Segmented switcher */}
          <div className="px-2.5 pt-2.5 pb-1">
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0B0E13] p-0.5">
              <button
                type="button"
                onClick={() => setSidebarView('rooms')}
                className={`rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  sidebarView === 'rooms'
                    ? 'bg-[#1C232E] text-[#E8EDF4]'
                    : 'text-[#8B95A5] hover:text-white'
                }`}
              >
                Комнаты
              </button>
              <button
                type="button"
                onClick={() => setSidebarView('dms')}
                className={`rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  sidebarView === 'dms'
                    ? 'bg-[#1C232E] text-[#E8EDF4]'
                    : 'text-[#8B95A5] hover:text-white'
                }`}
              >
                Чаты P2P
              </button>
            </div>
          </div>

          {/* List */}
          <div className="volna-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
            {sidebarView === 'rooms' ? (
              <>
                {groupRooms
                  .filter((r) => r.kind === 'text')
                  .map((r) => {
                    const active = r.id === activeRoomId;
                    const peerCount = (peersByCode[r.signalCode] || []).length;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setActiveRoomId(r.id);
                          setMobileMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                          active
                            ? 'bg-[#1C232F] text-[#E8EDF4] font-medium'
                            : 'text-[#8B95A5] hover:bg-white/[0.04] hover:text-[#D5DCE6]'
                        }`}
                      >
                        <Hash className="h-4 w-4 shrink-0 opacity-70" />
                        <span className="truncate flex-1">{r.name}</span>
                        {r.unreadCount > 0 && (
                          <span className="font-mono text-[11px] font-semibold text-[#3B82F6] tabular-nums">
                            {r.unreadCount}
                          </span>
                        )}
                        {peerCount > 0 && r.unreadCount === 0 && (
                          <span className="font-mono text-[11px] text-[#22C55E] tabular-nums">
                            +{peerCount}
                          </span>
                        )}
                      </button>
                    );
                  })}

                {groupRooms.some((r) => r.kind === 'voice') && (
                  <div className="px-2.5 pt-4 pb-1 text-[11px] font-medium text-[#697383]">
                    Голосовые комнаты
                  </div>
                )}

                {groupRooms
                  .filter((r) => r.kind === 'voice')
                  .map((r) => {
                    const active = r.id === activeRoomId;
                    const isHere = voiceRoomId === r.id;
                    const peerCount = (peersByCode[r.signalCode] || []).filter(
                      (p) => p.inVoice
                    ).length;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setActiveRoomId(r.id);
                          setMobileMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                          active
                            ? 'bg-[#1C232F] text-[#E8EDF4] font-medium'
                            : 'text-[#8B95A5] hover:bg-white/[0.04] hover:text-[#D5DCE6]'
                        }`}
                      >
                        <Volume2
                          className={`h-4 w-4 shrink-0 ${
                            isHere ? 'text-[#22C55E]' : 'opacity-70'
                          }`}
                        />
                        <span className="truncate flex-1">{r.name}</span>
                        {(isHere || peerCount > 0) && (
                          <span className="font-mono text-[11px] text-[#22C55E] tabular-nums">
                            {peerCount + (isHere ? 1 : 0)}
                          </span>
                        )}
                      </button>
                    );
                  })}

                <div className="pt-3 px-1">
                  <button
                    type="button"
                    onClick={() => setCreateMode('join')}
                    className="flex w-full items-center gap-2 rounded-lg border border-dashed border-white/[0.1] px-2.5 py-2 text-xs text-[#8B95A5] hover:border-[#3B82F6]/60 hover:text-[#E8EDF4] transition-colors"
                  >
                    <UserPlus className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Войти по коду P2P</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                {dmRooms.length === 0 ? (
                  <div className="px-2.5 py-6 text-center text-xs text-[#7D8796]">
                    <p>Личных P2P-чатов пока нет.</p>
                    <button
                      type="button"
                      onClick={() => setCreateMode('dm')}
                      className="mt-3 rounded-lg bg-[#1A212C] px-3 py-1.5 text-xs font-medium text-[#E8EDF4] hover:bg-[#232C3B] transition-colors"
                    >
                      Создать P2P-чат
                    </button>
                  </div>
                ) : (
                  dmRooms.map((r) => {
                    const active = r.id === activeRoomId;
                    const peerCount = (peersByCode[r.signalCode] || []).filter(
                      (p) => p.connectionState === 'connected'
                    ).length;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setActiveRoomId(r.id);
                          setMobileMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          active
                            ? 'bg-[#1C232F] text-[#E8EDF4]'
                            : 'text-[#8B95A5] hover:bg-white/[0.04] hover:text-[#D5DCE6]'
                        }`}
                      >
                        <div
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white"
                          style={{ backgroundColor: r.peerColor || '#3B82F6' }}
                        >
                          {getInitials(r.name)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">{r.name}</div>
                          <div className="text-[11px] text-[#6E798B]">
                            {peerCount > 0 ? 'В сети · P2P' : 'Офлайн · E2EE'}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </>
            )}
          </div>

          {/* Active Voice Bar */}
          {voiceRoom && (
            <div className="border-t border-white/[0.07] bg-[#0E1612] px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setActiveRoomId(voiceRoom.id)}
                  className="min-w-0 text-left"
                >
                  <div className="text-xs font-semibold text-[#22C55E] truncate">
                    Голос активен
                  </div>
                  <div className="text-[11px] text-[#8B95A5] truncate font-mono tabular-nums">
                    {voiceRoom.name}
                    {audioStats?.rttMs !== null && audioStats?.rttMs !== undefined
                      ? ` · ${audioStats.rttMs} мс`
                      : ''}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={handleLeaveVoice}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#EF4444]/20 text-[#FCA5A5] hover:bg-[#EF4444] hover:text-white transition-colors"
                  title="Отключиться от голоса"
                >
                  <PhoneOff className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Local User Profile Footer */}
          <div className="flex items-center gap-2 border-t border-white/[0.06] bg-[#0B0E13] px-2.5 py-2.5">
            <button
              type="button"
              onClick={() => setSettingsOpen('profile')}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg p-1 text-left hover:bg-white/[0.05] transition-colors"
            >
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
                style={{ backgroundColor: profile.avatarColor }}
              >
                {getInitials(profile.name)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-[#E8EDF4]">
                  {profile.name}
                </div>
                <div className="truncate font-mono text-[10px] text-[#6E798B]">
                  {profile.fingerprint.slice(0, 9)}
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleToggleMute}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                micMuted
                  ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                  : 'text-[#8B95A5] hover:bg-white/[0.06] hover:text-white'
              }`}
              title={micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
            >
              {micMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={handleToggleDeafen}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                deafened
                  ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                  : 'text-[#8B95A5] hover:bg-white/[0.06] hover:text-white'
              }`}
              title={deafened ? 'Включить звук' : 'Выключить звук'}
            >
              {deafened ? (
                <HeadphoneOff className="h-4 w-4" />
              ) : (
                <Headphones className="h-4 w-4" />
              )}
            </button>
          </div>
        </aside>
      </div>

      {/* Column 3: Main Workspace */}
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-[#0E1116]">
        {/* Drop Overlay */}
        {dragActive && (
          <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-[#3B82F6] bg-[#0B0E13]/85 backdrop-blur-sm">
            <div className="text-center">
              <Paperclip className="mx-auto h-8 w-8 text-[#3B82F6]" />
              <div className="mt-2 text-sm font-semibold text-[#E8EDF4]">
                Отпустите файл для отправки ({uploadMode === 'ipfs' ? 'IPFS' : 'P2P E2EE'})
              </div>
            </div>
          </div>
        )}

        {/* Top Bar (slim 52px) */}
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-2.5 sm:gap-4 sm:px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[#8B95A5] hover:bg-white/[0.06] md:hidden"
              title="Меню"
            >
              <Menu className="h-4 w-4" />
            </button>

            {activeRoom ? (
              <>
                {activeRoom.kind === 'voice' ? (
                  <Volume2 className="h-4 w-4 shrink-0 text-[#22C55E]" />
                ) : activeRoom.kind === 'dm' ? (
                  <Lock className="h-4 w-4 shrink-0 text-[#22C55E]" />
                ) : (
                  <Hash className="h-4 w-4 shrink-0 text-[#8B95A5]" />
                )}
                <span className="truncate text-sm font-semibold text-[#E8EDF4]">
                  {activeRoom.name}
                </span>
                <span className="hidden sm:inline text-xs text-[#6E798B] truncate">
                  · AES-GCM 256 · {activeRoomPeers.length > 0 ? `P2P (${activeRoomPeers.length})` : 'Локально'}
                </span>
              </>
            ) : (
              <span className="text-sm font-medium text-[#8B95A5]">Выберите комнату</span>
            )}
          </div>

          {activeRoom && (
            <div className="flex items-center gap-1.5 shrink-0">
              {voiceRoomId === activeRoom.id ? (
                <button
                  type="button"
                  onClick={handleLeaveVoice}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#EF4444]/15 px-3 py-1.5 text-xs font-medium text-[#FCA5A5] hover:bg-[#EF4444]/25 transition-colors whitespace-nowrap shrink-0"
                >
                  <PhoneOff className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Завершить</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleJoinVoice(activeRoom)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#151A22] px-3 py-1.5 text-xs font-medium text-[#D5DCE6] hover:bg-[#1E2530] transition-colors whitespace-nowrap shrink-0"
                  title="Начать голосовой вызов (Opus 48 кГц)"
                >
                  <Headphones className="h-3.5 w-3.5 text-[#22C55E]" />
                  <span className="hidden sm:inline">Голос</span>
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  setInspectorTab((prev) => (prev === 'files' ? null : 'files'))
                }
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  inspectorTab === 'files'
                    ? 'bg-[#1F2735] text-white'
                    : 'text-[#8B95A5] hover:bg-white/[0.06] hover:text-white'
                }`}
                title="Файлы и IPFS"
              >
                <FolderOpen className="h-4 w-4" />
                <span className="hidden lg:inline">IPFS</span>
              </button>

              <button
                type="button"
                onClick={() => setInspectorTab((prev) => (prev === 'p2p' ? null : 'p2p'))}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  inspectorTab === 'p2p'
                    ? 'bg-[#1F2735] text-white'
                    : 'text-[#8B95A5] hover:bg-white/[0.06] hover:text-white'
                }`}
                title="P2P-соединение и защита"
              >
                <ShieldCheck className="h-4 w-4" />
                <span className="hidden lg:inline">P2P</span>
              </button>
            </div>
          )}
        </header>

        {/* Inline Voice Stage */}
        {activeRoom && (activeRoom.kind === 'voice' || voiceRoomId === activeRoom.id) && (
          <VoiceStage
            room={activeRoom}
            profile={profile}
            peers={activeRoomPeers}
            inVoice={voiceRoomId === activeRoom.id}
            muted={micMuted}
            deafened={deafened}
            localSpeaking={localSpeaking}
            localLevel={localLevel}
            pttActive={pttActive}
            audioSettings={settings.audio}
            audioStats={audioStats}
            errorMessage={voiceError}
            hostLimit={hostGuestLimit}
            sfuState={sfuState}
            onJoinVoice={() => void handleJoinVoice(activeRoom)}
            onLeaveVoice={handleLeaveVoice}
            onToggleMute={handleToggleMute}
            onToggleDeafen={handleToggleDeafen}
            onPttDown={startPtt}
            onPttUp={stopPtt}
            onPeerVolumeChange={(pid, vol) => engineRef.current?.setPeerVolume(pid, vol)}
            onOpenAudioSettings={() => setSettingsOpen('audio')}
          />
        )}

        {/* Messages area */}
        <div className="volna-scroll min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6 sm:py-4">
          {!activeRoom ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <p className="text-sm text-[#8B95A5]">Создайте группу, комнату или личный P2P-чат.</p>
              <button
                type="button"
                onClick={() => setCreateMode('room')}
                className="mt-3 rounded-lg bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2563EB]"
              >
                Создать комнату
              </button>
            </div>
          ) : messages.length === 0 ? (
            <div
              className={`mx-auto flex max-w-md flex-col items-center text-center ${
                activeRoom.kind === 'voice' ? 'pt-4 pb-2' : 'h-full justify-center'
              }`}
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#151A22] text-[#3B82F6]">
                {activeRoom.kind === 'voice' ? (
                  <Volume2 className="h-6 w-6" />
                ) : (
                  <Lock className="h-6 w-6" />
                )}
              </div>
              <h2 className="mt-3 text-base font-semibold text-[#E8EDF4]">
                {activeRoom.name}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#8B95A5]">
                {activeRoom.topic ||
                  'Сообщения в этой комнате шифруются локально ключом AES-GCM 256 и не покидают ваше устройство без прямого P2P-подключения.'}
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-4 rounded-lg border border-white/[0.1] bg-[#151A22] px-3 py-2 text-xs font-medium text-[#E8EDF4] hover:bg-[#1E2530]"
              >
                Отправить файл / IPFS
              </button>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-1">
              {messages.map((msg, idx) => {
                const prev = idx > 0 ? messages[idx - 1] : null;
                const grouped =
                  prev &&
                  prev.senderId === msg.senderId &&
                  !msg.system &&
                  !prev.system &&
                  msg.timestamp - prev.timestamp < 5 * 60 * 1000;
                const showCipher = revealedCipherId === msg.id;

                return (
                  <div
                    key={msg.id}
                    className={`group flex gap-3 rounded-lg px-2 py-1 hover:bg-white/[0.025] transition-colors ${
                      grouped ? '' : 'mt-3 pt-1.5'
                    }`}
                  >
                    <div className="w-9 shrink-0">
                      {!grouped && (
                        <div
                          className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-semibold text-white"
                          style={{ backgroundColor: msg.senderColor || '#3B82F6' }}
                        >
                          {getInitials(msg.senderName)}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      {!grouped && (
                        <div className="flex items-baseline gap-2">
                          <span className="text-sm font-semibold text-[#E8EDF4]">
                            {msg.senderName}
                          </span>
                          <span className="font-mono text-[11px] text-[#6E798B] tabular-nums">
                            {formatTime(msg.timestamp)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedCipherId((curr) => (curr === msg.id ? null : msg.id))
                            }
                            className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 text-[10px] text-[#6E798B] hover:text-[#93C5FD] transition-opacity"
                            title="Показать реальный шифртекст AES-GCM-256 в локальной базе"
                          >
                            <Lock className="h-3 w-3" />
                            <span>{showCipher ? 'Скрыть шифр' : 'Шифртекст'}</span>
                          </button>
                        </div>
                      )}

                      <p
                        className={`text-sm leading-relaxed whitespace-pre-wrap break-words ${
                          msg.decryptError
                            ? 'text-[#FCA5A5]'
                            : msg.system
                              ? 'text-[#A6B2C3]'
                              : 'text-[#DCE3EE]'
                        }`}
                      >
                        {msg.text}
                      </p>

                      {msg.file && (
                        <MessageAttachment
                          file={msg.file}
                          roomId={activeRoom.id}
                          ipfsSettings={settings.ipfs}
                          progress={fileProgress[msg.file.fileId]}
                        />
                      )}

                      {showCipher && (
                        <div className="mt-1.5 rounded-lg border border-[#22C55E]/25 bg-[#0B0E13] p-2.5 font-mono text-[10px] text-[#86EFAC] break-all">
                          <div className="text-[#6E798B] mb-1">
                            {msg.encrypted.algorithm} · IV: {msg.encrypted.iv} · Ключ: {msg.encrypted.keyFingerprint}
                          </div>
                          {msg.encrypted.ciphertext}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              <div ref={scrollEndRef} />
            </div>
          )}
        </div>

        {/* Toast */}
        {toast && (
          <div className="pointer-events-none fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-white/[0.12] bg-[#171D27] px-4 py-2 text-xs text-[#E8EDF4] shadow-xl">
            {toast}
          </div>
        )}

        {/* Composer */}
        {activeRoom && (
          <div className="shrink-0 border-t border-white/[0.06] px-2.5 py-2 sm:px-6 sm:py-3">
            <div className="mx-auto max-w-3xl">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-[#6E798B]">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="hidden sm:inline">Передача файлов:</span>
                  <button
                    type="button"
                    onClick={() => setUploadMode('p2p')}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
                      uploadMode === 'p2p'
                        ? 'bg-[#1D2532] text-[#E8EDF4]'
                        : 'hover:text-[#D1D8E2]'
                    }`}
                  >
                    <Lock className="h-3 w-3 text-[#22C55E]" />
                    <span>P2P E2EE</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setUploadMode('ipfs')}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
                      uploadMode === 'ipfs'
                        ? 'bg-[#1D2532] text-[#E8EDF4]'
                        : 'hover:text-[#D1D8E2]'
                    }`}
                  >
                    <Globe className="h-3 w-3 text-[#3B82F6]" />
                    <span>IPFS CIDv1</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {!confirmClearChat ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearChat(true)}
                      className="inline-flex items-center gap-1 hover:text-[#FCA5A5] transition-colors"
                      title="Очистить историю этой комнаты"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span className="hidden sm:inline">Очистить</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleClearCurrentChat()}
                        className="text-[#FCA5A5] hover:underline"
                      >
                        Очистить чат
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteCurrentRoom()}
                        className="text-[#EF4444] hover:underline"
                      >
                        Удалить комнату
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearChat(false)}
                        className="text-[#8B95A5] hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-end gap-2 rounded-xl border border-white/[0.08] bg-[#171C24] px-2.5 py-2 focus-within:border-[#3B82F6]/60 transition-colors">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#8B95A5] hover:bg-white/[0.06] hover:text-white transition-colors"
                  title="Прикрепить файл"
                >
                  <Paperclip className="h-4 w-4" />
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleSendFile(f);
                    e.target.value = '';
                  }}
                />

                <textarea
                  rows={1}
                  value={composerText}
                  onChange={(e) => setComposerText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void sendTextOrCidMessage(composerText);
                    }
                  }}
                  placeholder={`Сообщение в «${activeRoom.name}»…`}
                  className="max-h-32 flex-1 resize-none bg-transparent py-1.5 text-sm text-[#E8EDF4] placeholder:text-[#5E6877] focus:outline-none"
                />

                <button
                  type="button"
                  disabled={!composerText.trim()}
                  onClick={() => void sendTextOrCidMessage(composerText)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#3B82F6] text-white hover:bg-[#2563EB] disabled:opacity-35 disabled:hover:bg-[#3B82F6] transition-colors"
                  title="Отправить (Enter)"
                >
                  <Send className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Column 4: Optional Right Inspector */}
      {activeRoom && inspectorTab && (
        <div className="hidden lg:flex h-full">
          <Suspense fallback={null}>
          <RightInspector
            tab={inspectorTab}
            onTabChange={setInspectorTab}
            onClose={() => setInspectorTab(null)}
            room={activeRoom}
            profile={profile}
            peers={activeRoomPeers}
            messages={messages}
            signalingState={signalingState}
            ipfsSettings={settings.ipfs}
            signalServerUrl={settings.signalServerUrl}
            onCreateOffer={handleManualCreateOffer}
            onAcceptOffer={handleManualAcceptOffer}
            onApplyAnswer={handleManualApplyAnswer}
            onFetchIpfsCid={handleFetchIpfsCid}
          />
          </Suspense>
        </div>
      )}

      {/* Mobile Inspector Overlay */}
      {activeRoom && inspectorTab && (
        <div
          className="safe-overlay fixed inset-0 z-40 flex justify-end bg-black/60 lg:hidden"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setInspectorTab(null);
          }}
        >
          <Suspense fallback={null}>
          <RightInspector
            tab={inspectorTab}
            onTabChange={setInspectorTab}
            onClose={() => setInspectorTab(null)}
            room={activeRoom}
            profile={profile}
            peers={activeRoomPeers}
            messages={messages}
            signalingState={signalingState}
            ipfsSettings={settings.ipfs}
            signalServerUrl={settings.signalServerUrl}
            onCreateOffer={handleManualCreateOffer}
            onAcceptOffer={handleManualAcceptOffer}
            onApplyAnswer={handleManualApplyAnswer}
            onFetchIpfsCid={handleFetchIpfsCid}
          />
          </Suspense>
        </div>
      )}

      {/* Modals */}
      {settingsOpen && (
        <Suspense fallback={null}>
        <SettingsModal
          initialTab={settingsOpen}
          profile={profile}
          settings={settings}
          onClose={() => setSettingsOpen(null)}
          onSaveProfile={async (updated) => {
            await saveProfile(updated);
            setProfile(updated);
            engineRef.current?.updateProfile(updated);
          }}
          onSaveSettings={async (updated) => {
            await saveSettings(updated);
            setSettings(updated);
            engineRef.current?.updateSettings(updated);
          }}
          onDataWipedOrRestored={async () => {
            handleLeaveVoice();
            await bootstrap();
          }}
          device={device}
        />
        </Suspense>
      )}

      {createMode && (
        <Suspense fallback={null}>
        <CreateModal
          mode={createMode}
          groupName={activeGroup?.name}
          onClose={() => setCreateMode(null)}
          onCreateGroup={handleCreateGroup}
          onCreateRoom={handleCreateRoom}
          onCreateDm={handleCreateDm}
          onJoinByCode={handleJoinByCode}
          device={device}
          sfu={{ url: settings.sfu.url, maxPeers: settings.sfu.maxPeers }}
        />
        </Suspense>
      )}
    </div>
  );
}
