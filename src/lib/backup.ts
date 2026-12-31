import { exportLocalBackup, getBackupFileHandle, saveBackupFileHandle } from './db';

// One JSON file holds everything needed to rebuild a device: identity keys,
// settings, groups ("channels"), rooms and their encrypted message history.
interface FileHandleLike {
  name: string;
  queryPermission?: (opts: { mode: 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (opts: { mode: 'readwrite' }) => Promise<PermissionState>;
  createWritable?: () => Promise<{
    write: (data: BlobPart) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

interface SaveFilePickerWindow extends Window {
  showSaveFilePicker?: (opts: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileHandleLike>;
}

export const BACKUP_INTERVAL_OPTIONS = [15, 30, 60, 180, 720, 1440];

export function supportsAutoBackupFile(): boolean {
  return typeof window !== 'undefined' && 'showSaveFilePicker' in window;
}

export function backupFileName(): string {
  return 'gamers-speak-backup-' + new Date().toISOString().slice(0, 10) + '.json';
}

export function downloadBackup(json: string): void {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = backupFileName();
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Manual "save a copy": writes to the granted file, otherwise downloads. */
export async function saveBackupCopy(): Promise<{ savedToFile: boolean; fileName?: string }> {
  const json = await exportLocalBackup();
  const written = await writeToGrantedFile(json);
  if (written) return { savedToFile: true, fileName: written };
  downloadBackup(json);
  return { savedToFile: false };
}

async function getHandle(): Promise<FileHandleLike | null> {
  const handle = (await getBackupFileHandle()) as FileHandleLike | undefined;
  return handle && typeof handle.createWritable === 'function' ? handle : null;
}

export async function currentBackupTargetName(): Promise<string | null> {
  const handle = await getHandle();
  return handle?.name ?? null;
}

async function ensurePermission(handle: FileHandleLike, request: boolean): Promise<boolean> {
  try {
    if (handle.queryPermission) {
      const state = await handle.queryPermission({ mode: 'readwrite' });
      if (state === 'granted') return true;
      if (state === 'denied') return false;
    }
    if (request && handle.requestPermission) {
      return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
    }
  } catch {
    return false;
  }
  return false;
}

async function writeToGrantedFile(json: string): Promise<string | null> {
  const handle = await getHandle();
  if (!handle?.createWritable) return null;
  // Auto-saves run without a user gesture, so they only proceed when the
  // permission is still granted; otherwise settings asks to re-confirm it.
  if (!(await ensurePermission(handle, false))) return null;
  const writable = await handle.createWritable();
  await writable.write(new Blob([json], { type: 'application/json' }));
  await writable.close();
  return handle.name;
}

/** Asks the user for a backup file (needs a click) and remembers the handle. */
export async function pickBackupFile(): Promise<string | null> {
  const picker = (window as SaveFilePickerWindow).showSaveFilePicker;
  if (!picker) return null;
  try {
    const handle = await picker({
      suggestedName: backupFileName(),
      types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
    });
    await saveBackupFileHandle(handle);
    await ensurePermission(handle, true);
    const json = await exportLocalBackup();
    await writeToGrantedFile(json);
    return handle.name;
  } catch {
    return null;
  }
}

/** Re-confirms write access after a reload (needs a user gesture). */
export async function reauthorizeBackupFile(): Promise<boolean> {
  const handle = await getHandle();
  if (!handle) return false;
  return ensurePermission(handle, true);
}

/**
 * Runs one automatic snapshot. Returns the target file name, or null when the
 * snapshot could not be written silently (permission lost or no file chosen).
 */
export async function runAutoBackup(): Promise<string | null> {
  const json = await exportLocalBackup();
  return writeToGrantedFile(json);
}

export async function autoBackupTarget(): Promise<string | null> {
  return currentBackupTargetName();
}
