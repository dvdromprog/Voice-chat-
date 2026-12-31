import { loadSettings } from './db';

declare const __APP_VERSION__: string;

export const APP_VERSION: string = __APP_VERSION__;
/** True only inside the packaged desktop/mobile shell, not in a browser tab. */
export const IS_PACKAGED_APP = '__TAURI_INTERNALS__' in window;
export const GITHUB_REPO = 'dvdromprog/Voice-chat-';

export interface UpdateInfo {
  version: string;
  url: string;
  publishedAt: string;
  assets: Array<{ name: string; url: string; size: number }>;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

export async function checkForUpdates(token?: string): Promise<UpdateInfo | null> {
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = 'Bearer ' + token;

  const res = await fetch('https://api.github.com/repos/' + GITHUB_REPO + '/releases/latest', {
    headers,
  });
  if (!res.ok) {
    if (res.status === 404) {
      throw new Error(
        'Релизы не найдены. Для приватного репозитория укажите GitHub-токен в настройках.'
      );
    }
    throw new Error('GitHub API вернул ' + res.status);
  }

  const data = (await res.json()) as {
    tag_name?: string;
    html_url?: string;
    published_at?: string;
    assets?: Array<{ name: string; browser_download_url: string; size: number }>;
  };
  const version = (data.tag_name || '').replace(/^v/, '');
  if (!version || compareVersions(version, APP_VERSION) <= 0) return null;

  return {
    version,
    url: data.html_url || 'https://github.com/' + GITHUB_REPO + '/releases/latest',
    publishedAt: data.published_at || '',
    assets: (data.assets || []).map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      size: a.size,
    })),
  };
}

export async function checkForUpdatesFromSettings(): Promise<UpdateInfo | null> {
  const settings = await loadSettings();
  return checkForUpdates(settings.updates.githubToken || undefined);
}

export async function openExternal(url: string): Promise<void> {
  if (IS_PACKAGED_APP) {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(url);
      return;
    } catch {
      // fall through to browser window
    }
  }
  window.open(url, '_blank', 'noopener');
}
