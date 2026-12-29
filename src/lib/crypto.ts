import type { EncryptedBlob } from '../types/volna';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function formatFingerprint(hex: string): string {
  const clean = hex.replace(/[^a-fA-F0-9]/g, '').toUpperCase().slice(0, 16);
  const groups: string[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    groups.push(clean.slice(i, i + 4));
  }
  return groups.join(' ');
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array | string): Promise<string> {
  const buf =
    typeof data === 'string'
      ? textEncoder.encode(data)
      : data instanceof Uint8Array
        ? data
        : new Uint8Array(data);
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(buf));
  return bytesToHex(new Uint8Array(digest));
}

export async function generateIdentityKeyPair(): Promise<{
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
  fingerprint: string;
}> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );

  const publicKeyJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const privateKeyJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const rawPub = await crypto.subtle.exportKey('raw', pair.publicKey);
  const hash = await sha256Hex(rawPub);

  return {
    publicKeyJwk,
    privateKeyJwk,
    fingerprint: formatFingerprint(hash),
  };
}

export async function computePublicKeyFingerprint(publicKeyJwk: JsonWebKey): Promise<string> {
  const key = await crypto.subtle.importKey(
    'jwk',
    publicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
  const raw = await crypto.subtle.exportKey('raw', key);
  const hash = await sha256Hex(raw);
  return formatFingerprint(hash);
}

export async function generateRoomKey(): Promise<{
  keyJwk: JsonWebKey;
  keyFingerprint: string;
}> {
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  const keyJwk = await crypto.subtle.exportKey('jwk', key);
  const raw = await crypto.subtle.exportKey('raw', key);
  const hash = await sha256Hex(raw);
  return {
    keyJwk,
    keyFingerprint: formatFingerprint(hash).slice(0, 9),
  };
}

export async function computeRoomKeyFingerprint(keyJwk: JsonWebKey): Promise<string> {
  const key = await importAesKey(keyJwk);
  const raw = await crypto.subtle.exportKey('raw', key);
  const hash = await sha256Hex(raw);
  return formatFingerprint(hash).slice(0, 9);
}

// Derives a shared AES-GCM-256 key from a room signal code via PBKDF2-SHA256 so peers joining
// the same room code can immediately encrypt/decrypt E2EE messages without server key storage.
export async function deriveRoomKeyFromSignalCode(
  signalCode: string
): Promise<{ keyJwk: JsonWebKey; keyFingerprint: string }> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(signalCode.trim()),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: textEncoder.encode('volna-room-e2ee-v1'),
      iterations: 60000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  const keyJwk = await crypto.subtle.exportKey('jwk', aesKey);
  const raw = await crypto.subtle.exportKey('raw', aesKey);
  const hash = await sha256Hex(raw);
  return {
    keyJwk,
    keyFingerprint: formatFingerprint(hash).slice(0, 9),
  };
}

// Derive a shared AES-GCM-256 key between two peers using ECDH P-256 + HKDF-SHA256
export async function deriveSharedSecretKey(
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<{ keyJwk: JsonWebKey; keyFingerprint: string }> {
  const myPriv = await crypto.subtle.importKey(
    'jwk',
    myPrivateKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const peerPub = await crypto.subtle.importKey(
    'jwk',
    peerPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPub },
    myPriv,
    256
  );

  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: textEncoder.encode('volna-e2ee-v1'),
      info: textEncoder.encode('volna-dm-aes-gcm-256'),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );

  const keyJwk = await crypto.subtle.exportKey('jwk', aesKey);
  const raw = await crypto.subtle.exportKey('raw', aesKey);
  const hash = await sha256Hex(raw);

  return {
    keyJwk,
    keyFingerprint: formatFingerprint(hash).slice(0, 9),
  };
}

// Cache imported CryptoKey instances to avoid repeated SubtleCrypto import overhead
const keyCache = new Map<string, CryptoKey>();

export async function importAesKey(keyJwk: JsonWebKey): Promise<CryptoKey> {
  const cacheId = keyJwk.k || JSON.stringify(keyJwk);
  const cached = keyCache.get(cacheId);
  if (cached) return cached;

  const key = await crypto.subtle.importKey(
    'jwk',
    keyJwk,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  if (keyCache.size > 64) {
    const first = keyCache.keys().next().value;
    if (first) keyCache.delete(first);
  }
  keyCache.set(cacheId, key);
  return key;
}

export async function encryptText(
  plaintext: string,
  keyJwk: JsonWebKey,
  keyFingerprint: string
): Promise<EncryptedBlob> {
  const key = await importAesKey(keyJwk);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = textEncoder.encode(plaintext);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);

  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    algorithm: 'AES-GCM-256',
    keyFingerprint,
  };
}

export async function decryptText(encrypted: EncryptedBlob, keyJwk: JsonWebKey): Promise<string> {
  const key = await importAesKey(keyJwk);
  const iv = base64ToBytes(encrypted.iv);
  const ciphertext = base64ToBytes(encrypted.ciphertext);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ciphertext)
  );
  return textDecoder.decode(plainBuf);
}

export async function encryptBytes(
  data: ArrayBuffer,
  keyJwk: JsonWebKey
): Promise<{ iv: Uint8Array; ciphertext: ArrayBuffer }> {
  const key = await importAesKey(keyJwk);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  return { iv, ciphertext };
}

export async function decryptBytes(
  ciphertext: ArrayBuffer,
  iv: Uint8Array,
  keyJwk: JsonWebKey
): Promise<ArrayBuffer> {
  const key = await importAesKey(keyJwk);
  return crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    ciphertext
  );
}

// URL-safe Base64 encoding for serverless P2P SDP invite codes
export function encodeInviteCode(payload: unknown): string {
  const json = JSON.stringify(payload);
  const bytes = textEncoder.encode(json);
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeInviteCode<T>(code: string): T {
  const clean = code.trim().replace(/^volna:\/\//i, '').replace(/\s+/g, '');
  let base64 = clean.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4 !== 0) {
    base64 += '=';
  }
  const bytes = base64ToBytes(base64);
  return JSON.parse(textDecoder.decode(bytes)) as T;
}

export function generateShortId(prefix = '', length = 8): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const rand = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[rand[i] % alphabet.length];
  }
  return prefix ? `${prefix}-${out}` : out;
}
