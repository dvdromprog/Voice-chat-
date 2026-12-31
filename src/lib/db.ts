import { AVATAR_COLORS, DEFAULT_SETTINGS } from '../types/volna';
import type {
  AppSettings,
  GroupSpace,
  Room,
  StoredMessageRecord,
  UserProfile,
} from '../types/volna';
import {
  deriveRoomKeyFromSignalCode,
  encryptText,
  generateIdentityKeyPair,
  generateShortId,
} from './crypto';
import { makeRoomCode } from './invite';

const DB_NAME = 'volna_local_db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;

      if (!db.objectStoreNames.contains('kv')) {
        db.createObjectStore('kv');
      }
      if (!db.objectStoreNames.contains('groups')) {
        db.createObjectStore('groups', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('rooms')) {
        const roomStore = db.createObjectStore('rooms', { keyPath: 'id' });
        roomStore.createIndex('groupId', 'groupId', { unique: false });
      }
      if (!db.objectStoreNames.contains('messages')) {
        const msgStore = db.createObjectStore('messages', { keyPath: 'id' });
        msgStore.createIndex('roomId', 'roomId', { unique: false });
        msgStore.createIndex('roomTimestamp', ['roomId', 'timestamp'], { unique: false });
      }
      if (!db.objectStoreNames.contains('files')) {
        const fileStore = db.createObjectStore('files', { keyPath: 'fileId' });
        fileStore.createIndex('cid', 'cid', { unique: false });
        fileStore.createIndex('roomId', 'roomId', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

function reqToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function getOrCreateProfile(): Promise<UserProfile> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readonly');
  const existing = (await reqToPromise(tx.objectStore('kv').get('profile'))) as
    | UserProfile
    | undefined;
  if (existing && existing.publicKeyJwk && existing.privateKeyJwk) {
    return existing;
  }

  const keys = await generateIdentityKeyPair();
  const suffix = generateShortId('', 4).toUpperCase();
  const profile: UserProfile = {
    peerId: generateShortId('peer', 10),
    name: `Узел ${suffix}`,
    avatarColor: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
    publicKeyJwk: keys.publicKeyJwk,
    privateKeyJwk: keys.privateKeyJwk,
    fingerprint: keys.fingerprint,
    createdAt: Date.now(),
  };

  await saveProfile(profile);
  return profile;
}

export async function saveProfile(profile: UserProfile): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').put(profile, 'profile');
  await txDone(tx);
}

export async function loadSettings(): Promise<AppSettings> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readonly');
  const stored = (await reqToPromise(tx.objectStore('kv').get('settings'))) as
    | Partial<AppSettings>
    | undefined;
  if (!stored) return DEFAULT_SETTINGS;
  return {
    audio: { ...DEFAULT_SETTINGS.audio, ...(stored.audio || {}) },
    ipfs: { ...DEFAULT_SETTINGS.ipfs, ...(stored.ipfs || {}) },
    useSignalingRelay:
      stored.useSignalingRelay ?? DEFAULT_SETTINGS.useSignalingRelay,
    iceServers: stored.iceServers?.length
      ? stored.iceServers
      : DEFAULT_SETTINGS.iceServers,
    signalServerUrl: stored.signalServerUrl ?? DEFAULT_SETTINGS.signalServerUrl,
    updates: { ...DEFAULT_SETTINGS.updates, ...(stored.updates || {}) },
    backup: { ...DEFAULT_SETTINGS.backup, ...(stored.backup || {}) },
    appearance: { ...DEFAULT_SETTINGS.appearance, ...(stored.appearance || {}) },
  };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').put(settings, 'settings');
  await txDone(tx);
}

export async function loadGroups(): Promise<GroupSpace[]> {
  const db = await openDB();
  const tx = db.transaction('groups', 'readonly');
  const items = (await reqToPromise(tx.objectStore('groups').getAll())) as GroupSpace[];
  return items.sort((a, b) => a.createdAt - b.createdAt);
}

export async function saveGroup(group: GroupSpace): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('groups', 'readwrite');
  tx.objectStore('groups').put(group);
  await txDone(tx);
}

export async function deleteGroup(groupId: string): Promise<void> {
  const rooms = await loadRooms();
  const toRemove = rooms.filter((r) => r.groupId === groupId);
  for (const room of toRemove) {
    await deleteRoom(room.id);
  }
  const db = await openDB();
  const tx = db.transaction('groups', 'readwrite');
  tx.objectStore('groups').delete(groupId);
  await txDone(tx);
}

export async function loadRooms(): Promise<Room[]> {
  const db = await openDB();
  const tx = db.transaction('rooms', 'readonly');
  const items = (await reqToPromise(tx.objectStore('rooms').getAll())) as Room[];
  return items.sort((a, b) => a.createdAt - b.createdAt);
}

export async function saveRoom(room: Room): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('rooms', 'readwrite');
  tx.objectStore('rooms').put(room);
  await txDone(tx);
}

export async function deleteRoom(roomId: string): Promise<void> {
  const db = await openDB();
  // Remove messages in room
  const msgTx = db.transaction('messages', 'readwrite');
  const msgIdx = msgTx.objectStore('messages').index('roomId');
  const msgKeys = await reqToPromise(msgIdx.getAllKeys(IDBKeyRange.only(roomId)));
  for (const key of msgKeys) {
    msgTx.objectStore('messages').delete(key);
  }
  await txDone(msgTx);

  // Remove cached file blobs in room
  const fileTx = db.transaction('files', 'readwrite');
  const fileIdx = fileTx.objectStore('files').index('roomId');
  const fileKeys = await reqToPromise(fileIdx.getAllKeys(IDBKeyRange.only(roomId)));
  for (const key of fileKeys) {
    fileTx.objectStore('files').delete(key);
  }
  await txDone(fileTx);

  // Remove room itself
  const roomTx = db.transaction('rooms', 'readwrite');
  roomTx.objectStore('rooms').delete(roomId);
  await txDone(roomTx);
}

export async function loadMessagesForRoom(
  roomId: string,
  limit = 200
): Promise<StoredMessageRecord[]> {
  const db = await openDB();
  const tx = db.transaction('messages', 'readonly');
  const index = tx.objectStore('messages').index('roomId');
  const all = (await reqToPromise(
    index.getAll(IDBKeyRange.only(roomId))
  )) as StoredMessageRecord[];
  all.sort((a, b) => a.timestamp - b.timestamp);
  if (all.length > limit) {
    return all.slice(all.length - limit);
  }
  return all;
}

export async function saveMessage(msg: StoredMessageRecord): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('messages', 'readwrite');
  tx.objectStore('messages').put(msg);
  await txDone(tx);
}

export async function clearRoomMessages(roomId: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('messages', 'readwrite');
  const index = tx.objectStore('messages').index('roomId');
  const keys = await reqToPromise(index.getAllKeys(IDBKeyRange.only(roomId)));
  for (const key of keys) {
    tx.objectStore('messages').delete(key);
  }
  await txDone(tx);
}

/**
 * File System Access handle for automatic backups. Handles are structured
 * cloneable, so IndexedDB can keep the user's granted file between sessions.
 */
export async function saveBackupFileHandle(handle: unknown): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').put(handle, 'backupFileHandle');
  await txDone(tx);
}

export async function getBackupFileHandle(): Promise<unknown> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readonly');
  return reqToPromise(tx.objectStore('kv').get('backupFileHandle'));
}

export async function deleteBackupFileHandle(): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').delete('backupFileHandle');
  await txDone(tx);
}

/**
 * Drops cached messages and file blobs while keeping the identity, keys, rooms
 * and settings intact — the "clear cache" action in settings.
 */
export async function clearMessageCache(): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(['messages', 'files'], 'readwrite');
  tx.objectStore('messages').clear();
  tx.objectStore('files').clear();
  await txDone(tx);
}

export async function saveFileBlob(entry: {
  fileId: string;
  roomId: string;
  cid: string;
  name: string;
  mimeType: string;
  blob: Blob;
}): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('files', 'readwrite');
  tx.objectStore('files').put({ ...entry, savedAt: Date.now() });
  await txDone(tx);
}

export async function getFileBlob(fileId: string): Promise<Blob | null> {
  const db = await openDB();
  const tx = db.transaction('files', 'readonly');
  const entry = (await reqToPromise(tx.objectStore('files').get(fileId))) as
    | { blob: Blob }
    | undefined;
  return entry?.blob || null;
}

export async function getFileBlobByCid(cid: string): Promise<Blob | null> {
  const db = await openDB();
  const tx = db.transaction('files', 'readonly');
  const index = tx.objectStore('files').index('cid');
  const entry = (await reqToPromise(index.get(IDBKeyRange.only(cid)))) as
    | { blob: Blob }
    | undefined;
  return entry?.blob || null;
}

export async function getStorageStats(): Promise<{
  usageBytes: number;
  quotaBytes: number;
  messageCount: number;
  fileCount: number;
}> {
  const db = await openDB();
  const tx = db.transaction(['messages', 'files'], 'readonly');
  const messageCount = await reqToPromise(tx.objectStore('messages').count());
  const fileCount = await reqToPromise(tx.objectStore('files').count());

  let usageBytes = 0;
  let quotaBytes = 0;
  if (navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      usageBytes = est.usage || 0;
      quotaBytes = est.quota || 0;
    } catch {
      // Ignore unsupported quota errors
    }
  }
  return { usageBytes, quotaBytes, messageCount, fileCount };
}

export async function exportLocalBackup(): Promise<string> {
  const db = await openDB();
  const tx = db.transaction(['kv', 'groups', 'rooms', 'messages'], 'readonly');
  const profile = await reqToPromise(tx.objectStore('kv').get('profile'));
  const settings = await reqToPromise(tx.objectStore('kv').get('settings'));
  const groups = await reqToPromise(tx.objectStore('groups').getAll());
  const rooms = await reqToPromise(tx.objectStore('rooms').getAll());
  const messages = await reqToPromise(tx.objectStore('messages').getAll());

  return JSON.stringify(
    {
      format: 'volna-local-backup-v1',
      exportedAt: Date.now(),
      profile,
      // A fresh install may not have persisted settings yet; the backup should
      // still carry a complete, restorable configuration.
      settings: settings ?? DEFAULT_SETTINGS,
      groups,
      rooms,
      messages,
    },
    null,
    2
  );
}

export async function importLocalBackup(jsonText: string): Promise<{
  groups: number;
  rooms: number;
  messages: number;
}> {
  const parsed = JSON.parse(jsonText) as {
    format?: string;
    profile?: UserProfile;
    settings?: AppSettings;
    groups?: GroupSpace[];
    rooms?: Room[];
    messages?: StoredMessageRecord[];
  };
  if (parsed.format !== 'volna-local-backup-v1') {
    throw new Error('Неверный формат резервной копии Gamers Speak.');
  }
  const db = await openDB();
  const tx = db.transaction(['kv', 'groups', 'rooms', 'messages'], 'readwrite');
  if (parsed.profile) tx.objectStore('kv').put(parsed.profile, 'profile');
  if (parsed.settings) tx.objectStore('kv').put(parsed.settings, 'settings');
  for (const g of parsed.groups || []) tx.objectStore('groups').put(g);
  for (const r of parsed.rooms || []) tx.objectStore('rooms').put(r);
  for (const m of parsed.messages || []) tx.objectStore('messages').put(m);
  await txDone(tx);
  return {
    groups: parsed.groups?.length || 0,
    rooms: parsed.rooms?.length || 0,
    messages: parsed.messages?.length || 0,
  };
}

export async function wipeAllLocalData(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

// Bootstrap a fresh personal workspace with real encrypted welcome guidance (zero fake user chats!)
export async function ensureInitialWorkspace(profile: UserProfile): Promise<{
  groups: GroupSpace[];
  rooms: Room[];
}> {
  let groups = await loadGroups();
  let rooms = await loadRooms();

  if (groups.length === 0) {
    const group: GroupSpace = {
      id: generateShortId('grp', 8),
      name: 'Основная группа',
      color: '#3B82F6',
      inviteCode: generateShortId('volna', 6),
      createdAt: Date.now(),
    };
    await saveGroup(group);
    groups = [group];

    const generalSignalCode = makeRoomCode();
    const generalKeys = await deriveRoomKeyFromSignalCode(generalSignalCode);
    const generalRoom: Room = {
      id: generateShortId('room', 8),
      groupId: group.id,
      name: 'общий',
      topic: 'Локальная зашифрованная комната · P2P-обмен и файлы',
      kind: 'text',
      signalCode: generalSignalCode,
      aesKeyJwk: generalKeys.keyJwk,
      keyFingerprint: generalKeys.keyFingerprint,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      unreadCount: 0,
    };

    const voiceSignalCode = makeRoomCode();
    const voiceKeys = await deriveRoomKeyFromSignalCode(voiceSignalCode);
    const voiceRoom: Room = {
      id: generateShortId('room', 8),
      groupId: group.id,
      name: 'Голосовая',
      topic: 'Opus 48 кГц · минимальная задержка 10 мс',
      kind: 'voice',
      signalCode: voiceSignalCode,
      aesKeyJwk: voiceKeys.keyJwk,
      keyFingerprint: voiceKeys.keyFingerprint,
      createdAt: Date.now() + 1,
      lastActivityAt: Date.now(),
      unreadCount: 0,
    };

    await saveRoom(generalRoom);
    await saveRoom(voiceRoom);
    rooms = [generalRoom, voiceRoom];

    const welcomeEncrypted = await encryptText(
      'История хранится только на этом устройстве (IndexedDB) и шифруется алгоритмом AES-GCM 256 бит. Чтобы пригласить собеседника напрямую, откройте панель «P2P и защита» справа или создайте личный P2P-чат.',
      generalRoom.aesKeyJwk,
      generalRoom.keyFingerprint
    );

    const welcomeMsg: StoredMessageRecord = {
      id: generateShortId('msg', 10),
      roomId: generalRoom.id,
      senderId: 'system',
      senderName: 'Gamers Speak',
      senderColor: '#3B82F6',
      senderFingerprint: profile.fingerprint,
      timestamp: Date.now(),
      encrypted: welcomeEncrypted,
      system: true,
    };
    await saveMessage(welcomeMsg);
  }

  return { groups, rooms };
}
