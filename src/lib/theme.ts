import type { ThemeId } from '../types/volna';

export type ResolvedTheme = 'dark' | 'light' | 'darkblue' | 'transparent';

/** Chrome/WebView address bar colour per theme. */
const THEME_COLOR: Record<ResolvedTheme, string> = {
  dark: '#0e1116',
  light: '#ffffff',
  darkblue: '#060c1a',
  transparent: '#0b1020',
};

const LIGHT_QUERY = '(prefers-color-scheme: light)';

export function systemPrefersLight(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(LIGHT_QUERY).matches;
}

export function resolveTheme(theme: ThemeId): ResolvedTheme {
  if (theme === 'system') return systemPrefersLight() ? 'light' : 'dark';
  return theme;
}

/**
 * Applies a theme to the document. The mirror in localStorage lets index.html
 * paint the right colours before React mounts.
 */
export function applyTheme(theme: ThemeId): ResolvedTheme {
  const resolved = resolveTheme(theme);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.classList.toggle('dark', resolved !== 'light');
  root.style.colorScheme = resolved === 'light' ? 'light' : 'dark';

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLOR[resolved]);

  try {
    localStorage.setItem('gs-theme', theme);
  } catch {
    // Private mode without storage: the theme still applies for this session.
  }
  return resolved;
}

/** Re-applies the theme whenever the OS scheme changes (only matters for 'system'). */
export function watchSystemTheme(theme: ThemeId, onChange: (resolved: ResolvedTheme) => void) {
  if (theme !== 'system') return () => {};
  const query = window.matchMedia(LIGHT_QUERY);
  const handler = () => onChange(applyTheme('system'));
  query.addEventListener('change', handler);
  return () => query.removeEventListener('change', handler);
}
