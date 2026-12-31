import { HOST_MAX_GUESTS } from '../types/volna';

export type DeviceTier = 'low' | 'mid' | 'high' | 'desktop';

export interface DeviceSnapshot {
  cores: number;
  memoryGb: number;
  mobile: boolean;
  platform: string;
  gpu: string | null;
  benchmark: number; // relative CPU score, ~1 = very slow, ~100 = desktop
  batteryLevel: number | null;
  charging: boolean | null;
}

export interface DeviceAnalysis extends DeviceSnapshot {
  tier: DeviceTier;
  tierLabel: string;
  maxHostGuests: number;
  maxMeshPeers: number;
  sfuRecommended: boolean;
  notes: string[];
  summary: string;
}

// The host decodes every guest and encodes a personal mix for each one, so a
// device's ceiling is roughly "how many Opus streams can it process at once".
export const TIER_HOST_GUESTS: Record<DeviceTier, number> = {
  low: 3,
  mid: 6,
  high: 10,
  desktop: 16,
};

const TIER_LABEL: Record<DeviceTier, string> = {
  low: 'Слабое устройство',
  mid: 'Среднее устройство',
  high: 'Мощное устройство',
  desktop: 'Компьютер',
};

export function analyzeDeviceSnapshot(snapshot: DeviceSnapshot): DeviceAnalysis {
  const { cores, memoryGb, mobile, benchmark, batteryLevel, charging } = snapshot;

  let score = benchmark;
  score += Math.min(cores, 16) * 3;
  score += Math.min(memoryGb, 16) * 4;
  if (batteryLevel !== null && batteryLevel < 15 && charging === false) score -= 12;

  // Phones pay for the same mixing work with less thermal headroom, so their
  // cut-offs are higher than a laptop's.
  let tier: DeviceTier;
  if (!mobile) {
    tier = score >= 45 ? 'desktop' : 'high';
  } else if (score >= 90) {
    tier = 'high';
  } else if (score >= 55) {
    tier = 'mid';
  } else {
    tier = 'low';
  }

  const maxHostGuests = Math.min(HOST_MAX_GUESTS, TIER_HOST_GUESTS[tier]);
  const maxMeshPeers = tier === 'low' ? 3 : tier === 'mid' ? 5 : 8;
  const sfuRecommended = tier === 'low' || tier === 'mid';

  const notes: string[] = [];
  if (mobile && cores <= 4)
    notes.push('Мало ядер: в хост-режиме телефон будет греться, ставьте «Эконом» и DTX.');
  if (memoryGb > 0 && memoryGb <= 3)
    notes.push('Мало памяти: держите открытыми не больше одной голосовой комнаты.');
  if (batteryLevel !== null && batteryLevel <= 20 && charging === false)
    notes.push('Низкий заряд: хост-режим съедает батарею, лучше подключить зарядку или взять SFU.');
  if (mobile)
    notes.push('Для 32+ участников подключите свой SFU-сервер — тогда лимит задаёт сервер, а не телефон.');
  if (tier === 'desktop')
    notes.push('Компьютер тянет хост-режим лучше телефона: можно держать до 16 гостей.');

  const summary =
    tier === 'desktop'
      ? `Хост-режим: до ${maxHostGuests} гостей, сетка (mesh) до ${maxMeshPeers}.`
      : `Хост-режим: комфортно до ${maxHostGuests} гостей, сетка (mesh) до ${maxMeshPeers}.`;

  return {
    ...snapshot,
    tier,
    tierLabel: TIER_LABEL[tier],
    maxHostGuests,
    maxMeshPeers,
    sfuRecommended,
    notes,
    summary,
  };
}

// Short synchronous loop (~20 ms) that scales with single-core throughput.
export function runCpuBenchmark(budgetMs = 20): number {
  const start = performance.now();
  let ops = 0;
  let x = 1;
  while (performance.now() - start < budgetMs) {
    for (let i = 0; i < 20000; i++) {
      x = (x * 1103515245 + 12345) % 2147483648;
    }
    ops += 20000;
  }
  const elapsed = Math.max(1, performance.now() - start);
  // ~120M ops/ms on a modern desktop core; scaled to a 0..100-ish range
  return Math.round((ops / elapsed / 1000) * 10) / 10;
}

function readGpu(): string | null {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    if (!gl) return null;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
    return typeof renderer === 'string' ? renderer.slice(0, 120) : null;
  } catch {
    return null;
  }
}

let cached: DeviceAnalysis | null = null;

export function getDeviceAnalysis(force = false): DeviceAnalysis {
  if (cached && !force) return cached;
  const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { mobile?: boolean; platform?: string } };
  const mobile =
    nav.userAgentData?.mobile ??
    /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(navigator.userAgent);
  const snapshot: DeviceSnapshot = {
    cores: navigator.hardwareConcurrency || 4,
    memoryGb: nav.deviceMemory ?? 0,
    mobile: Boolean(mobile),
    platform: nav.userAgentData?.platform || navigator.platform || 'неизвестно',
    gpu: readGpu(),
    benchmark: runCpuBenchmark(),
    batteryLevel: null,
    charging: null,
  };
  cached = analyzeDeviceSnapshot(snapshot);
  return cached;
}

export async function readBattery(): Promise<{ level: number | null; charging: boolean | null }> {
  const nav = navigator as Navigator & {
    getBattery?: () => Promise<{ level: number; charging: boolean }>;
  };
  if (!nav.getBattery) return { level: null, charging: null };
  try {
    const battery = await nav.getBattery();
    return { level: Math.round(battery.level * 100), charging: battery.charging };
  } catch {
    return { level: null, charging: null };
  }
}

export async function analyzeDeviceWithBattery(): Promise<DeviceAnalysis> {
  const base = getDeviceAnalysis();
  const battery = await readBattery();
  if (battery.level === null) return base;
  cached = analyzeDeviceSnapshot({ ...base, ...battery });
  return cached;
}
