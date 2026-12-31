export type RoomKind = 'text' | 'voice' | 'dm';

export type SignalingMode = 'local' | 'ws' | 'manual';

export type AudioPreset = 'low' | 'voice' | 'studio' | 'music';

export type VoiceInputMode = 'vad' | 'ptt';

// The host device decodes every guest and encodes one personal mix per guest,
// so its CPU (not the network) sets the ceiling. The real per-device limit is
// computed in src/lib/device.ts and never exceeds this hard cap.
export const HOST_MAX_GUESTS = 10;

export type RoomTransport = 'p2p' | 'sfu';

export interface UserProfile {
  peerId: string;
  name: string;
  avatarColor: string;
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
  fingerprint: string;
  createdAt: number;
}

export interface GroupSpace {
  id: string;
  name: string;
  color: string;
  inviteCode: string; // Short code for optional stateless WS / BroadcastChannel signaling
  createdAt: number;
}

export interface Room {
  id: string;
  groupId: string; // 'dm' for private P2P chats
  name: string;
  topic?: string;
  kind: RoomKind;
  signalCode: string; // Ephemeral room signaling code
  aesKeyJwk: JsonWebKey; // Local/shared AES-GCM-256 key
  keyFingerprint: string; // Short SHA-256 of the room key
  peerPublicKeyJwk?: JsonWebKey; // For DM ECDH verification
  peerFingerprint?: string;
  peerId?: string;
  peerName?: string;
  peerColor?: string;
  createdAt: number;
  lastActivityAt: number;
  unreadCount: number;
  hostMode?: boolean;
  hostPeerId?: string;
  transport?: RoomTransport; // 'p2p' (host/mesh) or 'sfu' (own VPS server)
  sfuUrl?: string; // Origin of the SFU server this room lives on
  sfuToken?: string; // Room ticket (rt_…) — shareable, valid only for this room
  maxPeers?: number; // Limit advertised by the SFU server
}

export interface EncryptedBlob {
  iv: string; // Base64 96-bit IV
  ciphertext: string; // Base64 AES-GCM ciphertext + auth tag
  algorithm: 'AES-GCM-256';
  keyFingerprint: string;
}

export interface FileAttachmentMeta {
  fileId: string;
  name: string;
  size: number;
  mimeType: string;
  cid: string; // Real IPFS CIDv1 (bafkrei...)
  transferMode: 'p2p' | 'ipfs' | 'local';
  ipfsPinned?: boolean;
  gatewayUrl?: string;
  encrypted?: boolean;
  transferProgress?: number; // 0-100 transient state
}

// Stored inside IndexedDB (message text is ALWAYS encrypted)
export interface StoredMessageRecord {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  senderFingerprint?: string;
  timestamp: number;
  encrypted: EncryptedBlob;
  file?: FileAttachmentMeta;
  system?: boolean;
  editedAt?: number;
}

// Decrypted in-memory view rendered by React
export interface ChatMessage extends StoredMessageRecord {
  text: string;
  decryptError?: boolean;
}

export interface PeerPresence {
  peerId: string;
  name: string;
  avatarColor: string;
  fingerprint?: string;
  publicKeyJwk?: JsonWebKey;
  connectedAt: number;
  connectionState: RTCPeerConnectionState | 'broadcast' | 'connecting';
  transport: 'webrtc' | 'signaling';
  inVoice?: boolean;
  speaking?: boolean;
  muted?: boolean;
  volume?: number; // 0..2
  virtual?: boolean; // relayed via host, no direct PC
}

export interface AudioStats {
  rttMs: number | null;
  jitterMs: number | null;
  packetLossPct: number | null;
  bitrateKbps: number | null;
  codec: string;
  sampleRate: number;
}

export interface AudioSettings {
  preset: AudioPreset;
  inputMode: VoiceInputMode;
  pttKey: string; // e.g. 'Space', 'KeyV'
  vadThresholdDb: number; // -60 to -10
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  dtx: boolean; // Discontinuous transmission (saves CPU/bandwidth in silence)
  fec: boolean; // In-band Forward Error Correction
  inputDeviceId: string;
  outputDeviceId: string;
}

export interface IpfsSettings {
  gatewayUrl: string; // e.g. https://dweb.link/ipfs/
  kuboApiUrl: string; // Optional local IPFS daemon RPC e.g. http://127.0.0.1:5001
  autoPinToKubo: boolean;
  preferIpfsOverThresholdBytes: number; // Files larger than this suggest IPFS
}

export interface SfuSettings {
  url: string; // e.g. https://sfu.example.com — empty = feature not configured
  token: string; // Shared secret of the SFU server (stored only on this device)
  maxPeers: number; // Last limit reported by /health
  autoUseForVoice: boolean; // Prefer SFU for new voice rooms when configured
}

export type BackupUnit = 'hours' | 'days' | 'weeks';

export interface BackupScope {
  profile: boolean; // Профиль и ключи шифрования
  settings: boolean; // Настройки приложения
  groups: boolean; // Группы
  rooms: boolean; // Комнаты и чаты
  messages: boolean; // Сообщения
  files: boolean; // Файлы кэша
}

export interface BackupSettings {
  autoEnabled: boolean;
  scope: BackupScope;
  interval: number; // Сколько единиц между копиями (1..999)
  unit: BackupUnit; // Часы, дни или недели — выбирает пользователь
  keep: number; // Сколько копий хранить в локальной памяти
  lastSavedAt: number; // Метка последнего автосохранения, 0 — ещё не было
}

export interface UpdateSettings {
  autoCheck: boolean;
  githubToken: string; // Optional PAT for private-repo release checks; stored only on this device
}

export type BrandLogoId = 'neon-tube' | 'glitch' | 'circuit';

export interface AppSettings {
  logo: BrandLogoId;
  audio: AudioSettings;
  ipfs: IpfsSettings;
  useSignalingRelay: boolean;
  iceServers: string[];
  signalServerUrl: string; // Empty = same origin (web); native apps need an explicit wss:// address
  sfu: SfuSettings;
  backup: BackupSettings;
  updates: UpdateSettings;
}

export interface ManualOfferPayload {
  v: 1;
  type: 'offer' | 'answer';
  sdp: string;
  peerId: string;
  name: string;
  avatarColor: string;
  publicKeyJwk: JsonWebKey;
  fingerprint: string;
  roomName?: string;
  signalCode?: string;
  roomKeyJwk?: JsonWebKey;
  hostMode?: boolean;
}

export const AVATAR_COLORS = [
  '#3B82F6',
  '#10B981',
  '#F59E0B',
  '#EC4899',
  '#8B5CF6',
  '#06B6D4',
  '#EF4444',
  '#14B8A6',
];

export const AUDIO_PRESETS: Record<
  AudioPreset,
  {
    label: string;
    description: string;
    bitrate: number;
    stereo: 0 | 1;
    minptime: number;
    maxplaybackrate: number;
  }
> = {
  low: {
    label: 'Эконом (24 кбит/с)',
    description: 'Минимум трафика и памяти, чёткая речь',
    bitrate: 24000,
    stereo: 0,
    minptime: 20,
    maxplaybackrate: 24000,
  },
  voice: {
    label: 'Голос HD (64 кбит/с)',
    description: 'Минимальная задержка 10 мс, оптимально для звонков',
    bitrate: 64000,
    stereo: 0,
    minptime: 10,
    maxplaybackrate: 48000,
  },
  studio: {
    label: 'Студия (128 кбит/с)',
    description: 'Полный диапазон 48 кГц, стерео, чистый вокал',
    bitrate: 128000,
    stereo: 1,
    minptime: 10,
    maxplaybackrate: 48000,
  },
  music: {
    label: 'Музыка (192 кбит/с)',
    description: 'Максимальная детализация, стерео 48 кГц',
    bitrate: 192000,
    stereo: 1,
    minptime: 10,
    maxplaybackrate: 48000,
  },
};

export const DEFAULT_IPFS_GATEWAYS = [
  'https://dweb.link/ipfs/',
  'https://ipfs.io/ipfs/',
  'https://w3s.link/ipfs/',
  'https://gateway.pinata.cloud/ipfs/',
];

export const DEFAULT_SETTINGS: AppSettings = {
  logo: 'neon-tube',
  audio: {
    preset: 'voice',
    inputMode: 'vad',
    pttKey: 'Space',
    vadThresholdDb: -42,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    dtx: true,
    fec: true,
    inputDeviceId: '',
    outputDeviceId: '',
  },
  ipfs: {
    gatewayUrl: 'https://dweb.link/ipfs/',
    kuboApiUrl: 'http://127.0.0.1:5001',
    autoPinToKubo: false,
    preferIpfsOverThresholdBytes: 5 * 1024 * 1024, // 5 MB
  },
  useSignalingRelay: true,
  iceServers: [
    'stun:stun.l.google.com:19302',
    'stun:stun1.l.google.com:19302',
    'stun:stun.cloudflare.com:3478',
    // port 443 gets through firewalls that block everything else
    'stun:stun.cloudflare.com:443',
  ],
  signalServerUrl: '',
  sfu: {
    url: '',
    token: '',
    maxPeers: 0,
    autoUseForVoice: true,
  },
  backup: {
    autoEnabled: true,
    scope: {
      profile: true,
      settings: true,
      groups: true,
      rooms: true,
      messages: true,
      files: true,
    },
    interval: 1,
    unit: 'days',
    keep: 7,
    lastSavedAt: 0,
  },
  updates: {
    autoCheck: true,
    githubToken: '',
  },
};
