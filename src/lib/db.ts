import { AVATAR_COLORS, DEFAULT_SETTINGS } from '../types/volna';
import type {
  AppSettings,
  BackupScope,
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

const DB_NAME = 'volna_local_db';
const DB_VERSION = 2;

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
      if (!db.objectStoreNames.contains('backups')) {
        const backupStore = db.createObjectStore('backups', { keyPath: 'id' });
        backupStore.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('backupData')) {
        db.createObjectStore('backupData', { keyPath: 'id' });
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

const LEGACY_ICE_SERVERS = ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'];

// Profiles created before the extra STUN endpoints existed keep the old list
// forever otherwise, and those users never get the better NAT traversal.
function upgradeLegacyIceServers(stored: string[]): string[] {
  const isLegacy =
    stored.length === LEGACY_ICE_SERVERS.length &&
    stored.every((url, i) => url.trim() === LEGACY_ICE_SERVERS[i]);
  return isLegacy ? DEFAULT_SETTINGS.iceServers : stored;
}

export async function loadSettings(): Promise<AppSettings> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readonly');
  const stored = (await reqToPromise(tx.objectStore('kv').get('settings'))) as
    | Partial<AppSettings>
    | undefined;
  if (!stored) return DEFAULT_SETTINGS;
  return {
    logo: stored.logo ?? DEFAULT_SETTINGS.logo,
    audio: { ...DEFAULT_SETTINGS.audio, ...(stored.audio || {}) },
    ipfs: { ...DEFAULT_SETTINGS.ipfs, ...(stored.ipfs || {}) },
    useSignalingRelay:
      stored.useSignalingRelay ?? DEFAULT_SETTINGS.useSignalingRelay,
    iceServers: stored.iceServers?.length
      ? upgradeLegacyIceServers(stored.iceServers)
      : DEFAULT_SETTINGS.iceServers,
    signalServerUrl: stored.signalServerUrl ?? DEFAULT_SETTINGS.signalServerUrl,
    sfu: { ...DEFAULT_SETTINGS.sfu, ...(stored.sfu || {}) },
    backup: { ...DEFAULT_SETTINGS.backup, ...(stored.backup || {}) },
    updates: { ...DEFAULT_SETTINGS.updates, ...(stored.updates || {}) },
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
  backupCount: number;
  backupBytes: number;
}> {
  const db = await openDB();
  const tx = db.transaction(['messages', 'files', 'backups'], 'readonly');
  const [messageCount, fileCount, snapshots] = await Promise.all([
    reqToPromise(tx.objectStore('messages').count()),
    reqToPromise(tx.objectStore('files').count()),
    reqToPromise<SnapshotMeta[]>(tx.objectStore('backups').getAll()),
  ]);
  const backupCount = snapshots.length;
  const backupBytes = snapshots.reduce((sum, item) => sum + (item.bytes || 0), 0);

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
  return { usageBytes, quotaBytes, messageCount, fileCount, backupCount, backupBytes };
}

export interface BackupFileRecord {
  fileId: string;
  roomId: string;
  cid: string;
  name: string;
  mimeType: string;
  savedAt: number;
  size: number;
  blob?: Blob;
}

export interface LocalBackupData {
  format: 'volna-local-backup-v1';
  exportedAt: number;
  scope?: BackupScope;
  profile?: UserProfile;
  settings?: AppSettings;
  groups: GroupSpace[];
  rooms: Room[];
  messages: StoredMessageRecord[];
  files: BackupFileRecord[];
}

export interface BackupRestoreResult {
  groups: number;
  rooms: number;
  messages: number;
  files: number;
}

export interface BackupExport {
  json: string;
  omittedFileBytes: number;
}

// Файлы кэша кладём в копию, только пока они влезают в лимит: иначе одна
// авто-копия на 200 МБ кэша выест квоту браузера за пару сохранений.
const MAX_INLINE_FILE_BYTES = 32 * 1024 * 1024;

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBlob(data: string, mimeType: string): Blob {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

// Every request must be queued in the same task: awaiting one read before
// opening the next lets WebKit commit the transaction (TransactionInactiveError),
// which is why the export button used to do nothing in the packaged app.
const FULL_SCOPE: BackupScope = {
  profile: true,
  settings: true,
  groups: true,
  rooms: true,
  messages: true,
  files: true,
};

export function normalizeScope(scope?: Partial<BackupScope> | null): BackupScope {
  return { ...FULL_SCOPE, ...(scope || {}) };
}

async function collectBackup(scopeInput?: Partial<BackupScope> | null): Promise<LocalBackupData> {
  const scope = normalizeScope(scopeInput);
  const db = await openDB();
  const stores = ['kv'];
  if (scope.groups) stores.push('groups');
  if (scope.rooms) stores.push('rooms');
  if (scope.messages) stores.push('messages');
  if (scope.files) stores.push('files');
  const tx = db.transaction(stores, 'readonly');
  const kv = tx.objectStore('kv');
  const [profile, settings, groups, rooms, messages, files] = await Promise.all([
    scope.profile
      ? reqToPromise<UserProfile | undefined>(kv.get('profile'))
      : Promise.resolve<UserProfile | undefined>(undefined),
    scope.settings
      ? reqToPromise<AppSettings | undefined>(kv.get('settings'))
      : Promise.resolve<AppSettings | undefined>(undefined),
    scope.groups
      ? reqToPromise<GroupSpace[]>(tx.objectStore('groups').getAll())
      : Promise.resolve<GroupSpace[]>([]),
    scope.rooms
      ? reqToPromise<Room[]>(tx.objectStore('rooms').getAll())
      : Promise.resolve<Room[]>([]),
    scope.messages
      ? reqToPromise<StoredMessageRecord[]>(tx.objectStore('messages').getAll())
      : Promise.resolve<StoredMessageRecord[]>([]),
    scope.files
      ? reqToPromise<BackupFileRecord[]>(tx.objectStore('files').getAll())
      : Promise.resolve<BackupFileRecord[]>([]),
  ]);
  return {
    format: 'volna-local-backup-v1',
    exportedAt: Date.now(),
    scope,
    profile,
    settings,
    groups,
    rooms,
    messages,
    files: files.map((file) => ({ ...file, size: file.blob?.size || 0 })),
  };
}

async function serializeBackup(data: LocalBackupData): Promise<BackupExport> {
  const fileBytes = data.files.reduce((sum, file) => sum + file.size, 0);
  const inline = fileBytes <= MAX_INLINE_FILE_BYTES;
  const files = await Promise.all(
    data.files.map(async ({ blob, ...rest }) => {
      if (!inline || !blob) return rest;
      return { ...rest, dataBase64: await blobToBase64(blob) };
    })
  );
  const json = JSON.stringify({ ...data, files, filesIncluded: inline }, null, 2);
  return { json, omittedFileBytes: inline ? 0 : fileBytes };
}

async function writeBackupData(data: LocalBackupData): Promise<BackupRestoreResult> {
  const db = await openDB();
  const tx = db.transaction(['kv', 'groups', 'rooms', 'messages', 'files'], 'readwrite');
  if (data.profile) tx.objectStore('kv').put(data.profile, 'profile');
  if (data.settings) tx.objectStore('kv').put(data.settings, 'settings');
  for (const group of data.groups || []) tx.objectStore('groups').put(group);
  for (const room of data.rooms || []) tx.objectStore('rooms').put(room);
  for (const message of data.messages || []) tx.objectStore('messages').put(message);
  let files = 0;
  for (const file of data.files || []) {
    // Метаданные без содержимого не должны затирать живой файл в кэше.
    if (!file.blob) continue;
    const { size: _size, ...record } = file;
    tx.objectStore('files').put(record);
    files += 1;
  }
  await txDone(tx);
  return {
    groups: data.groups?.length || 0,
    rooms: data.rooms?.length || 0,
    messages: data.messages?.length || 0,
    files,
  };
}

export async function exportLocalBackup(
  scope?: Partial<BackupScope> | null
): Promise<BackupExport> {
  return serializeBackup(await collectBackup(scope));
}

export interface SnapshotMeta {
  id: string;
  createdAt: number;
  reason: 'auto' | 'manual';
  scope: BackupScope;
  bytes: number;
  messages: number;
  rooms: number;
  groups: number;
  files: number;
  filesOmitted: number;
}

function estimateBackupBytes(data: LocalBackupData): number {
  return JSON.stringify({
    ...data,
    files: data.files.map(({ blob: _blob, ...rest }) => rest),
  }).length;
}

export async function createSnapshot(
  reason: 'auto' | 'manual',
  scope?: Partial<BackupScope> | null
): Promise<SnapshotMeta> {
  const data = await collectBackup(scope);
  const fileBytes = data.files.reduce((sum, file) => sum + file.size, 0);
  const includeBlobs = fileBytes <= MAX_INLINE_FILE_BYTES;
  const stored: LocalBackupData = includeBlobs
    ? data
    : { ...data, files: data.files.map(({ blob: _blob, ...rest }) => rest) };
  const meta: SnapshotMeta = {
    id: generateShortId('bk', 8),
    createdAt: Date.now(),
    reason,
    scope: normalizeScope(scope),
    bytes: estimateBackupBytes(stored) + (includeBlobs ? fileBytes : 0),
    messages: data.messages.length,
    rooms: data.rooms.length,
    groups: data.groups.length,
    files: data.files.length,
    filesOmitted: includeBlobs ? 0 : fileBytes,
  };

  const db = await openDB();
  const tx = db.transaction(['backups', 'backupData'], 'readwrite');
  tx.objectStore('backups').put(meta);
  tx.objectStore('backupData').put({ id: meta.id, data: stored });
  await txDone(tx);
  return meta;
}

export async function listSnapshots(): Promise<SnapshotMeta[]> {
  const db = await openDB();
  const tx = db.transaction('backups', 'readonly');
  const all = (await reqToPromise(
    tx.objectStore('backups').getAll()
  )) as SnapshotMeta[];
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function readSnapshot(id: string): Promise<LocalBackupData> {
  const db = await openDB();
  const tx = db.transaction('backupData', 'readonly');
  const entry = (await reqToPromise(tx.objectStore('backupData').get(id))) as
    | { data: LocalBackupData }
    | undefined;
  if (!entry) throw new Error('Копия не найдена в локальной памяти.');
  return entry.data;
}

export async function snapshotToJson(id: string): Promise<BackupExport> {
  return serializeBackup(await readSnapshot(id));
}

export async function restoreSnapshot(id: string): Promise<BackupRestoreResult> {
  return writeBackupData(await readSnapshot(id));
}

export async function deleteSnapshot(id: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(['backups', 'backupData'], 'readwrite');
  tx.objectStore('backups').delete(id);
  tx.objectStore('backupData').delete(id);
  await txDone(tx);
}

// Keep the newest `keep` copies and drop the rest.
export async function pruneSnapshots(keep: number): Promise<number> {
  const list = await listSnapshots();
  const limit = Math.max(1, Math.min(50, Math.round(keep) || 1));
  const stale = list.slice(limit);
  for (const item of stale) await deleteSnapshot(item.id);
  return stale.length;
}

export async function importLocalBackup(jsonText: string): Promise<BackupRestoreResult> {
  const parsed = JSON.parse(jsonText) as Partial<LocalBackupData> & {
    files?: Array<Partial<BackupFileRecord> & { dataBase64?: string }>;
  };
  if (parsed.format !== 'volna-local-backup-v1') {
    throw new Error('Неверный формат резервной копии Gamers Speak.');
  }
  const rawFiles = (parsed.files || []) as Array<
    Partial<BackupFileRecord> & { dataBase64?: string }
  >;
  const files: BackupFileRecord[] = rawFiles.map((raw) => {
    const record: BackupFileRecord = {
      fileId: String(raw.fileId || generateShortId('file', 6)),
      roomId: String(raw.roomId || ''),
      cid: String(raw.cid || ''),
      name: String(raw.name || 'file'),
      mimeType: String(raw.mimeType || 'application/octet-stream'),
      savedAt: Number(raw.savedAt) || Date.now(),
      size: Number(raw.size) || 0,
    };
    if (raw.dataBase64) record.blob = base64ToBlob(raw.dataBase64, record.mimeType);
    return record;
  });
  return writeBackupData({
    format: 'volna-local-backup-v1',
    exportedAt: Date.now(),
    profile: parsed.profile,
    settings: parsed.settings,
    groups: parsed.groups || [],
    rooms: parsed.rooms || [],
    messages: parsed.messages || [],
    files,
  });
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

    const generalSignalCode = `${group.inviteCode}-gen`;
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

    const voiceSignalCode = `${group.inviteCode}-vc`;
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
