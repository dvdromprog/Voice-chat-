import fs from 'fs';

const file = 'src/components/SettingsModal.tsx';
let src = fs.readFileSync(file, 'utf8');

const networkTab = `            {tab === 'network' && (
              <>
                <section className="space-y-2">
                  <div className="text-xs font-semibold text-[#E8EDF4]">
                    Адрес сигнального сервера
                  </div>
                  <input
                    type="text"
                    value={draftSettings.signalServerUrl}
                    onChange={(e) =>
                      setDraftSettings((prev) => ({
                        ...prev,
                        signalServerUrl: e.target.value,
                      }))
                    }
                    placeholder="wss://your-server.example.com"
                    className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 font-mono text-xs text-[#E8EDF4]"
                  />
                  <p className="text-[11px] leading-relaxed text-[#7D8796]">
                    Нужен нативным приложениям (Windows/Android/Linux) для автоматического поиска
                    собеседников. Пусто = адрес сайта, с которого открыт веб-клиент. Сообщения,
                    ключи и голос всегда идут напрямую P2P — сервер передаёт только рукопожатия
                    WebRTC. Без сервера работает обмен кодами приглашений во вкладке «P2P».
                  </p>
                </section>

                <section className="space-y-2.5 border-t border-white/[0.06] pt-4">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-[#E8EDF4]">
                      Обновления приложения
                    </div>
                    <span className="font-mono text-[11px] text-[#8B95A5]">v{APP_VERSION}</span>
                  </div>
                  <label className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#151A22] px-3 py-2.5 text-xs cursor-pointer">
                    <span className="text-[#D1D8E2]">
                      Автоматически проверять новые версии при запуске
                    </span>
                    <input
                      type="checkbox"
                      checked={draftSettings.updates.autoCheck}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          updates: { ...prev.updates, autoCheck: e.target.checked },
                        }))
                      }
                      className="h-4 w-4 accent-[#3B82F6]"
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs text-[#8B95A5]">
                      GitHub-токен (нужен для приватного репозитория; хранится только на устройстве)
                    </span>
                    <input
                      type="password"
                      value={draftSettings.updates.githubToken}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          updates: { ...prev.updates, githubToken: e.target.value },
                        }))
                      }
                      placeholder="github_pat_… или ghp_…"
                      autoComplete="off"
                      className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 font-mono text-xs text-[#E8EDF4]"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCheckUpdates()}
                      disabled={updateState.checking}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181E27] px-3 py-2 text-xs font-medium text-[#E8EDF4] hover:bg-[#222A36] shrink-0"
                    >
                      {updateState.checking ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      <span>Проверить обновления</span>
                    </button>
                    {updateState.info && (
                      <button
                        type="button"
                        onClick={() => void openExternal(updateState.info!.url)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-3 py-2 text-xs font-semibold text-white hover:bg-[#4F46E5]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Скачать v{updateState.info.version}</span>
                      </button>
                    )}
                  </div>
                  {updateState.msg && (
                    <div className="text-xs text-[#F59E0B]">{updateState.msg}</div>
                  )}
                </section>
              </>
            )}

`;

const reps = [
  [
    "export type SettingsTab = 'audio' | 'ipfs' | 'profile' | 'storage';",
    "export type SettingsTab = 'audio' | 'ipfs' | 'network' | 'profile' | 'storage';",
  ],
  [
`  RefreshCw,
  Shield,
`,
`  RefreshCw,
  Server,
  Shield,
`
  ],
  [
`import { formatBytes, testKuboConnection } from '../lib/ipfs';
`,
`import { formatBytes, testKuboConnection } from '../lib/ipfs';
import { APP_VERSION, checkForUpdates, openExternal } from '../lib/updater';
import type { UpdateInfo } from '../lib/updater';
`
  ],
  [
`  const [confirmRegen, setConfirmRegen] = useState(false);
`,
`  const [confirmRegen, setConfirmRegen] = useState(false);
  const [updateState, setUpdateState] = useState<{
    checking: boolean;
    msg?: string;
    info?: UpdateInfo | null;
  }>({ checking: false });
`
  ],
  [
`  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof Mic }> = [
`,
`  const handleCheckUpdates = async () => {
    setUpdateState({ checking: true });
    try {
      const info = await checkForUpdates(draftSettings.updates.githubToken || undefined);
      setUpdateState({
        checking: false,
        info,
        msg: info ? undefined : 'Установлена последняя версия (' + APP_VERSION + ').',
      });
    } catch (err) {
      setUpdateState({
        checking: false,
        msg: err instanceof Error ? err.message : 'Не удалось проверить обновления.',
      });
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof Mic }> = [
`
  ],
  [
`    { id: 'storage', label: 'Локальная память', icon: Database },
  ];
`,
`    { id: 'network', label: 'Сервер и обновления', icon: Server },
    { id: 'storage', label: 'Локальная память', icon: Database },
  ];
`
  ],
  [
`            {tab === 'storage' && (
`,
networkTab + `            {tab === 'storage' && (
`
  ],
  [
    'volna-backup-',
    'gamers-speak-backup-',
  ],
  [
    'Volna вычисляет настоящий CIDv1',
    'Gamers Speak вычисляет настоящий CIDv1',
  ],
];

for (const [oldStr, newStr] of reps) {
  if (!src.includes(oldStr)) {
    console.error('Pattern not found in ' + file + ':\n' + oldStr.slice(0, 120));
    process.exit(1);
  }
  src = src.replace(oldStr, newStr);
}

fs.writeFileSync(file, src);
console.log('Transformed ' + file);
