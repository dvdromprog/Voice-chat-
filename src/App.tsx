import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  Globe,
  Hash,
  Headphones,
  LayoutPanelLeft,
  HeadphoneOff,
  Lock,
  Menu,
  Mic,
  MicOff,
  Paperclip,
  PhoneOff,
  Radio,
  Plus,
  Send,
  Settings,
  Share2,
  ShieldCheck,
  Trash2,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import { AVATAR_COLORS, DEFAULT_SETTINGS } from './types/volna';
import type {
  AppSettings,
  AudioStats,
  ChatMessage,
  FileAttachmentMeta,
  GroupSpace,
  PeerPresence,
  Room,
  RoomKind,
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
import {
  clearRoomMessages,
  deleteRoom,
  ensureInitialWorkspace,
  getOrCreateProfile,
  loadMessagesForRoom,
  loadSettings,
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
import { VolnaP2PEngine } from './lib/p2p';
import { MAX_MESH_PEERS, MAX_ROOM_PEERS } from './lib/limits';
import { runAutoBackup } from './lib/backup';
import {
  buildInviteLink,
  inviteRoutePath,
  makeRoomCode,
  parseInviteLocation,
  shareInvite,
} from './lib/invite';
import { useViewport } from './lib/viewport';
import { applyTheme, watchSystemTheme } from './lib/theme';
import { brandLogo } from './lib/brand';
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
  const [navOpen, setNavOpen] = useState(false);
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

  const engineRef = useRef<VolnaP2PEngine | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const levelMonitorRef = useRef<StreamLevelMonitor | null>(null);
  const vadRafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const activeRoomRef = useRef<Room | null>(null);
  const roomsRef = useRef<Room[]>([]);
  const settingsRef = useRef<AppSettings>(settings);
  const profileRef = useRef<UserProfile | null>(null);

  roomsRef.current = rooms;
  settingsRef.current = settings;
  profileRef.current = profile;

  const theme = settings.appearance.theme;
  useEffect(() => {
    applyTheme(theme);
    return watchSystemTheme(theme, () => {});
  }, [theme]);

  const showToast = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => {
      setToast((prev) => (prev === text ? null : prev));
    }, 3200);
  }, []);

  const viewport = useViewport();
  // The drawer and the inspector sheet only exist below the desktop breakpoint.
  useEffect(() => {
    if (viewport.isDesktop) setNavOpen(false);
  }, [viewport.isDesktop]);

  const signalServerUrl = settings.signalServerUrl;

  const handleShareInvite = useCallback(
    async (room: Room) => {
      const link = buildInviteLink(room.signalCode, room.kind, signalServerUrl);
      const result = await shareInvite(link, room.signalCode, room.name);
      if (result === 'copied') {
        showToast(link ? 'Ссылка-приглашение скопирована' : 'Код приглашения скопирован');
      } else if (result === 'failed') {
        showToast('Не удалось открыть «Поделиться»');
      }
    },
    [signalServerUrl, showToast]
  );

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

  // Initialize WebRTC P2P Engine once profile is ready
  useEffect(() => {
    if (!ready || !profile) return;
    if (engineRef.current) return;

    const engine = new VolnaP2PEngine(profile, settingsRef.current, {
      onPeersChanged: (signalCode, peers) => {
        setPeersByCode((prev) => ({ ...prev, [signalCode]: peers }));
      },
      onMessageReceived: (signalCode, packet) => {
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
      onSyncRequested: (_signalCode, _fromPeerId) => {
        // Lightweight presence sync only; history stays on each participant's disk
      },
      onHistoryRequested: (signalCode, fromPeerId) => {
        const targetRoom = roomsRef.current.find((r) => r.signalCode === signalCode);
        if (!targetRoom) return;
        void loadMessagesForRoom(targetRoom.id, 200).then((stored) => {
          engineRef.current?.sendHistory(
            signalCode,
            fromPeerId,
            stored.map((m) => ({
              kind: 'msg' as const,
              id: m.id,
              roomSignalCode: signalCode,
              roomId: m.roomId,
              senderId: m.senderId,
              senderName: m.senderName,
              senderColor: m.senderColor,
              senderFingerprint: m.senderFingerprint ?? '',
              timestamp: m.timestamp,
              encrypted: m.encrypted,
              file: m.file,
              system: m.system,
            }))
          );
        });
      },
      onHistoryReceived: (signalCode, incoming) => {
        const targetRoom = roomsRef.current.find((r) => r.signalCode === signalCode);
        if (!targetRoom) return;
        void (async () => {
          for (const packet of incoming) {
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
              system: packet.system,
            };
            await saveMessage(record);
            if (activeRoomRef.current?.id !== targetRoom.id) continue;
            const decoded = await decryptRecord(record, targetRoom);
            setMessages((prev) => {
              if (prev.some((m) => m.id === decoded.id)) return prev;
              return [...prev, decoded].sort((a, b) => a.timestamp - b.timestamp);
            });
          }
        })();
      },
      onHostDiscovered: (signalCode, hostPeerId) => {
        const targetRoom = roomsRef.current.find((r) => r.signalCode === signalCode);
        if (!targetRoom || (targetRoom.hostMode && targetRoom.hostPeerId === hostPeerId)) return;
        const updated: Room = { ...targetRoom, hostMode: true, hostPeerId };
        void saveRoom(updated);
        setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      },
      onRoomCapacity: (_signalCode, peers, capacity) => {
        showToast(`Комната заполнена: ${peers}/${capacity} участников.`);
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
  }, [ready, profile, decryptRecord, showToast]);

  // Keep P2P engine subscribed to all rooms whenever rooms list updates
  useEffect(() => {
    engineRef.current?.syncRoomSubscriptions(rooms);
  }, [rooms]);

  // Automatic snapshots into the file the user granted once in settings
  useEffect(() => {
    if (!ready || !settings.backup.autoEnabled) return;
    const minutes = Math.max(5, settings.backup.intervalMinutes || 60);
    const intervalMs = minutes * 60_000;
    let cancelled = false;

    const snapshot = async () => {
      const fileName = await runAutoBackup();
      if (cancelled || !fileName) return;
      setSettings((prev) => {
        const next: AppSettings = {
          ...prev,
          backup: { ...prev.backup, fileName, lastSavedAt: Date.now() },
        };
        void saveSettings(next);
        return next;
      });
    };

    const staleBy = Date.now() - (settings.backup.lastSavedAt || 0);
    if (staleBy >= intervalMs) void snapshot();
    const timer = window.setInterval(() => void snapshot(), intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [ready, settings.backup.autoEnabled, settings.backup.intervalMinutes]);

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

  const handleLeaveVoice = useCallback(() => {
    stopLocalAudioLoop();
    engineRef.current?.leaveVoice();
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
        await engineRef.current?.joinVoice(room.signalCode, stream);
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
    [micMuted, stopLocalAudioLoop]
  );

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
      if (micMuted) return;
      setPttActive(true);
      setLocalSpeaking(true);
      localStreamRef.current?.getAudioTracks().forEach((t) => {
        t.enabled = true;
      });
      engineRef.current?.setLocalVoiceFlags({ speaking: true });
    };

    const onUp = (e: KeyboardEvent) => {
      if (e.code !== keyCode) return;
      setPttActive(false);
      setLocalSpeaking(false);
      localStreamRef.current?.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
      engineRef.current?.setLocalVoiceFlags({ speaking: false });
    };

    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    };
  }, [voiceRoomId, settings.audio.inputMode, settings.audio.pttKey, micMuted]);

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
    engineRef.current?.sendEncryptedMessage(activeRoom.signalCode, {
      id: record.id,
      roomSignalCode: activeRoom.signalCode,
      roomId: activeRoom.id,
      senderId: record.senderId,
      senderName: record.senderName,
      senderColor: record.senderColor,
      senderFingerprint: profile.fingerprint,
      timestamp: record.timestamp,
      encrypted: record.encrypted,
    });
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
    engineRef.current?.sendEncryptedMessage(activeRoom.signalCode, {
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
    });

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

    const signalCode = makeRoomCode();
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

  const handleCreateRoom = async (name: string, kind: RoomKind, topic: string, hostMode = false) => {
    if (!activeGroup) return;
    const signalCode = makeRoomCode();
    const keys = await deriveRoomKeyFromSignalCode(signalCode);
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
      hostMode: hostMode ? true : undefined,
    };
    await saveRoom(room);
    if (room.hostMode) {
      engineRef.current?.setRoomHostMode(signalCode, true);
    }
    setRooms((prev) => [...prev, room]);
    setActiveRoomId(room.id);
    setSidebarView('rooms');
  };

  const handleCreateDm = async (name: string, customSignalCode?: string) => {
    const signalCode = customSignalCode || makeRoomCode();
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

  const handleJoinByCode = async (name: string, signalCode: string, kind: RoomKind) => {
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
      name,
      topic: `P2P-комната · ${signalCode}`,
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
    setSidebarView('rooms');
    setActiveRoomId(room.id);
    showToast(`Подключена P2P-комната: ${signalCode}`);
  };

  // Auto-join from an invite link (/j/CODE, /v/CODE or legacy #join=CODE)
  useEffect(() => {
    if (!ready) return;
    const invite = parseInviteLocation();
    if (!invite) return;
    void handleJoinByCode(invite.code, invite.code, invite.kind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // Mirror the open room into the address bar: the URL stays a shareable invite
  // and a reload returns to the same room instead of the default one.
  useEffect(() => {
    if (!ready || !activeRoom) return;
    const route = inviteRoutePath(activeRoom.signalCode, activeRoom.kind);
    if (window.location.hash === route.slice(1)) return;
    try {
      history.replaceState(null, '', route);
    } catch {
      // file:// or sandboxed contexts may forbid history updates
    }
  }, [ready, activeRoom]);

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
      <div className="app-shell flex w-screen items-center justify-center bg-canvas px-6 text-center text-sm text-ink-muted">
        Загрузка локального хранилища и ключей шифрования…
      </div>
    );
  }

  return (
    <div
      className="app-shell flex w-screen overflow-hidden bg-canvas text-ink"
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
      {navOpen && (
        <div
          className="fixed inset-0 z-30 bg-scrim md:hidden"
          onClick={() => setNavOpen(false)}
        />
      )}

      {/* Left Rail + Sidebar */}
      <div
        className={`safe-top fixed inset-y-0 left-0 z-40 flex h-full max-w-[88vw] transition-transform duration-200 md:static md:max-w-none md:translate-x-0 ${
          navOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'
        }`}
      >
        {/* Column 1: Group Rail */}
        <nav className="gs-glass flex h-full w-[60px] shrink-0 flex-col items-center border-r border-line bg-rail py-3 gap-2.5">
          {/* GS Brand Mark */}
          <button
            type="button"
            onClick={() => {
              setSidebarView('rooms');
              if (groups[0]) setActiveGroupId(groups[0].id);
            }}
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-elevated text-accent hover:bg-elevated-strong transition-colors"
            title="Gamers Speak — приватный P2P-голос и чат"
          >
            <img
              src={import.meta.env.BASE_URL + brandLogo.dark}
              alt="GS"
              className="gs-logo-on-dark h-7 w-7"
            />
            <img
              src={import.meta.env.BASE_URL + brandLogo.light}
              alt="GS"
              className="gs-logo-on-light h-7 w-7"
            />
          </button>

          <div className="h-px w-7 bg-elevated-strong" />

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
                  className={`flex h-10 w-10 shrink-0 items-center justify-center text-xs font-bold text-ink-strong transition-all ${
                    active ? 'rounded-xl ring-2 ring-ink-strong/80' : 'rounded-2xl opacity-75 hover:opacity-100 hover:rounded-xl'
                  }`}
                  style={{ backgroundColor: g.color }}
                  title={g.name}
                >
                  {getInitials(g.name)}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen('audio')}
            className="hidden h-10 w-10 items-center justify-center rounded-xl text-ink-muted hover:bg-elevated hover:text-ink-strong transition-colors md:flex"
            title="Настройки"
          >
            <Settings className="h-4 w-4" />
          </button>
        </nav>

        {/* Column 2: Rooms / Private P2P Chats */}
        <aside className="gs-glass flex h-full w-[min(68vw,15rem)] shrink-0 flex-col border-r border-line bg-sidebar md:w-60">
          {/* Header */}
          <div className="flex h-[52px] items-center justify-between border-b border-line px-3.5">
            <h1 className="truncate text-sm font-semibold text-ink">
              {sidebarView === 'dms' ? 'Личные P2P' : activeGroup?.name || 'Gamers Speak'}
            </h1>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setCreateMode(sidebarView === 'dms' ? 'dm' : 'room')}
                className="tap-target flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-elevated hover:text-ink-strong transition-colors"
                title={sidebarView === 'dms' ? 'Новый личный P2P-чат' : 'Создать комнату'}
              >
                <Plus className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setNavOpen(false)}
                className="tap-target flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-elevated hover:text-ink-strong transition-colors md:hidden"
                title="Закрыть меню"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Segmented switcher */}
          <div className="px-2.5 pt-2.5 pb-1">
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-rail p-0.5">
              <button
                type="button"
                onClick={() => setSidebarView('rooms')}
                className={`rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  sidebarView === 'rooms'
                    ? 'bg-surface-hover text-ink'
                    : 'text-ink-muted hover:text-ink-strong'
                }`}
              >
                Комнаты
              </button>
              <button
                type="button"
                onClick={() => setSidebarView('dms')}
                className={`rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  sidebarView === 'dms'
                    ? 'bg-surface-hover text-ink'
                    : 'text-ink-muted hover:text-ink-strong'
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
                          setNavOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                          active
                            ? 'bg-surface-hover text-ink font-medium'
                            : 'text-ink-muted hover:bg-elevated hover:text-ink'
                        }`}
                      >
                        <Hash className="h-4 w-4 shrink-0 opacity-70" />
                        <span className="truncate flex-1">{r.name}</span>
                        {r.unreadCount > 0 && (
                          <span className="font-mono text-[11px] font-semibold text-accent tabular-nums">
                            {r.unreadCount}
                          </span>
                        )}
                        {peerCount > 0 && r.unreadCount === 0 && (
                          <span className="font-mono text-[11px] text-live tabular-nums">
                            +{peerCount}
                          </span>
                        )}
                      </button>
                    );
                  })}

                {groupRooms.some((r) => r.kind === 'voice') && (
                  <div className="px-2.5 pt-4 pb-1 text-[11px] font-medium text-ink-subtle">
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
                          setNavOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                          active
                            ? 'bg-surface-hover text-ink font-medium'
                            : 'text-ink-muted hover:bg-elevated hover:text-ink'
                        }`}
                      >
                        <Volume2
                          className={`h-4 w-4 shrink-0 ${
                            isHere ? 'text-live' : 'opacity-70'
                          }`}
                        />
                        <span className="truncate flex-1">{r.name}</span>
                        {(isHere || peerCount > 0) && (
                          <span className="font-mono text-[11px] text-live tabular-nums">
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
                    className="flex w-full items-center gap-2 rounded-lg border border-dashed border-white/[0.1] px-2.5 py-2 text-xs text-ink-muted hover:border-accent/60 hover:text-ink transition-colors"
                  >
                    <UserPlus className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Войти по ссылке</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                {dmRooms.length === 0 ? (
                  <div className="px-2.5 py-6 text-center text-xs text-ink-muted">
                    <p>Личных P2P-чатов пока нет.</p>
                    <button
                      type="button"
                      onClick={() => setCreateMode('dm')}
                      className="mt-3 rounded-lg bg-surface-hover px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-active transition-colors"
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
                          setNavOpen(false);
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          active
                            ? 'bg-surface-hover text-ink'
                            : 'text-ink-muted hover:bg-elevated hover:text-ink'
                        }`}
                      >
                        <div
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-ink-strong"
                          style={{ backgroundColor: r.peerColor || '#3B82F6' }}
                        >
                          {getInitials(r.name)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">{r.name}</div>
                          <div className="text-[11px] text-ink-subtle">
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
            <div className="border-t border-line bg-live/10 px-3 py-2.5">
              <button
                type="button"
                onClick={() => setActiveRoomId(voiceRoom.id)}
                className="flex w-full min-w-0 items-center gap-2 text-left"
                title="Перейти в голосовую комнату"
              >
                <Radio className="h-3.5 w-3.5 shrink-0 text-live" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-live truncate">Голос активен</div>
                  <div className="text-[11px] text-ink-muted truncate font-mono tabular-nums">
                    {voiceRoom.name}
                    {audioStats?.rttMs !== null && audioStats?.rttMs !== undefined
                      ? ` · ${audioStats.rttMs} мс`
                      : ''}
                  </div>
                </div>
              </button>
            </div>
          )}

          {/* Local User Profile Footer */}
          <div className="flex items-center gap-2 border-t border-line bg-rail px-2.5 py-2.5">
            <button
              type="button"
              onClick={() => setSettingsOpen('profile')}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg p-1 text-left hover:bg-elevated transition-colors"
            >
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-ink-strong"
                style={{ backgroundColor: profile.avatarColor }}
              >
                {getInitials(profile.name)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-ink">
                  {profile.name}
                </div>
                <div className="truncate font-mono text-[10px] text-ink-subtle">
                  {profile.fingerprint.slice(0, 9)}
                </div>
              </div>
            </button>
          </div>
        </aside>
      </div>

      {/* Column 3: Main Workspace */}
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-canvas pb-14 md:pb-0">
        {/* Drop Overlay */}
        {dragActive && (
          <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-rail/85 backdrop-blur-sm">
            <div className="text-center">
              <Paperclip className="mx-auto h-8 w-8 text-accent" />
              <div className="mt-2 text-sm font-semibold text-ink">
                Отпустите файл для отправки ({uploadMode === 'ipfs' ? 'IPFS' : 'P2P E2EE'})
              </div>
            </div>
          </div>
        )}

        {/* Top Bar (slim 52px) */}
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-line px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setNavOpen(true)}
              className="tap-target -ml-1 flex h-9 w-9 items-center justify-center rounded-lg text-ink-muted hover:bg-elevated md:hidden"
              title="Меню"
            >
              <Menu className="h-4 w-4" />
            </button>

            {activeRoom ? (
              <>
                {activeRoom.kind === 'voice' ? (
                  <Volume2 className="h-4 w-4 shrink-0 text-live" />
                ) : activeRoom.kind === 'dm' ? (
                  <Lock className="h-4 w-4 shrink-0 text-live" />
                ) : (
                  <Hash className="h-4 w-4 shrink-0 text-ink-muted" />
                )}
                <span className="truncate text-sm font-semibold text-ink">
                  {activeRoom.name}
                </span>
                <span className="hidden truncate text-xs text-ink-subtle lg:inline">
                  · AES-GCM 256 ·{' '}
                  {activeRoomPeers.length > 0
                    ? `P2P (${activeRoomPeers.length}/${activeRoom.hostMode ? MAX_ROOM_PEERS : MAX_MESH_PEERS})`
                    : activeRoom.hostMode
                      ? 'Хост · ждём участников'
                      : 'Локально'}
                </span>
              </>
            ) : (
              <span className="text-sm font-medium text-ink-muted">Выберите комнату</span>
            )}
          </div>

          {activeRoom && (
            <div className="flex items-center gap-1.5 shrink-0">
              {voiceRoomId === activeRoom.id ? (
                <>
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    className={`tap-target flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors ${
                      micMuted
                        ? 'bg-danger/20 text-danger-soft hover:bg-danger/30'
                        : 'text-ink-muted hover:bg-elevated hover:text-ink-strong'
                    }`}
                    title={micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
                    aria-pressed={micMuted}
                  >
                    {micMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleDeafen}
                    className={`tap-target flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors ${
                      deafened
                        ? 'bg-danger/20 text-danger-soft hover:bg-danger/30'
                        : 'text-ink-muted hover:bg-elevated hover:text-ink-strong'
                    }`}
                    title={deafened ? 'Включить звук' : 'Выключить звук'}
                    aria-pressed={deafened}
                  >
                    {deafened ? (
                      <HeadphoneOff className="h-4 w-4" />
                    ) : (
                      <Headphones className="h-4 w-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleLeaveVoice}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-danger/15 px-2.5 py-1.5 text-xs font-medium text-danger-soft hover:bg-danger/25 transition-colors whitespace-nowrap shrink-0"
                    title="Отключиться от голоса"
                  >
                    <PhoneOff className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Завершить</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleJoinVoice(activeRoom)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover transition-colors whitespace-nowrap shrink-0"
                  title="Войти в голосовую комнату (Opus 48 кГц)"
                >
                  <Headphones className="h-3.5 w-3.5 text-live" />
                  <span className="hidden sm:inline">Голос</span>
                </button>
              )}

              <div className="hidden items-center gap-1.5 md:flex">
                <button
                  type="button"
                  onClick={() => setInspectorTab((prev) => (prev === 'files' ? null : 'files'))}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    inspectorTab === 'files'
                      ? 'bg-surface-hover text-ink-strong'
                      : 'text-ink-muted hover:bg-elevated hover:text-ink-strong'
                  }`}
                  title="Файлы и IPFS"
                  aria-pressed={inspectorTab === 'files'}
                >
                  <FolderOpen className="h-4 w-4" />
                  <span className="hidden lg:inline">Файлы</span>
                </button>

                <button
                  type="button"
                  onClick={() => setInspectorTab((prev) => (prev === 'p2p' ? null : 'p2p'))}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    inspectorTab === 'p2p'
                      ? 'bg-surface-hover text-ink-strong'
                      : 'text-ink-muted hover:bg-elevated hover:text-ink-strong'
                  }`}
                  title="P2P-соединение и защита"
                  aria-pressed={inspectorTab === 'p2p'}
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span className="hidden lg:inline">P2P</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => void handleShareInvite(activeRoom)}
                className="tap-target inline-flex items-center gap-1.5 rounded-lg bg-accent/15 px-2.5 py-1.5 text-xs font-medium text-accent-soft hover:bg-accent/25 transition-colors whitespace-nowrap shrink-0"
                title="Поделиться ссылкой-приглашением"
              >
                <Share2 className="h-4 w-4" />
                <span className="hidden lg:inline">Пригласить</span>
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
            onPeerVolumeChange={(pid, vol) => engineRef.current?.setPeerVolume(pid, vol)}
            onOpenAudioSettings={() => setSettingsOpen('audio')}
          />
        )}

        {/* Messages area */}
        <div className="volna-scroll min-h-0 flex-1 overflow-y-auto px-3 sm:px-6 py-4">
          {!activeRoom ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <p className="text-sm text-ink-muted">Создайте группу, комнату или личный P2P-чат.</p>
              <button
                type="button"
                onClick={() => setCreateMode('room')}
                className="mt-3 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover"
              >
                Создать комнату
              </button>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center max-w-md mx-auto text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-surface text-accent">
                {activeRoom.kind === 'voice' ? (
                  <Volume2 className="h-6 w-6" />
                ) : (
                  <Lock className="h-6 w-6" />
                )}
              </div>
              <h2 className="mt-3 text-base font-semibold text-ink">
                {activeRoom.name}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                {activeRoom.topic ||
                  'Сообщения в этой комнате шифруются локально ключом AES-GCM 256 и не покидают ваше устройство без прямого P2P-подключения.'}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleShareInvite(activeRoom)}
                  className="rounded-lg border border-white/[0.1] bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  Пригласить по ссылке
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-lg border border-white/[0.1] bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  Отправить файл / IPFS
                </button>
              </div>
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
                    className={`group flex gap-3 rounded-lg px-2 py-1 hover:bg-elevated transition-colors ${
                      grouped ? '' : 'mt-3 pt-1.5'
                    }`}
                  >
                    <div className="w-9 shrink-0">
                      {!grouped && (
                        <div
                          className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-semibold text-ink-strong"
                          style={{ backgroundColor: msg.senderColor || '#3B82F6' }}
                        >
                          {getInitials(msg.senderName)}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      {!grouped && (
                        <div className="flex items-baseline gap-2">
                          <span className="text-sm font-semibold text-ink">
                            {msg.senderName}
                          </span>
                          <span className="font-mono text-[11px] text-ink-subtle tabular-nums">
                            {formatTime(msg.timestamp)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedCipherId((curr) => (curr === msg.id ? null : msg.id))
                            }
                            className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 text-[10px] text-ink-subtle hover:text-accent-soft transition-opacity"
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
                            ? 'text-danger-soft'
                            : msg.system
                              ? 'text-ink-muted'
                              : 'text-ink'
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
                        <div className="mt-1.5 rounded-lg border border-live/25 bg-rail p-2.5 font-mono text-[10px] text-live-soft break-all">
                          <div className="text-ink-subtle mb-1">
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
          <div className="pointer-events-none fixed bottom-24 left-1/2 z-50 -translate-x-1/2 max-w-[calc(100vw-2rem)] rounded-xl border border-line-strong bg-surface px-4 py-2 text-center text-xs text-ink shadow-xl md:bottom-20">
            {toast}
          </div>
        )}

        {/* Composer */}
        {activeRoom && (
          <div className="safe-bottom shrink-0 border-t border-line px-3 sm:px-6 py-2.5 sm:py-3">
            <div className="mx-auto max-w-3xl">
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-ink-subtle">
                <div className="flex items-center gap-2">
                  <span>Передача файлов:</span>
                  <button
                    type="button"
                    onClick={() => setUploadMode('p2p')}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
                      uploadMode === 'p2p'
                        ? 'bg-surface-hover text-ink'
                        : 'hover:text-ink'
                    }`}
                  >
                    <Lock className="h-3 w-3 text-live" />
                    <span>P2P E2EE</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setUploadMode('ipfs')}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
                      uploadMode === 'ipfs'
                        ? 'bg-surface-hover text-ink'
                        : 'hover:text-ink'
                    }`}
                  >
                    <Globe className="h-3 w-3 text-accent" />
                    <span>IPFS CIDv1</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {!confirmClearChat ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearChat(true)}
                      className="inline-flex items-center gap-1 hover:text-danger-soft transition-colors"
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
                        className="text-danger-soft hover:underline"
                      >
                        Очистить чат
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteCurrentRoom()}
                        className="text-danger hover:underline"
                      >
                        Удалить комнату
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearChat(false)}
                        className="text-ink-muted hover:text-ink-strong"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-end gap-2 rounded-xl border border-line bg-surface px-2.5 py-2 focus-within:border-accent/60 transition-colors">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-muted hover:bg-elevated hover:text-ink-strong transition-colors"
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
                  className="max-h-32 flex-1 resize-none bg-transparent py-1.5 text-base leading-snug text-ink placeholder:text-ink-subtle focus:outline-none sm:text-sm"
                />

                <button
                  type="button"
                  disabled={!composerText.trim()}
                  onClick={() => void sendTextOrCidMessage(composerText)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent text-white hover:bg-accent-hover disabled:opacity-35 disabled:hover:bg-accent transition-colors"
                  title="Отправить (Enter)"
                >
                  <Send className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Bottom navigation — navigation only; room actions stay in the header */}
        <nav className="safe-bottom absolute inset-x-0 bottom-0 z-20 flex items-stretch border-t border-line bg-rail/95 backdrop-blur md:hidden">
          {[
            {
              key: 'rooms',
              label: 'Комнаты',
              icon: Hash,
              active: navOpen,
              onClick: () => setNavOpen(true),
            },
            {
              key: 'panel',
              label: 'Панель',
              icon: LayoutPanelLeft,
              active: inspectorTab !== null,
              onClick: () => setInspectorTab((prev) => (prev ? null : 'p2p')),
            },
            {
              key: 'settings',
              label: 'Настройки',
              icon: Settings,
              active: settingsOpen !== null,
              onClick: () => setSettingsOpen('audio'),
            },
          ].map(({ key, label, icon: Icon, active, onClick }) => (
            <button
              key={key}
              type="button"
              onClick={onClick}
              className={`flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                active ? 'text-accent-soft' : 'text-ink-muted'
              }`}
            >
              <Icon className="h-[18px] w-[18px]" />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      </main>

      {/* Column 4: Optional Right Inspector */}
      {activeRoom && inspectorTab && (
        <div className="hidden xl:flex h-full">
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
          className="fixed inset-0 z-40 flex justify-end bg-scrim xl:hidden"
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
        />
        </Suspense>
      )}
    </div>
  );
}
