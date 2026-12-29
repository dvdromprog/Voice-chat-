import { DEFAULT_IPFS_GATEWAYS } from '../types/volna';
import type { IpfsSettings } from '../types/volna';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function encodeBase32Lower(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

/**
 * Computes a genuine, spec-compliant IPFS CIDv1 (raw binary codec 0x55 + SHA-256 multihash 0x12 0x20)
 * using the native Web Crypto API — zero heavy IPFS node bundle in RAM.
 */
export async function computeIpfsCidV1(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));

  // CIDv1 bytes: [version=0x01, codec=raw(0x55), hashFunc=sha2-256(0x12), digestLen=0x20, ...digest]
  const cidBytes = new Uint8Array(4 + digest.length);
  cidBytes[0] = 0x01;
  cidBytes[1] = 0x55;
  cidBytes[2] = 0x12;
  cidBytes[3] = digest.length;
  cidBytes.set(digest, 4);

  // Multibase prefix 'b' indicates RFC4648 lowercase base32 without padding
  return 'b' + encodeBase32Lower(cidBytes);
}

export function normalizeGatewayUrl(gateway: string): string {
  const trimmed = gateway.trim();
  if (!trimmed) return DEFAULT_IPFS_GATEWAYS[0];
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

export function buildIpfsGatewayUrl(cid: string, gatewayUrl: string): string {
  return `${normalizeGatewayUrl(gatewayUrl)}${cid.trim()}`;
}

export function extractIpfsCid(input: string): string | null {
  const trimmed = input.trim();
  const protoMatch = trimmed.match(/^ipfs:\/\/([a-zA-Z0-9]{40,90})/);
  if (protoMatch) return protoMatch[1];

  const pathMatch = trimmed.match(/\/ipfs\/([a-zA-Z0-9]{40,90})/);
  if (pathMatch) return pathMatch[1];

  if (/^(bafy|bafk|Qm)[a-zA-Z0-9]{36,80}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

/**
 * Optionally uploads & pins a file to a local/custom IPFS Kubo RPC daemon (/api/v0/add).
 * Returns the CID returned by Kubo, or throws if unreachable / CORS disabled.
 */
export async function uploadToKuboNode(
  blob: Blob,
  fileName: string,
  kuboApiUrl: string
): Promise<{ cid: string; size: number }> {
  const base = kuboApiUrl.trim().replace(/\/+$/, '');
  if (!base) {
    throw new Error('Не указан адрес IPFS-ноды Kubo.');
  }

  const form = new FormData();
  form.append('file', blob, fileName);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(`${base}/api/v0/add?cid-version=1&pin=true`, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Ошибка IPFS Kubo: HTTP ${res.status}`);
    }
    const json = (await res.json()) as { Hash?: string; Size?: string };
    if (!json.Hash) {
      throw new Error('IPFS-нода не вернула CID.');
    }
    return {
      cid: json.Hash,
      size: Number(json.Size || blob.size),
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function testKuboConnection(kuboApiUrl: string): Promise<{ ok: boolean; version?: string; error?: string }> {
  const base = kuboApiUrl.trim().replace(/\/+$/, '');
  if (!base) return { ok: false, error: 'Укажите URL ноды' };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${base}/api/v0/version`, {
      method: 'POST',
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as { Version?: string };
    return { ok: true, version: data.Version };
  } catch {
    return { ok: false, error: 'Нода недоступна (проверьте запуск Kubo и CORS)' };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchFromIpfsGateways(
  cid: string,
  settings: IpfsSettings
): Promise<{ blob: Blob; gatewayUsed: string; mimeType: string }> {
  const candidates = Array.from(
    new Set([normalizeGatewayUrl(settings.gatewayUrl), ...DEFAULT_IPFS_GATEWAYS])
  );

  let lastErr: unknown;
  for (const gw of candidates) {
    const url = `${gw}${cid}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (res.ok) {
        const blob = await res.blob();
        return {
          blob,
          gatewayUsed: gw,
          mimeType: res.headers.get('content-type') || blob.type || 'application/octet-stream',
        };
      }
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new Error(
    `Не удалось загрузить CID ${cid.slice(0, 12)}… ни через один IPFS-шлюз. ${lastErr instanceof Error ? lastErr.message : ''}`
  );
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}
