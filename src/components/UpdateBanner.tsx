import { useEffect, useState } from 'react';
import { AlertTriangle, Download, X } from 'lucide-react';
import {
  APP_VERSION,
  IS_PACKAGED_APP,
  checkForUpdates,
  openExternal,
} from '../lib/updater';
import type { UpdateInfo } from '../lib/updater';
import { loadSettings } from '../lib/db';

const DISMISS_KEY = 'gs-update-dismissed';

export function UpdateBanner() {
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [voiceUnsupported, setVoiceUnsupported] = useState(false);

  useEffect(() => {
    if (
      !window.isSecureContext ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setVoiceUnsupported(true);
    }

    // A browser tab always runs the freshest deploy, so offering an installer there is noise.
    if (!IS_PACKAGED_APP) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const settings = await loadSettings();
          if (!settings.updates.autoCheck) return;
          const info = await checkForUpdates(settings.updates.githubToken || undefined);
          if (
            !cancelled &&
            info &&
            localStorage.getItem(DISMISS_KEY) !== info.version
          ) {
            setUpdate(info);
          }
        } catch {
          // Private repo may require a token; manual check is available in settings
        }
      })();
    }, 4000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  if (!update && !voiceUnsupported) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(0.75rem+env(safe-area-inset-top,0px))] z-[70] flex flex-col items-center gap-2 px-4">
      {update && (
        <div className="pointer-events-auto flex w-full max-w-xl items-center gap-3 rounded-xl border border-[#6366F1]/40 bg-[#131A2E]/95 px-4 py-2.5 shadow-2xl backdrop-blur">
          <div className="min-w-0 flex-1 text-xs text-[#E8EDF4]">
            <span className="font-semibold text-[#A5B4FC]">Gamers Speak {update.version}</span>{' '}
            доступен — у вас {APP_VERSION}.
          </div>
          <button
            type="button"
            onClick={() => void openExternal(update.url)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#6366F1] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4F46E5] transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            Скачать
          </button>
          <button
            type="button"
            onClick={() => {
              localStorage.setItem(DISMISS_KEY, update.version);
              setUpdate(null);
            }}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#8B95A5] hover:bg-white/[0.08] hover:text-white transition-colors"
            title="Позже"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {voiceUnsupported && (
        <div className="pointer-events-auto flex w-full max-w-xl items-center gap-3 rounded-xl border border-[#F59E0B]/40 bg-[#1E1608]/95 px-4 py-2.5 shadow-2xl backdrop-blur">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[#F59E0B]" />
          <div className="min-w-0 flex-1 text-[11px] leading-relaxed text-[#FCD34D]">
            Голосовые функции недоступны: среда не поддерживает WebRTC/getUserMedia. На Linux
            нужен свежий WebKitGTK (≥ 2.44) и GStreamer-плагины; в браузере — HTTPS.
          </div>
          <button
            type="button"
            onClick={() => setVoiceUnsupported(false)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#8B95A5] hover:bg-white/[0.08] hover:text-white transition-colors"
            title="Скрыть"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
