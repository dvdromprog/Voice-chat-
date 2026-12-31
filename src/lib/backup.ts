import { IS_PACKAGED_APP } from './updater';
import type { BackupScope, BackupSettings } from '../types/volna';

export const BACKUP_SCOPE_FIELDS: Array<{
  key: keyof BackupScope;
  label: string;
  hint: string;
}> = [
  { key: 'profile', label: 'Профиль и ключи', hint: 'имя, аватар, ключи ECDH' },
  { key: 'settings', label: 'Настройки', hint: 'звук, сеть, SFU, IPFS' },
  { key: 'groups', label: 'Группы', hint: 'список групп' },
  { key: 'rooms', label: 'Комнаты', hint: 'текстовые и голосовые' },
  { key: 'messages', label: 'Сообщения', hint: 'история переписки' },
  { key: 'files', label: 'Файлы кэша', hint: 'вложения до 32 МБ' },
];

export function isScopeEmpty(scope: BackupScope): boolean {
  return !BACKUP_SCOPE_FIELDS.some((field) => scope[field.key]);
}

export function scopeSummary(scope?: Partial<BackupScope> | null): string {
  if (!scope) return 'все данные';
  const picked = BACKUP_SCOPE_FIELDS.filter((field) => scope[field.key]);
  if (picked.length === 0) return 'ничего не выбрано';
  if (picked.length === BACKUP_SCOPE_FIELDS.length) return 'все данные';
  return picked.map((field) => field.label.toLowerCase()).join(', ');
}

const UNIT_MS: Record<BackupSettings['unit'], number> = {
  hours: 3_600_000,
  days: 86_400_000,
  weeks: 604_800_000,
};

export function clampInterval(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(999, Math.max(1, Math.round(value)));
}

export function backupIntervalMs(config: BackupSettings): number {
  return UNIT_MS[config.unit] * clampInterval(config.interval);
}

export function nextBackupAt(config: BackupSettings): number {
  const base = config.lastSavedAt || 0;
  return base ? base + backupIntervalMs(config) : 0;
}

export function unitLabel(unit: BackupSettings['unit'], count: number): string {
  const forms: Record<BackupSettings['unit'], [string, string, string]> = {
    hours: ['час', 'часа', 'часов'],
    days: ['день', 'дня', 'дней'],
    weeks: ['неделя', 'недели', 'недель'],
  };
  const [one, few, many] = forms[unit];
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export function describeInterval(config: BackupSettings): string {
  const n = clampInterval(config.interval);
  if (n === 1) {
    if (config.unit === 'hours') return 'каждый час';
    if (config.unit === 'days') return 'каждый день';
    return 'каждую неделю';
  }
  return `каждые ${n} ${unitLabel(config.unit, n)}`;
}

export function formatSnapshotStamp(ts: number): string {
  return new Date(ts).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function snapshotFileName(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `gamers-speak-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(
    d.getHours()
  )}${pad(d.getMinutes())}.json`;
}

/**
 * Saves a JSON file. The packaged app writes through the native save dialog:
 * `<a download>` with a blob URL is silently ignored by the Tauri webviews,
 * which is why the export button produced no file there.
 */
export async function saveJsonFile(fileName: string, json: string): Promise<'saved' | 'cancelled'> {
  if (IS_PACKAGED_APP) {
    const [{ save }, fs] = await Promise.all([
      import('@tauri-apps/plugin-dialog'),
      import('@tauri-apps/plugin-fs'),
    ]);
    try {
      const path = await save({
        defaultPath: fileName,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (!path) return 'cancelled';
      await fs.writeTextFile(path, json);
      return 'saved';
    } catch {
      // Some webviews hand back content:// URIs the fs plugin cannot write —
      // fall back to the app download directory.
      await fs.writeTextFile(fileName, json, { baseDir: fs.BaseDirectory.Download });
      return 'saved';
    }
  }

  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'saved';
}
