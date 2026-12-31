import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Database,
  Palette,
  Download,
  Globe,
  HardDrive,
  Headphones,
  Loader2,
  Mic,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  AUDIO_PRESETS,
  AVATAR_COLORS,
  DEFAULT_IPFS_GATEWAYS,
  THEMES,
} from '../types/volna';
import type {
  AppSettings,
  AudioPreset,
  ThemeId,
  UserProfile,
} from '../types/volna';
import {
  StreamLevelMonitor,
  createMicStream,
  listAudioDevices,
} from '../lib/audio';
import {
  clearMessageCache,
  getStorageStats,
  importLocalBackup,
  wipeAllLocalData,
} from '../lib/db';
import { generateIdentityKeyPair } from '../lib/crypto';
import {
  BACKUP_INTERVAL_OPTIONS,
  currentBackupTargetName,
  pickBackupFile,
  reauthorizeBackupFile,
  saveBackupCopy,
  supportsAutoBackupFile,
} from '../lib/backup';
import { formatBytes, testKuboConnection } from '../lib/ipfs';
import { APP_VERSION, IS_DEV_VERSION, checkForUpdates, openExternal } from '../lib/updater';
import { applyTheme, resolveTheme, systemPrefersLight } from '../lib/theme';
import type { UpdateInfo } from '../lib/updater';

export type SettingsTab = 'audio' | 'appearance' | 'ipfs' | 'network' | 'profile' | 'storage';

interface SettingsModalProps {
  initialTab?: SettingsTab;
  profile: UserProfile;
  settings: AppSettings;
  onClose: () => void;
  onSaveProfile: (profile: UserProfile) => Promise<void>;
  onSaveSettings: (settings: AppSettings) => Promise<void>;
  onDataWipedOrRestored: () => Promise<void>;
}

export function SettingsModal({
  initialTab = 'audio',
  profile,
  settings,
  onClose,
  onSaveProfile,
  onSaveSettings,
  onDataWipedOrRestored,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [draftSettings, setDraftSettings] = useState<AppSettings>(settings);
  const [name, setName] = useState(profile.name);
  const [avatarColor, setAvatarColor] = useState(profile.avatarColor);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [testingMic, setTestingMic] = useState(false);
  const [micDb, setMicDb] = useState(-100);
  const [micNorm, setMicNorm] = useState(0);
  const [kuboState, setKuboState] = useState<{
    testing: boolean;
    ok?: boolean;
    msg?: string;
  }>({ testing: false });
  const [storageStats, setStorageStats] = useState<{
    usageBytes: number;
    quotaBytes: number;
    messageCount: number;
    fileCount: number;
  } | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [confirmCache, setConfirmCache] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [backupTarget, setBackupTarget] = useState<string | null>(null);
  const [updateState, setUpdateState] = useState<{
    checking: boolean;
    msg?: string;
    info?: UpdateInfo | null;
  }>({ checking: false });

  const testStreamRef = useRef<MediaStream | null>(null);
  const testMonitorRef = useRef<StreamLevelMonitor | null>(null);
  const rafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopMicTest = () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    testMonitorRef.current?.stop();
    testMonitorRef.current = null;
    testStreamRef.current?.getTracks().forEach((t) => t.stop());
    testStreamRef.current = null;
    setTestingMic(false);
    setMicDb(-100);
    setMicNorm(0);
  };

  useEffect(() => {
    void listAudioDevices().then((res) => {
      setInputs(res.inputs);
      setOutputs(res.outputs);
    });
    void getStorageStats().then(setStorageStats);
    void currentBackupTargetName().then(setBackupTarget);
    return () => stopMicTest();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleMicTest = async () => {
    if (testingMic) {
      stopMicTest();
      return;
    }
    try {
      const stream = await createMicStream(draftSettings.audio);
      const monitor = new StreamLevelMonitor(stream);
      testStreamRef.current = stream;
      testMonitorRef.current = monitor;
      setTestingMic(true);
      // Refresh device labels after permission grant
      const devs = await listAudioDevices();
      setInputs(devs.inputs);
      setOutputs(devs.outputs);

      const loop = () => {
        if (!testMonitorRef.current) return;
        const { db, normalized } = testMonitorRef.current.getDbLevel();
        setMicDb(db);
        setMicNorm(normalized);
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Нет доступа к микрофону.');
    }
  };

  const selectTheme = (theme: ThemeId) => {
    applyTheme(theme);
    const next: AppSettings = { ...draftSettings, appearance: { ...draftSettings.appearance, theme } };
    setDraftSettings(next);
    void onSaveSettings(next);
  };

  const handleSave = async () => {
    await onSaveSettings(draftSettings);
    const trimmedName = name.trim() || profile.name;
    if (trimmedName !== profile.name || avatarColor !== profile.avatarColor) {
      await onSaveProfile({ ...profile, name: trimmedName, avatarColor });
    }
    setStatusMsg('Настройки сохранены локально.');
    setTimeout(() => setStatusMsg(null), 2200);
  };

  const handleTestKubo = async () => {
    setKuboState({ testing: true });
    const res = await testKuboConnection(draftSettings.ipfs.kuboApiUrl);
    setKuboState({
      testing: false,
      ok: res.ok,
      msg: res.ok ? `Подключено: Kubo ${res.version || ''}` : res.error,
    });
  };

  const handleExportBackup = async () => {
    try {
      const res = await saveBackupCopy();
      setBackupTarget(await currentBackupTargetName());
      setStorageStats(await getStorageStats());
      setStatusMsg(
        res.savedToFile
          ? `Копия сохранена в файл ${res.fileName}.`
          : 'Копия скачана в папку загрузок.'
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Ошибка резервного копирования.');
    }
  };

  const handlePickBackupFile = async () => {
    const name = await pickBackupFile();
    if (!name) {
      setStatusMsg('Файл для автосохранения не выбран.');
      return;
    }
    setBackupTarget(name);
    const next: AppSettings = {
      ...draftSettings,
      backup: { ...draftSettings.backup, fileName: name, lastSavedAt: Date.now() },
    };
    setDraftSettings(next);
    await onSaveSettings(next);
    setStatusMsg(`Автосохранение включено: ${name}.`);
  };

  const handleReauthorizeBackup = async () => {
    const ok = await reauthorizeBackupFile();
    setStatusMsg(ok ? 'Доступ к файлу подтверждён.' : 'Доступ к файлу не выдан.');
  };

  const handleImportBackup = async (file: File) => {
    try {
      const text = await file.text();
      const res = await importLocalBackup(text);
      setStatusMsg(
        `Восстановлено: ${res.groups} групп, ${res.rooms} комнат, ${res.messages} сообщений.`
      );
      await onDataWipedOrRestored();
      const stats = await getStorageStats();
      setStorageStats(stats);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Ошибка импорта.');
    }
  };

  const handleClearCache = async () => {
    await clearMessageCache();
    setConfirmCache(false);
    await onDataWipedOrRestored();
    setStorageStats(await getStorageStats());
    setStatusMsg('Кэш сообщений и файлов очищен. Комнаты, ключи и настройки сохранены.');
  };

  const handleWipeAll = async () => {
    await wipeAllLocalData();
    setConfirmWipe(false);
    await onDataWipedOrRestored();
    onClose();
  };

  const handleRegenKeys = async () => {
    const keys = await generateIdentityKeyPair();
    await onSaveProfile({
      ...profile,
      publicKeyJwk: keys.publicKeyJwk,
      privateKeyJwk: keys.privateKeyJwk,
      fingerprint: keys.fingerprint,
    });
    setConfirmRegen(false);
    setStatusMsg('Сгенерирована новая пара ключей ECDH P-256.');
  };

  const handleCheckUpdates = async () => {
    if (IS_DEV_VERSION) {
      setUpdateState({
        checking: false,
        msg: 'Это локальная сборка без номера версии — проверка обновлений отключена.',
      });
      return;
    }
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

  const tabs: Array<{ id: SettingsTab; label: string; short: string; icon: typeof Mic }> = [
    { id: 'audio', label: 'Аудио и задержка', short: 'Аудио', icon: Headphones },
    { id: 'appearance', label: 'Внешний вид', short: 'Оформление', icon: Palette },
    { id: 'ipfs', label: 'IPFS и файлы', short: 'IPFS', icon: Globe },
    { id: 'profile', label: 'Профиль и ключи', short: 'Профиль', icon: Shield },
    { id: 'network', label: 'Сервер и обновления', short: 'Сервер', icon: Server },
    { id: 'storage', label: 'Локальная память', short: 'Память', icon: Database },
  ];

  const thresholdPct = Math.max(0, Math.min(100, ((draftSettings.audio.vadThresholdDb + 65) / 65) * 100));

  return (
    <div
      className="safe-top fixed inset-0 z-50 flex items-end justify-center bg-scrim p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="safe-bottom flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-white/[0.1] bg-sidebar shadow-2xl sm:rounded-2xl md:max-h-[88vh] md:flex-row">
        {/* Sidebar nav */}
        <nav className="grid shrink-0 grid-cols-2 gap-1 border-b border-line bg-rail p-2 md:flex md:w-56 md:flex-col md:border-b-0 md:border-r md:p-3">
          <div className="hidden px-2.5 pb-2 text-xs font-semibold text-ink-muted md:block">
            Настройки
          </div>
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`flex items-center gap-2 rounded-lg px-2.5 py-2.5 text-xs font-medium transition-colors md:gap-2.5 md:py-2 ${
                  active
                    ? 'bg-surface-hover text-ink'
                    : 'text-ink-muted hover:bg-elevated hover:text-ink'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate md:hidden">{t.short}</span>
                <span className="hidden md:inline">{t.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Body */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-14 items-center justify-between border-b border-line px-5">
            <h2 className="text-sm font-semibold text-ink">
              {tabs.find((t) => t.id === tab)?.label}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-elevated hover:text-ink-strong transition-colors"
              title="Закрыть"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="volna-scroll min-h-0 flex-1 overflow-y-auto p-5 space-y-5">
            {statusMsg && (
              <div className="rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-accent-soft">
                {statusMsg}
              </div>
            )}

            {tab === 'audio' && (
              <>
                <section className="space-y-2.5">
                  <div className="text-xs font-semibold text-ink">
                    Профиль качества Opus (48 кГц)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(Object.keys(AUDIO_PRESETS) as AudioPreset[]).map((key) => {
                      const p = AUDIO_PRESETS[key];
                      const active = draftSettings.audio.preset === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() =>
                            setDraftSettings((prev) => ({
                              ...prev,
                              audio: { ...prev.audio, preset: key },
                            }))
                          }
                          className={`rounded-xl border p-3 text-left transition-colors ${
                            active
                              ? 'border-accent bg-accent/10'
                              : 'border-line bg-surface hover:bg-surface-hover'
                          }`}
                        >
                          <div className="text-xs font-semibold text-ink">{p.label}</div>
                          <div className="mt-0.5 text-[11px] text-ink-muted">{p.description}</div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-xs text-ink-muted">Микрофон</span>
                    <select
                      value={draftSettings.audio.inputDeviceId}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          audio: { ...prev.audio, inputDeviceId: e.target.value },
                        }))
                      }
                      className="w-full rounded-lg border border-line bg-rail px-3 py-2 text-xs text-ink"
                    >
                      <option value="">По умолчанию</option>
                      {inputs.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Микрофон ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-xs text-ink-muted">Вывод звука</span>
                    <select
                      value={draftSettings.audio.outputDeviceId}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          audio: { ...prev.audio, outputDeviceId: e.target.value },
                        }))
                      }
                      className="w-full rounded-lg border border-line bg-rail px-3 py-2 text-xs text-ink"
                    >
                      <option value="">По умолчанию</option>
                      {outputs.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Динамики ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                  </label>
                </section>

                <section className="space-y-2.5 rounded-xl border border-line bg-surface p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-ink">Режим ввода и порог</div>
                    <div className="flex items-center gap-1 rounded-lg bg-rail p-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            audio: { ...prev.audio, inputMode: 'vad' },
                          }))
                        }
                        className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
                          draftSettings.audio.inputMode === 'vad'
                            ? 'bg-surface-hover text-ink-strong'
                            : 'text-ink-muted'
                        }`}
                      >
                        Активация голосом
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            audio: { ...prev.audio, inputMode: 'ptt' },
                          }))
                        }
                        className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
                          draftSettings.audio.inputMode === 'ptt'
                            ? 'bg-surface-hover text-ink-strong'
                            : 'text-ink-muted'
                        }`}
                      >
                        Рация (PTT)
                      </button>
                    </div>
                  </div>

                  {draftSettings.audio.inputMode === 'ptt' ? (
                    <div className="flex items-center justify-between pt-1 text-xs">
                      <span className="text-ink-muted">Клавиша передачи (вне поля ввода)</span>
                      <select
                        value={draftSettings.audio.pttKey}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            audio: { ...prev.audio, pttKey: e.target.value },
                          }))
                        }
                        className="rounded-md border border-line bg-rail px-2.5 py-1 font-mono text-xs text-ink"
                      >
                        <option value="Space">Space</option>
                        <option value="KeyV">V</option>
                        <option value="KeyB">B</option>
                        <option value="ControlRight">Right Ctrl</option>
                      </select>
                    </div>
                  ) : (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between text-xs text-ink-muted">
                        <span>Чувствительность активации</span>
                        <span className="font-mono text-ink tabular-nums">
                          {draftSettings.audio.vadThresholdDb} дБ
                        </span>
                      </div>
                      <div className="relative h-3 w-full overflow-hidden rounded-full bg-rail">
                        <div
                          className="absolute inset-y-0 left-0 bg-live origin-left transition-transform duration-75"
                          style={{ transform: `scaleX(${Math.max(0.01, micNorm)})` }}
                        />
                        <div
                          className="absolute inset-y-0 w-0.5 bg-warn"
                          style={{ left: `${thresholdPct}%` }}
                        />
                      </div>
                      <input
                        type="range"
                        min={-60}
                        max={-15}
                        step={1}
                        value={draftSettings.audio.vadThresholdDb}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            audio: { ...prev.audio, vadThresholdDb: Number(e.target.value) },
                          }))
                        }
                        className="volna-range w-full"
                      />
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      onClick={() => void toggleMicTest()}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors ${
                        testingMic
                          ? 'border-live/40 bg-live/15 text-live-soft'
                          : 'border-line-strong bg-surface-hover text-ink hover:bg-surface-active'
                      }`}
                    >
                      <Mic className="h-3.5 w-3.5" />
                      <span>{testingMic ? 'Стоп тест' : 'Проверить микрофон'}</span>
                    </button>
                    {testingMic && (
                      <span className="font-mono text-xs text-ink-muted tabular-nums">
                        {micDb > -90 ? `${Math.round(micDb)} дБ` : 'Тишина'}
                      </span>
                    )}
                  </div>
                </section>

                <section className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {(
                    [
                      ['echoCancellation', 'Эхоподавление'],
                      ['noiseSuppression', 'Шумоподавление'],
                      ['autoGainControl', 'Автоусиление (AGC)'],
                      ['dtx', 'DTX (экономия в тишине)'],
                      ['fec', 'FEC (коррекция потерь пакетов)'],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2.5 cursor-pointer hover:bg-surface-hover"
                    >
                      <span className="text-ink">{label}</span>
                      <input
                        type="checkbox"
                        checked={draftSettings.audio[key]}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            audio: { ...prev.audio, [key]: e.target.checked },
                          }))
                        }
                        className="h-4 w-4 accent-brand"
                      />
                    </label>
                  ))}
                </section>
              </>
            )}

            {tab === 'appearance' && (
              <>
                <section className="space-y-2.5">
                  <div className="text-xs font-semibold text-ink">Тема оформления</div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {THEMES.map((t) => {
                      const active = draftSettings.appearance.theme === t.id;
                      const [canvas, surface, accent, ink] = t.swatch;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => selectTheme(t.id)}
                          className={`rounded-xl border p-3 text-left transition-colors ${
                            active
                              ? 'border-accent bg-accent/10'
                              : 'border-line bg-surface hover:bg-surface-hover'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <span
                              className="flex h-12 w-16 shrink-0 overflow-hidden rounded-lg border border-line-strong"
                              style={{ background: canvas }}
                            >
                              <span className="h-full w-3.5" style={{ background: surface }} />
                              <span className="flex flex-1 flex-col justify-center gap-1 px-1.5">
                                <span
                                  className="h-1.5 w-3/4 rounded-full"
                                  style={{ background: ink, opacity: 0.85 }}
                                />
                                <span
                                  className="h-1.5 w-1/2 rounded-full"
                                  style={{ background: ink, opacity: 0.35 }}
                                />
                                <span
                                  className="h-1.5 w-2/3 rounded-full"
                                  style={{ background: accent }}
                                />
                              </span>
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                                {t.label}
                                {active && <Check className="h-3.5 w-3.5 text-accent" />}
                              </span>
                              <span className="mt-0.5 block text-[11px] text-ink-muted">
                                {t.hint}
                              </span>
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  <div className="rounded-lg border border-line bg-surface px-3 py-2 text-[11px] leading-relaxed text-ink-muted">
                    {draftSettings.appearance.theme === 'system' ? (
                      <>
                        Система сейчас в {systemPrefersLight() ? 'светлом' : 'тёмном'} режиме —
                        приложение показывает {resolveTheme('system') === 'light' ? 'светлую' : 'тёмную'}{' '}
                        тему и переключается вместе с ОС.
                      </>
                    ) : (
                      <>
                        Тема применяется сразу и сохраняется на этом устройстве. Прозрачная тема —
                        матовое стекло: в браузере она просвечивает фон рабочего стола и неоновую
                        подложку, в нативном приложении — рабочий стол.
                      </>
                    )}
                  </div>
                </section>
              </>
            )}

            {tab === 'ipfs' && (
              <>
                <section className="space-y-2">
                  <div className="text-xs font-semibold text-ink">
                    Публичный IPFS-шлюз
                  </div>
                  <select
                    value={
                      DEFAULT_IPFS_GATEWAYS.includes(draftSettings.ipfs.gatewayUrl)
                        ? draftSettings.ipfs.gatewayUrl
                        : 'custom'
                    }
                    onChange={(e) => {
                      if (e.target.value !== 'custom') {
                        setDraftSettings((prev) => ({
                          ...prev,
                          ipfs: { ...prev.ipfs, gatewayUrl: e.target.value },
                        }));
                      }
                    }}
                    className="w-full rounded-lg border border-line bg-rail px-3 py-2 text-xs text-ink"
                  >
                    {DEFAULT_IPFS_GATEWAYS.map((gw) => (
                      <option key={gw} value={gw}>
                        {gw}
                      </option>
                    ))}
                    <option value="custom">Свой шлюз</option>
                  </select>
                  <input
                    type="text"
                    value={draftSettings.ipfs.gatewayUrl}
                    onChange={(e) =>
                      setDraftSettings((prev) => ({
                        ...prev,
                        ipfs: { ...prev.ipfs, gatewayUrl: e.target.value },
                      }))
                    }
                    placeholder="https://dweb.link/ipfs/"
                    className="w-full rounded-lg border border-line bg-rail px-3 py-2 font-mono text-xs text-ink"
                  />
                  <p className="text-[11px] leading-relaxed text-ink-muted">
                    Gamers Speak вычисляет настоящий CIDv1 (raw SHA-256) прямо в браузере без запуска тяжёлой ноды в оперативной памяти.
                  </p>
                </section>

                <section className="space-y-2.5 border-t border-line pt-4">
                  <div className="text-xs font-semibold text-ink">
                    Локальная IPFS-нода Kubo RPC (необязательно)
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={draftSettings.ipfs.kuboApiUrl}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          ipfs: { ...prev.ipfs, kuboApiUrl: e.target.value },
                        }))
                      }
                      placeholder="http://127.0.0.1:5001"
                      className="flex-1 rounded-lg border border-line bg-rail px-3 py-2 font-mono text-xs text-ink"
                    />
                    <button
                      type="button"
                      onClick={() => void handleTestKubo()}
                      disabled={kuboState.testing}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover shrink-0"
                    >
                      {kuboState.testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>Проверить</span>
                    </button>
                  </div>
                  {kuboState.msg && (
                    <div
                      className={`text-xs ${
                        kuboState.ok ? 'text-live' : 'text-warn'
                      }`}
                    >
                      {kuboState.msg}
                    </div>
                  )}
                  <label className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2.5 text-xs cursor-pointer">
                    <span className="text-ink">Автоматически закреплять файлы в Kubo при отправке</span>
                    <input
                      type="checkbox"
                      checked={draftSettings.ipfs.autoPinToKubo}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          ipfs: { ...prev.ipfs, autoPinToKubo: e.target.checked },
                        }))
                      }
                      className="h-4 w-4 accent-brand"
                    />
                  </label>
                </section>
              </>
            )}

            {tab === 'profile' && (
              <>
                <div className="flex items-center gap-4">
                  <div
                    className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl text-xl font-bold text-ink-strong"
                    style={{ backgroundColor: avatarColor }}
                  >
                    {(name.trim() || profile.name).slice(0, 2).toUpperCase()}
                  </div>
                  <div className="flex-1 space-y-1.5">
                    <label className="block text-xs text-ink-muted">Имя узла</label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      maxLength={32}
                      className="w-full rounded-lg border border-line bg-rail px-3 py-2 text-sm text-ink"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs text-ink-muted">Цвет аватара</div>
                  <div className="flex flex-wrap gap-2">
                    {AVATAR_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setAvatarColor(c)}
                        className={`flex h-8 w-8 items-center justify-center rounded-lg transition-transform ${
                          avatarColor === c ? 'ring-2 ring-ink-strong scale-105' : 'opacity-80 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: c }}
                        aria-label={`Цвет ${c}`}
                      >
                        {avatarColor === c && <Check className="h-4 w-4 text-ink-strong" />}
                      </button>
                    ))}
                  </div>
                </div>

                <section className="rounded-xl border border-line bg-surface p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-ink-muted">Идентификатор узла</span>
                    <span className="font-mono text-ink">{profile.peerId}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-ink-muted">Отпечаток ключа ECDH P-256</span>
                    <span className="font-mono text-live">{profile.fingerprint}</span>
                  </div>
                  <div className="border-t border-line pt-2.5">
                    {!confirmRegen ? (
                      <button
                        type="button"
                        onClick={() => setConfirmRegen(true)}
                        className="inline-flex items-center gap-1.5 text-xs text-ink-muted hover:text-ink-strong transition-colors"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Перегенерировать ключи шифрования</span>
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-warn">Старые личные ключи будут заменены. Продолжить?</span>
                        <button
                          type="button"
                          onClick={() => void handleRegenKeys()}
                          className="rounded-md bg-warn px-2.5 py-1 font-medium text-warn-ink"
                        >
                          Да, обновить
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRegen(false)}
                          className="rounded-md bg-elevated-strong px-2.5 py-1 text-ink"
                        >
                          Отмена
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              </>
            )}

            {tab === 'network' && (
              <>
                <section className="space-y-2">
                  <div className="text-xs font-semibold text-ink">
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
                    className="w-full rounded-lg border border-line bg-rail px-3 py-2 font-mono text-xs text-ink"
                  />
                  <p className="text-[11px] leading-relaxed text-ink-muted">
                    Нужен нативным приложениям (Windows/Android/Linux) для автоматического поиска
                    собеседников. Пусто = адрес сайта, с которого открыт веб-клиент. Сообщения,
                    ключи и голос всегда идут напрямую P2P — сервер передаёт только рукопожатия
                    WebRTC. Без сервера работает обмен кодами приглашений во вкладке «P2P».
                  </p>
                </section>

                <section className="space-y-2.5 border-t border-line pt-4">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-ink">
                      Обновления приложения
                    </div>
                    <span className="font-mono text-[11px] text-ink-muted">v{APP_VERSION}</span>
                  </div>
                  <label className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2.5 text-xs cursor-pointer">
                    <span className="text-ink">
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
                      className="h-4 w-4 accent-brand"
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs text-ink-muted">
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
                      className="w-full rounded-lg border border-line bg-rail px-3 py-2 font-mono text-xs text-ink"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCheckUpdates()}
                      disabled={updateState.checking}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover shrink-0"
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
                        className="inline-flex items-center gap-1.5 rounded-lg bg-accent-hover px-3 py-2 text-xs font-semibold text-white hover:bg-accent-hover"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Скачать v{updateState.info.version}</span>
                      </button>
                    )}
                  </div>
                  {updateState.msg && (
                    <div className="text-xs text-warn">{updateState.msg}</div>
                  )}
                </section>
              </>
            )}

            {tab === 'storage' && (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="rounded-xl border border-line bg-surface p-3">
                    <div className="text-[11px] text-ink-muted">Занято в браузере</div>
                    <div className="mt-1 font-mono text-sm font-semibold text-ink tabular-nums">
                      {storageStats ? formatBytes(storageStats.usageBytes) : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-line bg-surface p-3">
                    <div className="text-[11px] text-ink-muted">Сообщений (E2EE)</div>
                    <div className="mt-1 font-mono text-sm font-semibold text-ink tabular-nums">
                      {storageStats ? storageStats.messageCount : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-line bg-surface p-3">
                    <div className="text-[11px] text-ink-muted">Файлов в кэше</div>
                    <div className="mt-1 font-mono text-sm font-semibold text-ink tabular-nums">
                      {storageStats ? storageStats.fileCount : '—'}
                    </div>
                  </div>
                </div>

                <label className="flex items-center justify-between rounded-xl border border-line bg-surface p-3.5 text-xs cursor-pointer">
                  <div>
                    <div className="font-medium text-ink">
                      Использовать эфемерный сигналинг для поиска собеседников
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-muted">
                      Передаёт только WebRTC-рукопожатия. Сообщения, ключи и файлы идут напрямую P2P.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draftSettings.useSignalingRelay}
                    onChange={(e) =>
                      setDraftSettings((prev) => ({
                        ...prev,
                        useSignalingRelay: e.target.checked,
                      }))
                    }
                    className="ml-3 h-4 w-4 shrink-0 accent-brand"
                  />
                </label>

                <div className="space-y-3 rounded-xl border border-line bg-surface p-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-ink">
                        Автосохранение резервной копии
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-ink-muted">
                        Чаты, каналы, ключи и настройки в одном файле. Хост комнаты хранит историю
                        у себя, эта копия — ваша личная страховка.
                        {settings.backup.lastSavedAt
                          ? ` Последнее сохранение: ${new Date(settings.backup.lastSavedAt).toLocaleString('ru-RU')}.`
                          : ' Копий ещё не было.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={draftSettings.backup.autoEnabled}
                      aria-label="Автосохранение резервной копии"
                      onClick={() =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          backup: { ...prev.backup, autoEnabled: !prev.backup.autoEnabled },
                        }))
                      }
                      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                        draftSettings.backup.autoEnabled ? 'bg-live' : 'bg-elevated-strong'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
                          draftSettings.backup.autoEnabled ? 'left-[22px]' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>

                  {draftSettings.backup.autoEnabled && (
                    <div className="space-y-2.5 border-t border-line pt-2.5">
                      <label className="flex items-center justify-between gap-3 text-[11px] text-ink-muted">
                        <span>Сохранять каждые</span>
                        <select
                          value={draftSettings.backup.intervalMinutes}
                          onChange={(e) =>
                            setDraftSettings((prev) => ({
                              ...prev,
                              backup: {
                                ...prev.backup,
                                intervalMinutes: Number(e.target.value),
                              },
                            }))
                          }
                          className="rounded-lg border border-line bg-rail px-2.5 py-1.5 text-xs text-ink"
                        >
                          {BACKUP_INTERVAL_OPTIONS.map((m) => (
                            <option key={m} value={m}>
                              {m < 60 ? `${m} мин` : m === 60 ? '1 час' : `${m / 60} ч`}
                            </option>
                          ))}
                        </select>
                      </label>

                      {supportsAutoBackupFile() ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handlePickBackupFile()}
                            className="rounded-lg border border-live/40 bg-live/10 px-3 py-1.5 text-xs font-medium text-live-soft hover:bg-live/20 transition-colors"
                          >
                            {backupTarget ? 'Сменить файл' : 'Выбрать файл для копий'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleReauthorizeBackup()}
                            className="rounded-lg border border-white/[0.1] bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover transition-colors"
                          >
                            Подтвердить доступ
                          </button>
                          <span className="truncate font-mono text-[11px] text-ink-muted">
                            {backupTarget || 'файл не выбран'}
                          </span>
                        </div>
                      ) : (
                        <p className="text-[11px] leading-relaxed text-ink-muted">
                          Этот браузер не даёт писать в файл без запроса — каждая копия будет
                          скачиваться в папку загрузок. В приложении для Android/десктопа файл
                          обновляется на месте.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportBackup()}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/[0.1] bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-surface-hover transition-colors"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Сохранить копию в файл</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/[0.1] bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-surface-hover transition-colors"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Восстановить из файла</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImportBackup(f);
                      e.target.value = '';
                    }}
                  />
                </div>

                <div className="border-t border-line pt-4">
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-warn/25 bg-warn/5 p-3.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-warn-soft">
                        <Database className="h-3.5 w-3.5" />
                        <span>Очистить кэш</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-ink-muted">
                        Удалит сообщения и файлы с этого компьютера. Комнаты, ключи, профиль и
                        настройки останутся на месте. Историю можно снова получить у хоста комнаты.
                      </p>
                    </div>
                    {!confirmCache ? (
                      <button
                        type="button"
                        onClick={() => setConfirmCache(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-warn/20 px-3 py-2 text-xs font-medium text-warn-soft hover:bg-warn/30 shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Очистить</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleClearCache()}
                          className="rounded-lg bg-warn px-3 py-1.5 text-xs font-medium text-warn-ink"
                        >
                          Подтвердить
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmCache(false)}
                          className="rounded-lg bg-elevated-strong px-2.5 py-1.5 text-xs text-ink"
                        >
                          Отмена
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="border-t border-line pt-4">
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger/5 p-3.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-danger-soft">
                        <HardDrive className="h-3.5 w-3.5" />
                        <span>Очистить все локальные данные</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-ink-muted">
                        Удалит историю, комнаты, кэш файлов и ключи на этом компьютере.
                      </p>
                    </div>
                    {!confirmWipe ? (
                      <button
                        type="button"
                        onClick={() => setConfirmWipe(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-danger/20 px-3 py-2 text-xs font-medium text-danger-soft hover:bg-danger/30 shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Удалить</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleWipeAll()}
                          className="rounded-lg bg-danger px-3 py-1.5 text-xs font-medium text-white"
                        >
                          Подтвердить
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmWipe(false)}
                          className="rounded-lg bg-elevated-strong px-2.5 py-1.5 text-xs text-ink"
                        >
                          Отмена
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-xs font-medium text-ink-muted hover:text-ink-strong transition-colors"
            >
              Закрыть
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover transition-colors"
            >
              Сохранить
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
