import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {execFileSync} from 'child_process';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

const pkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8')
) as {version: string};

function parseVersion(value: string): number[] {
  return value
    .replace(/^v/, '')
    .split(/[.+-]/)
    .map((part) => parseInt(part, 10) || 0);
}

function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function latestGitTagVersion(): string | null {
  try {
    const tags = execFileSync('git', ['tag', '--list', 'v[0-9]*'], {
      cwd: __dirname,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\n')
      .map((tag) => tag.trim())
      .filter(Boolean);
    return tags.reduce<string | null>(
      (best, tag) => (best === null || compareVersions(tag, best) > 0 ? tag : best),
      null
    );
  } catch {
    return null;
  }
}

// Releases are cut by CI from git tags, while package.json keeps the in-tree
// base version. Taking the higher of the two keeps a local build from claiming
// to be older than the release it was built from (which produced a false
// "update available" banner).
function resolveAppVersion(): string {
  const fromPkg = pkg.version || '0.0.0';
  const fromTag = latestGitTagVersion();
  return fromTag && compareVersions(fromTag, fromPkg) > 0 ? fromTag.replace(/^v/, '') : fromPkg;
}

export default defineConfig(() => {
  return {
    // Relative base so the same build works from file-based shells (Tauri) and any subpath.
    base: './',
    define: {
      __APP_VERSION__: JSON.stringify(resolveAppVersion()),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      target: 'es2022',
      reportCompressedSize: false,
    },
    server: {
      // Extra hosts allowed to reach the dev server, e.g.
      // VITE_ALLOWED_HOSTS=".example.dev,localhost".
      allowedHosts: process.env.VITE_ALLOWED_HOSTS
        ? process.env.VITE_ALLOWED_HOSTS.split(',').map((h) => h.trim())
        : undefined,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
