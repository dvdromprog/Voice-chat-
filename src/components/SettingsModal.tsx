import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Cpu,
  Database,
  Download,
  Globe,
  HardDrive,
  Headphones,
  History,
  Loader2,
  Mic,
  Palette,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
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
  DEFAULT_SETTINGS,
} from '../types/volna';
import type {
  AppSettings,
  AudioPreset,
  UserProfile,
} from '../types/volna';
import {
  StreamLevelMonitor,
  createMicStream,
  listAudioDevices,
} from '../lib/audio';
import {
  createSnapshot,
  deleteSnapshot,
  exportLocalBackup,
  getStorageStats,
  importLocalBackup,
  listSnapshots,
  pruneSnapshots,
  restoreSnapshot,
  snapshotToJson,
  wipeAllLocalData,
} from '../lib/db';
import type { SnapshotMeta } from '../lib/db';
import {
  BACKUP_SCOPE_FIELDS,
  describeInterval,
  formatSnapshotStamp,
  isScopeEmpty,
  saveJsonFile,
  scopeSummary,
  snapshotFileName,
} from '../lib/backup';
import { generateIdentityKeyPair } from '../lib/crypto';
import { countIceServerKinds, probeIceServers } from '../lib/ice';
import { normalizeSfuUrl, probeSfuServer } from '../lib/sfu';
import type { SfuHealth } from '../lib/sfu';
import { analyzeDeviceWithBattery } from '../lib/device';
import type { DeviceAnalysis } from '../lib/device';
import type { IceProbeResult } from '../lib/ice';
import { BRAND_LOGOS, brandLogoUrl } from '../lib/brand';
import { formatBytes, testKuboConnection } from '../lib/ipfs';
import {
  APP_VERSION,
  IS_PACKAGED_APP,
  checkForUpdates,
  openExternal,
} from '../lib/updater';
import type { UpdateInfo } from '../lib/updater';

export type SettingsTab =
  | 'audio'
  | 'logo'
  | 'ipfs'
  | 'network'
  | 'sfu'
  | 'profile'
  | 'storage';

interface SettingsModalProps {
  initialTab?: SettingsTab;
  profile: UserProfile;
  settings: AppSettings;
  onClose: () => void;
  onSaveProfile: (profile: UserProfile) => Promise<void>;
  onSaveSettings: (settings: AppSettings) => Promise<void>;
  onDataWipedOrRestored: () => Promise<void>;
  device?: DeviceAnalysis | null;
}

export function SettingsModal({
  initialTab = 'audio',
  profile,
  settings,
  onClose,
  onSaveProfile,
  onSaveSettings,
  onDataWipedOrRestored,
  device = null,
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
    backupCount: number;
    backupBytes: number;
  } | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [snapshotBusy, setSnapshotBusy] = useState(false);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [statusMsg, setStatusMessage] = useState<string | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  // Один таймер на все сообщения: иначе старое «Сохранить» гасит свежий статус.
  const setStatusMsg = (message: string | null, ttl = 3200) => {
    if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = null;
    setStatusMessage(message);
    if (message) {
      statusTimerRef.current = window.setTimeout(() => {
        setStatusMessage(null);
        statusTimerRef.current = null;
      }, ttl);
    }
  };
  const [iceText, setIceText] = useState(() => settings.iceServers.join('\n'));
  const [iceProbe, setIceProbe] = useState<{
    running: boolean;
    result?: IceProbeResult;
  }>({ running: false });
  const [sfuProbe, setSfuProbe] = useState<{ running: boolean; ok?: boolean; msg?: string; health?: SfuHealth }>(
    { running: false }
  );
  const [localDevice, setLocalDevice] = useState<DeviceAnalysis | null>(device);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [updateState, setUpdateState] = useState<{
    checking: boolean;
    msg?: string;
    info?: UpdateInfo | null;
  }>({ checking: false });

  useEffect(() => {
    if (device) setLocalDevice(device);
  }, [device]);

  const handleProbeSfu = async () => {
    const url = draftSettings.sfu.url.trim();
    if (!normalizeSfuUrl(url)) {
      setSfuProbe({ running: false, ok: false, msg: 'Впишите адрес вида https://sfu.example.com' });
      return;
    }
    setSfuProbe({ running: true });
    try {
      const health = await probeSfuServer(url);
      setDraftSettings((prev) => ({ ...prev, sfu: { ...prev.sfu, url: normalizeSfuUrl(url) ?? url, maxPeers: health.maxPeersPerRoom } }));
      setSfuProbe({
        running: false,
        ok: true,
        health,
        msg: health.authRequired && !draftSettings.sfu.token.trim()
          ? 'Сервер требует токен — впишите SFU_TOKEN ниже.'
          : `Сервер отвечает: комнат ${health.rooms}, участников ${health.peers}, лимит ${health.maxPeersPerRoom}.`,
      });
    } catch (err) {
      setSfuProbe({
        running: false,
        ok: false,
        msg: err instanceof Error ? err.message : 'Сервер не ответил',
      });
    }
  };

  const handleRefreshDevice = async () => {
    setLocalDevice(await analyzeDeviceWithBattery());
  };

  const updateIceText = (text: string) => {
    setIceText(text);
    setDraftSettings((prev) => ({
      ...prev,
      iceServers: text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    }));
    setIceProbe({ running: false });
  };

  const runIceProbe = async () => {
    setIceProbe({ running: true });
    const result = await probeIceServers(iceText.split('\n'));
    setIceProbe({ running: false, result });
  };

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
    return () => stopMicTest();
  }, []);

  useEffect(() => {
    if (tab !== 'storage') return;
    void refreshSnapshots();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Keep the active tab visible in the horizontally scrollable strip on phones
  useEffect(() => {
    document
      .getElementById(`settings-tab-${tab}`)
      ?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [tab]);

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

  const handleSave = async () => {
    await onSaveSettings(draftSettings);
    const trimmedName = name.trim() || profile.name;
    if (trimmedName !== profile.name || avatarColor !== profile.avatarColor) {
      await onSaveProfile({ ...profile, name: trimmedName, avatarColor });
    }
    setStatusMsg('Настройки сохранены локально.', 2200);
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

  const refreshSnapshots = async () => {
    const [list, stats] = await Promise.all([listSnapshots(), getStorageStats()]);
    setSnapshots(list);
    setStorageStats(stats);
  };

  const handleExportBackup = async () => {
    try {
      const { json, omittedFileBytes } = await exportLocalBackup(draftSettings.backup.scope);
      const res = await saveJsonFile(snapshotFileName(Date.now()), json);
      setStatusMsg(
        res === 'cancelled'
          ? 'Сохранение отменено.'
          : `Резервная копия сохранена в файл${omittedFileBytes ? ` (файлы кэша ${formatBytes(omittedFileBytes)} не включены — слишком большой объём)` : ''}.`
      );
    } catch (err) {
      setStatusMsg(
        err instanceof Error ? `Не удалось сохранить файл: ${err.message}` : 'Не удалось сохранить файл.'
      );
    }
  };

  const handleCreateSnapshot = async () => {
    setSnapshotBusy(true);
    try {
      const meta = await createSnapshot('manual', draftSettings.backup.scope);
      const removed = await pruneSnapshots(draftSettings.backup.keep);
      await onSaveSettings({
        ...settings,
        backup: { ...settings.backup, lastSavedAt: meta.createdAt },
      });
      await refreshSnapshots();
      setStatusMsg(
        `Копия сохранена: ${meta.messages} сообщений, ${formatBytes(meta.bytes)}${
          removed ? `, удалено старых: ${removed}` : ''
        }.`
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Не удалось создать копию.');
    } finally {
      setSnapshotBusy(false);
    }
  };

  const handleDownloadSnapshot = async (meta: SnapshotMeta) => {
    try {
      const { json, omittedFileBytes } = await snapshotToJson(meta.id);
      const res = await saveJsonFile(snapshotFileName(meta.createdAt), json);
      setStatusMsg(
        res === 'cancelled'
          ? 'Сохранение отменено.'
          : `Копия сохранена в файл${omittedFileBytes ? ` (без файлов кэша: ${formatBytes(omittedFileBytes)})` : ''}.`
      );
    } catch (err) {
      setStatusMsg(
        err instanceof Error ? `Не удалось сохранить файл: ${err.message}` : 'Не удалось сохранить файл.'
      );
    }
  };

  const handleRestoreSnapshot = async (meta: SnapshotMeta) => {
    setSnapshotBusy(true);
    try {
      const res = await restoreSnapshot(meta.id);
      setConfirmRestoreId(null);
      setStatusMsg(
        `Восстановлено из копии: ${res.groups} групп, ${res.rooms} комнат, ${res.messages} сообщений, ${res.files} файлов.`
      );
      await onDataWipedOrRestored();
      await refreshSnapshots();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Ошибка восстановления.');
    } finally {
      setSnapshotBusy(false);
    }
  };

  const handleDeleteSnapshot = async (meta: SnapshotMeta) => {
    await deleteSnapshot(meta.id);
    setConfirmRestoreId(null);
    await refreshSnapshots();
    setStatusMsg('Копия удалена из памяти.');
  };

  const handleImportBackup = async (file: File) => {
    try {
      const text = await file.text();
      const res = await importLocalBackup(text);
      setStatusMsg(
        `Восстановлено: ${res.groups} групп, ${res.rooms} комнат, ${res.messages} сообщений, ${res.files} файлов.`
      );
      await onDataWipedOrRestored();
      const stats = await getStorageStats();
      setStorageStats(stats);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Ошибка импорта.');
    }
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
    { id: 'audio', label: 'Аудио и задержка', icon: Headphones },
    { id: 'logo', label: 'Логотип', icon: Palette },
    { id: 'ipfs', label: 'IPFS и файлы', icon: Globe },
    { id: 'profile', label: 'Профиль и ключи', icon: Shield },
    { id: 'network', label: 'Сервер и обновления', icon: Server },
    { id: 'sfu', label: 'Свой SFU', icon: Radio },
    { id: 'storage', label: 'Локальная память', icon: Database },
  ];

  const thresholdPct = Math.max(0, Math.min(100, ((draftSettings.audio.vadThresholdDb + 65) / 65) * 100));

  return (
    <div
      className="safe-overlay fixed inset-0 z-50 flex items-stretch justify-center bg-black/70 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-3xl flex-col overflow-hidden border-white/[0.1] bg-[#11151B] shadow-2xl sm:h-auto sm:max-h-[88vh] sm:rounded-2xl sm:border md:flex-row">
        {/* Sidebar nav */}
        <nav className="volna-scroll flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-white/[0.07] bg-[#0B0E13] p-2 sm:p-3 md:w-56 md:flex-col md:border-b-0 md:border-r">
          <div className="hidden px-2.5 pb-2 text-xs font-semibold text-[#8B95A5] md:block">
            Настройки
          </div>
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                id={`settings-tab-${t.id}`}
                type="button"
                onClick={() => setTab(t.id)}
                className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 sm:gap-2.5 ${
                  active
                    ? 'bg-[#1D2430] text-[#E8EDF4]'
                    : 'text-[#8B95A5] hover:bg-white/[0.04] hover:text-[#E8EDF4]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Body */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex h-14 items-center justify-between border-b border-white/[0.07] px-5">
            <h2 className="text-sm font-semibold text-[#E8EDF4]">
              {tabs.find((t) => t.id === tab)?.label}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[#8B95A5] hover:bg-white/[0.06] hover:text-white transition-colors"
              title="Закрыть"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="volna-scroll min-h-0 flex-1 overflow-y-auto p-4 space-y-4 sm:p-5 sm:space-y-5">
            {statusMsg && (
              <div className="rounded-lg border border-[#3B82F6]/30 bg-[#3B82F6]/10 px-3 py-2 text-xs text-[#93C5FD]">
                {statusMsg}
              </div>
            )}

            {tab === 'audio' && (
              <>
                <section className="space-y-2.5">
                  <div className="text-xs font-semibold text-[#E8EDF4]">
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
                              ? 'border-[#3B82F6] bg-[#3B82F6]/10'
                              : 'border-white/[0.07] bg-[#151A22] hover:bg-[#1A202A]'
                          }`}
                        >
                          <div className="text-xs font-semibold text-[#E8EDF4]">{p.label}</div>
                          <div className="mt-0.5 text-[11px] text-[#8B95A5]">{p.description}</div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-xs text-[#8B95A5]">Микрофон</span>
                    <select
                      value={draftSettings.audio.inputDeviceId}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          audio: { ...prev.audio, inputDeviceId: e.target.value },
                        }))
                      }
                      className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 text-xs text-[#E8EDF4]"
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
                    <span className="text-xs text-[#8B95A5]">Вывод звука</span>
                    <select
                      value={draftSettings.audio.outputDeviceId}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          audio: { ...prev.audio, outputDeviceId: e.target.value },
                        }))
                      }
                      className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 text-xs text-[#E8EDF4]"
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

                <section className="space-y-2.5 rounded-xl border border-white/[0.07] bg-[#151A22] p-3.5">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="text-xs font-semibold text-[#E8EDF4]">Режим ввода и порог</div>
                    <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0B0E13] p-0.5 sm:flex sm:items-center">
                      <button
                        type="button"
                        onClick={() =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            audio: { ...prev.audio, inputMode: 'vad' },
                          }))
                        }
                        className={`px-2.5 py-1.5 text-[11px] font-medium rounded-md transition-colors sm:py-1 ${
                          draftSettings.audio.inputMode === 'vad'
                            ? 'bg-[#1F2735] text-white'
                            : 'text-[#8B95A5]'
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
                        className={`px-2.5 py-1.5 text-[11px] font-medium rounded-md transition-colors sm:py-1 ${
                          draftSettings.audio.inputMode === 'ptt'
                            ? 'bg-[#1F2735] text-white'
                            : 'text-[#8B95A5]'
                        }`}
                      >
                        Рация (PTT)
                      </button>
                    </div>
                  </div>

                  {draftSettings.audio.inputMode === 'ptt' ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                      <span className="text-[#8B95A5]">Клавиша передачи (вне поля ввода)</span>
                      <select
                        value={draftSettings.audio.pttKey}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            audio: { ...prev.audio, pttKey: e.target.value },
                          }))
                        }
                        className="rounded-md border border-white/[0.08] bg-[#0B0E13] px-2.5 py-1 font-mono text-xs text-[#E8EDF4]"
                      >
                        <option value="Space">Space</option>
                        <option value="KeyV">V</option>
                        <option value="KeyB">B</option>
                        <option value="ControlRight">Right Ctrl</option>
                      </select>
                    </div>
                  ) : (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between text-xs text-[#8B95A5]">
                        <span>Чувствительность активации</span>
                        <span className="font-mono text-[#E8EDF4] tabular-nums">
                          {draftSettings.audio.vadThresholdDb} дБ
                        </span>
                      </div>
                      <div className="relative h-3 w-full overflow-hidden rounded-full bg-[#0B0E13]">
                        <div
                          className="absolute inset-y-0 left-0 bg-[#22C55E] origin-left transition-transform duration-75"
                          style={{ transform: `scaleX(${Math.max(0.01, micNorm)})` }}
                        />
                        <div
                          className="absolute inset-y-0 w-0.5 bg-[#F59E0B]"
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
                          ? 'border-[#22C55E]/40 bg-[#22C55E]/15 text-[#86EFAC]'
                          : 'border-white/[0.1] bg-[#1C222D] text-[#E8EDF4] hover:bg-[#252D3B]'
                      }`}
                    >
                      <Mic className="h-3.5 w-3.5" />
                      <span>{testingMic ? 'Стоп тест' : 'Проверить микрофон'}</span>
                    </button>
                    {testingMic && (
                      <span className="font-mono text-xs text-[#8B95A5] tabular-nums">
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
                      className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#151A22] px-3 py-2.5 cursor-pointer hover:bg-[#19202A]"
                    >
                      <span className="text-[#D1D8E2]">{label}</span>
                      <input
                        type="checkbox"
                        checked={draftSettings.audio[key]}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            audio: { ...prev.audio, [key]: e.target.checked },
                          }))
                        }
                        className="h-4 w-4 accent-[#3B82F6]"
                      />
                    </label>
                  ))}
                </section>
              </>
            )}

            {tab === 'ipfs' && (
              <>
                <section className="space-y-2">
                  <div className="text-xs font-semibold text-[#E8EDF4]">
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
                    className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 text-xs text-[#E8EDF4]"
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
                    className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 font-mono text-xs text-[#E8EDF4]"
                  />
                  <p className="text-[11px] leading-relaxed text-[#7D8796]">
                    Gamers Speak вычисляет настоящий CIDv1 (raw SHA-256) прямо в браузере без запуска тяжёлой ноды в оперативной памяти.
                  </p>
                </section>

                <section className="space-y-2.5 border-t border-white/[0.06] pt-4">
                  <div className="text-xs font-semibold text-[#E8EDF4]">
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
                      className="flex-1 rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 font-mono text-xs text-[#E8EDF4]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleTestKubo()}
                      disabled={kuboState.testing}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181E27] px-3 py-2 text-xs font-medium text-[#E8EDF4] hover:bg-[#222A36] shrink-0"
                    >
                      {kuboState.testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>Проверить</span>
                    </button>
                  </div>
                  {kuboState.msg && (
                    <div
                      className={`text-xs ${
                        kuboState.ok ? 'text-[#22C55E]' : 'text-[#F59E0B]'
                      }`}
                    >
                      {kuboState.msg}
                    </div>
                  )}
                  <label className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#151A22] px-3 py-2.5 text-xs cursor-pointer">
                    <span className="text-[#D1D8E2]">Автоматически закреплять файлы в Kubo при отправке</span>
                    <input
                      type="checkbox"
                      checked={draftSettings.ipfs.autoPinToKubo}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          ipfs: { ...prev.ipfs, autoPinToKubo: e.target.checked },
                        }))
                      }
                      className="h-4 w-4 accent-[#3B82F6]"
                    />
                  </label>
                </section>
              </>
            )}

            {tab === 'logo' && (
              <>
                <section className="space-y-2.5">
                  <div className="text-xs font-semibold text-[#E8EDF4]">
                    Значок приложения
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {BRAND_LOGOS.map((logo) => {
                      const active = draftSettings.logo === logo.id;
                      return (
                        <button
                          key={logo.id}
                          type="button"
                          onClick={() =>
                            setDraftSettings((prev) => ({ ...prev, logo: logo.id }))
                          }
                          className={`rounded-xl border p-3 text-left transition-colors ${
                            active
                              ? 'border-[#3B82F6] bg-[#3B82F6]/10'
                              : 'border-white/[0.07] bg-[#151A22] hover:bg-[#1A202A]'
                          }`}
                        >
                          <div className="flex h-20 items-center justify-center rounded-lg bg-[#0B0E13]">
                            <img
                              src={brandLogoUrl(logo.id)}
                              alt={logo.name}
                              className="h-14 w-14"
                            />
                          </div>
                          <div className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-[#E8EDF4]">
                            <span>{logo.name}</span>
                            {active && <Check className="h-3.5 w-3.5 text-[#3B82F6]" />}
                          </div>
                          <div className="mt-0.5 text-[11px] leading-snug text-[#8B95A5]">
                            {logo.description}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-2 rounded-xl border border-white/[0.07] bg-[#151A22] p-3.5">
                  <div className="text-xs font-semibold text-[#E8EDF4]">
                    Так значок выглядит в левом рельсе
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#151B24]">
                      <img src={brandLogoUrl(draftSettings.logo)} alt="" className="h-7 w-7" />
                    </span>
                    <span className="text-[11px] leading-snug text-[#8B95A5]">
                      Настоящий размер — 28 px. Значок применяется после «Сохранить»
                      и остаётся при следующем запуске.
                    </span>
                  </div>
                </section>
              </>
            )}

            {tab === 'profile' && (
              <>
                <div className="flex items-center gap-4">
                  <div
                    className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl text-xl font-bold text-white"
                    style={{ backgroundColor: avatarColor }}
                  >
                    {(name.trim() || profile.name).slice(0, 2).toUpperCase()}
                  </div>
                  <div className="flex-1 space-y-1.5">
                    <label className="block text-xs text-[#8B95A5]">Имя узла</label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      maxLength={32}
                      className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 text-sm text-[#E8EDF4]"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs text-[#8B95A5]">Цвет аватара</div>
                  <div className="grid grid-cols-8 gap-1.5">
                    {AVATAR_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setAvatarColor(c)}
                        className={`flex aspect-square w-full items-center justify-center rounded-lg transition-transform ${
                          avatarColor === c ? 'ring-2 ring-white scale-105' : 'opacity-80 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: c }}
                        aria-label={`Цвет ${c}`}
                      >
                        {avatarColor === c && <Check className="h-4 w-4 text-white" />}
                      </button>
                    ))}
                  </div>
                </div>

                <section className="rounded-xl border border-white/[0.07] bg-[#151A22] p-3.5 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="text-[#8B95A5]">Идентификатор узла</span>
                    <span className="min-w-0 break-all font-mono text-[#E8EDF4]">{profile.peerId}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="text-[#8B95A5]">Отпечаток ключа ECDH P-256</span>
                    <span className="min-w-0 break-all font-mono text-[#22C55E]">{profile.fingerprint}</span>
                  </div>
                  <div className="border-t border-white/[0.06] pt-2.5">
                    {!confirmRegen ? (
                      <button
                        type="button"
                        onClick={() => setConfirmRegen(true)}
                        className="inline-flex items-center gap-1.5 text-xs text-[#8B95A5] hover:text-white transition-colors"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Перегенерировать ключи шифрования</span>
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[#F59E0B]">Старые личные ключи будут заменены. Продолжить?</span>
                        <button
                          type="button"
                          onClick={() => void handleRegenKeys()}
                          className="rounded-md bg-[#F59E0B] px-2.5 py-1 font-medium text-[#111]"
                        >
                          Да, обновить
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRegen(false)}
                          className="rounded-md bg-white/[0.08] px-2.5 py-1 text-[#E8EDF4]"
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
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-[#E8EDF4]">
                      STUN / TURN серверы
                    </div>
                    <span className="font-mono text-[11px] text-[#8B95A5]">
                      STUN {countIceServerKinds(iceText.split('\n')).stun} · TURN{' '}
                      {countIceServerKinds(iceText.split('\n')).turn}
                    </span>
                  </div>
                  <textarea
                    value={iceText}
                    onChange={(e) => updateIceText(e.target.value)}
                    rows={6}
                    spellCheck={false}
                    className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 font-mono text-[11px] leading-relaxed text-[#E8EDF4]"
                  />
                  <p className="text-[11px] leading-relaxed text-[#7D8796]">
                    По одной записи в строке. TURN требует логин и пароль через пробел:{' '}
                    <code className="text-[#93C5FD]">turn:host:3478 логин пароль</code>. Без TURN
                    звонок соединяется только если NAT пропускает прямой UDP — за строгим NAT
                    или корпоративным файрволом нужен релей (свой coturn или провайдер TURN).
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void runIceProbe()}
                      disabled={iceProbe.running}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181E27] px-3 py-2 text-xs font-medium text-[#E8EDF4] hover:bg-[#222A36] disabled:opacity-60"
                    >
                      {iceProbe.running ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Globe className="h-3.5 w-3.5" />
                      )}
                      Проверить
                    </button>
                    <button
                      type="button"
                      onClick={() => updateIceText(DEFAULT_SETTINGS.iceServers.join('\n'))}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181E27] px-3 py-2 text-xs font-medium text-[#8B95A5] hover:bg-[#222A36]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      По умолчанию
                    </button>
                  </div>
                  {iceProbe.result && (
                    <p
                      className={`text-[11px] leading-relaxed ${
                        iceProbe.result.error || !iceProbe.result.relay
                          ? 'text-[#F59E0B]'
                          : 'text-[#22C55E]'
                      }`}
                    >
                      {iceProbe.result.error
                        ? iceProbe.result.error
                        : iceProbe.result.relay
                          ? 'Релейный (TURN) кандидат получен — звонки пройдут даже за строгим NAT.'
                          : iceProbe.result.srflx
                            ? 'STUN отвечает, TURN не отвечает: прямой P2P обычно работает, но за симметричным NAT соединения не будет.'
                            : 'Кандидаты не собраны: проверьте адреса и доступ к сети.'}
                    </p>
                  )}
                </section>

                <section className="space-y-2.5 border-t border-white/[0.06] pt-4">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-[#E8EDF4]">
                      Обновления приложения
                    </div>
                    <span className="font-mono text-[11px] text-[#8B95A5]">v{APP_VERSION}</span>
                  </div>
                  {IS_PACKAGED_APP ? (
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
                  ) : (
                    <p className="rounded-lg border border-white/[0.06] bg-[#151A22] px-3 py-2.5 text-[11px] leading-relaxed text-[#8B95A5]">
                      В браузере уведомления о версиях не показываются: страница всегда
                      открывает свежую сборку, обновлять нечего. Баннер с кнопкой «Скачать»
                      появляется только в установленном приложении.
                    </p>
                  )}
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

            {tab === 'sfu' && (
              <>
                <section className="space-y-2.5">
                  <div className="text-xs font-semibold text-[#E8EDF4]">
                    Свой SFU-сервер на VPS
                  </div>
                  <p className="rounded-lg border border-[#3B82F6]/25 bg-[#3B82F6]/5 px-3 py-2 text-[11px] leading-relaxed text-[#B9C4D3]">
                    SFU — это сервер-коммутатор: каждый участник отправляет голос один раз, сервер
                    сам раздаёт его остальным. Телефон перестаёт быть узким местом, лимит задаёт
                    сервер (по умолчанию 64). Арендуйте любой VPS с публичным IPv4
                    (1 vCPU / 1 ГБ тянет 32 человека) и поставьте сервер из папки <code>sfu</code>
                    репозитория.
                  </p>

                  <label className="block space-y-1.5">
                    <span className="text-xs text-[#8B95A5]">Адрес сервера</span>
                    <input
                      type="text"
                      value={draftSettings.sfu.url}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({ ...prev, sfu: { ...prev.sfu, url: e.target.value } }))
                      }
                      placeholder="https://sfu.example.com"
                      className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 font-mono text-xs text-[#E8EDF4]"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-xs text-[#8B95A5]">Токен (SFU_TOKEN)</span>
                    <input
                      type="password"
                      value={draftSettings.sfu.token}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({ ...prev, sfu: { ...prev.sfu, token: e.target.value } }))
                      }
                      placeholder="секрет с вашего сервера"
                      autoComplete="off"
                      className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] px-3 py-2 font-mono text-xs text-[#E8EDF4]"
                    />
                  </label>

                  <label className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#151A22] px-3 py-2.5 text-xs cursor-pointer">
                    <span className="text-[#D1D8E2]">Предлагать SFU при создании голосовой комнаты</span>
                    <input
                      type="checkbox"
                      checked={draftSettings.sfu.autoUseForVoice !== false}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          sfu: { ...prev.sfu, autoUseForVoice: e.target.checked },
                        }))
                      }
                      className="h-4 w-4 accent-[#3B82F6]"
                    />
                  </label>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleProbeSfu()}
                      disabled={sfuProbe.running}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181E27] px-3 py-2 text-xs font-medium text-[#E8EDF4] hover:bg-[#222A36]"
                    >
                      {sfuProbe.running ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Radio className="h-3.5 w-3.5" />
                      )}
                      <span>Проверить сервер</span>
                    </button>
                    {draftSettings.sfu.maxPeers > 0 && (
                      <span className="text-[11px] text-[#22C55E]">
                        последний лимит: {draftSettings.sfu.maxPeers} участников
                      </span>
                    )}
                  </div>

                  {sfuProbe.msg && (
                    <p
                      className={`text-[11px] leading-relaxed ${
                        sfuProbe.ok === false
                          ? 'text-[#EF4444]'
                          : sfuProbe.ok
                            ? 'text-[#22C55E]'
                            : 'text-[#8B95A5]'
                      }`}
                    >
                      {sfuProbe.msg}
                    </p>
                  )}

                  <details className="rounded-lg border border-white/[0.06] bg-[#151A22] px-3 py-2">
                    <summary className="cursor-pointer text-[11px] font-semibold text-[#D1D8E2]">
                      Как поднять сервер на VPS (5 минут)
                    </summary>
                    <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-[#8B95A5]">{`# Debian/Ubuntu, от root
curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt install -y nodejs
git clone https://github.com/dvdromprog/Voice-chat-.git
cd Voice-chat-/sfu && npm install

# публичный IP сервера обязателен для WebRTC
SFU_TOKEN='длинный-секрет' SFU_ANNOUNCED_IP='1.2.3.4' SFU_PORT=4443 node server.mjs

# firewall: медиа-порты + https
ufw allow 40000:40100/udp && ufw allow 40000:40100/tcp && ufw allow 443/tcp`}</pre>
                    <p className="mt-2 text-[10px] leading-relaxed text-[#6E798B]">
                      Для TLS поставьте Caddy: домен → reverse_proxy 127.0.0.1:4443. Подробная
                      инструкция (systemd, порты, переменные) — в файле sfu/README.md.
                    </p>
                  </details>
                </section>

                <section className="space-y-2.5 border-t border-white/[0.06] pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E8EDF4]">
                      <Cpu className="h-3.5 w-3.5" /> Возможности этого устройства
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRefreshDevice()}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181E27] px-2 py-1 text-[10px] text-[#E8EDF4] hover:bg-[#222A36]"
                    >
                      <RefreshCw className="h-3 w-3" /> Замерить заново
                    </button>
                  </div>

                  {localDevice ? (
                    <>
                      <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07] bg-[#151A22] px-3.5">
                        {[
                          { label: 'Класс', value: localDevice.tierLabel },
                          { label: 'Ядра', value: String(localDevice.cores) },
                          {
                            label: 'ОЗУ',
                            value: localDevice.memoryGb ? `${localDevice.memoryGb} ГБ` : 'браузер не сообщает',
                          },
                          { label: 'Платформа', value: localDevice.platform },
                          { label: 'Замер CPU', value: `${localDevice.benchmark} усл. ед.` },
                          ...(localDevice.batteryLevel !== null
                            ? [
                                {
                                  label: 'Батарея',
                                  value: `${localDevice.batteryLevel}%${localDevice.charging ? ' (на зарядке)' : ''}`,
                                },
                              ]
                            : []),
                          { label: 'Хост-режим', value: `до ${localDevice.maxHostGuests} гостей` },
                          { label: 'Сетка (mesh)', value: `до ${localDevice.maxMeshPeers} участников` },
                          { label: 'SFU-сервер', value: localDevice.sfuRecommended ? 'рекомендуется' : 'не обязателен' },
                        ].map((row) => (
                          <div key={row.label} className="flex items-center justify-between py-2 text-xs">
                            <span className="text-[#8B95A5]">{row.label}</span>
                            <span className="font-medium text-[#E8EDF4]">{row.value}</span>
                          </div>
                        ))}
                      </div>
                      {localDevice.gpu && (
                        <p className="text-[10px] leading-relaxed text-[#6E798B]">
                          GPU: {localDevice.gpu}
                        </p>
                      )}
                      <ul className="space-y-1.5">
                        {localDevice.notes.map((note) => (
                          <li key={note} className="flex gap-1.5 text-[11px] leading-relaxed text-[#8B95A5]">
                            <span className="text-[#3B82F6]">•</span>
                            <span>{note}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p className="text-[11px] text-[#8B95A5]">Идёт замер устройства…</p>
                  )}
                </section>
              </>
            )}

            {tab === 'storage' && (
              <>
                <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07] bg-[#151A22] px-3.5">
                  {[
                    { label: 'Занято в браузере', value: storageStats ? formatBytes(storageStats.usageBytes) : '—' },
                    { label: 'Сообщений (E2EE)', value: storageStats ? storageStats.messageCount : '—' },
                    { label: 'Файлов в кэше', value: storageStats ? storageStats.fileCount : '—' },
                    {
                      label: 'Копий в памяти',
                      value: storageStats
                        ? `${storageStats.backupCount} · ${formatBytes(storageStats.backupBytes)}`
                        : '—',
                    },
                  ].map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="min-w-0 text-xs text-[#8B95A5]">{row.label}</span>
                      <span className="shrink-0 font-mono text-sm font-semibold text-[#E8EDF4] tabular-nums">
                        {row.value}
                      </span>
                    </div>
                  ))}
                </div>

                <label className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-[#151A22] p-3.5 text-xs cursor-pointer">
                  <div>
                    <div className="font-medium text-[#E8EDF4]">
                      Использовать эфемерный сигналинг для поиска собеседников
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#8B95A5]">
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
                    className="ml-3 h-4 w-4 shrink-0 accent-[#3B82F6]"
                  />
                </label>

                <section className="rounded-xl border border-white/[0.07] bg-[#151A22] p-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[#E8EDF4]">
                        <History className="h-3.5 w-3.5 text-[#3B82F6]" />
                        <span>Автосохранение данных</span>
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-[#8B95A5]">
                        Копия профиля, ключей, настроек, групп, комнат, сообщений и файлов кэша
                        остаётся на этом устройстве — без облака и сервера. Интервал выбираете
                        сами: часы, дни или недели.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={draftSettings.backup.autoEnabled}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          backup: { ...prev.backup, autoEnabled: e.target.checked },
                        }))
                      }
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#3B82F6]"
                    />
                  </div>

                  <div
                    className={`mt-3 grid gap-2 sm:grid-cols-2 ${
                      draftSettings.backup.autoEnabled ? '' : 'pointer-events-none opacity-40'
                    }`}
                  >
                    <label className="rounded-lg border border-white/[0.07] bg-[#0F1319] px-2.5 py-2">
                      <span className="block text-[10px] uppercase tracking-wide text-[#6E798B]">
                        Сохранять каждые
                      </span>
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          type="number"
                          min={1}
                          max={999}
                          value={draftSettings.backup.interval}
                          onChange={(e) =>
                            setDraftSettings((prev) => ({
                              ...prev,
                              backup: { ...prev.backup, interval: Number(e.target.value) },
                            }))
                          }
                          className="w-14 rounded-md border border-white/[0.08] bg-[#151A22] px-2 py-1 text-xs text-[#E8EDF4] tabular-nums outline-none focus:border-[#3B82F6]/60"
                        />
                        <select
                          value={draftSettings.backup.unit}
                          onChange={(e) =>
                            setDraftSettings((prev) => ({
                              ...prev,
                              backup: {
                                ...prev.backup,
                                unit: e.target.value as AppSettings['backup']['unit'],
                              },
                            }))
                          }
                          className="flex-1 rounded-md border border-white/[0.08] bg-[#151A22] px-2 py-1 text-xs text-[#E8EDF4] outline-none focus:border-[#3B82F6]/60"
                        >
                          <option value="hours">час(ов)</option>
                          <option value="days">день/дней</option>
                          <option value="weeks">недель</option>
                        </select>
                      </div>
                    </label>

                    <label className="rounded-lg border border-white/[0.07] bg-[#0F1319] px-2.5 py-2">
                      <span className="block text-[10px] uppercase tracking-wide text-[#6E798B]">
                        Хранить копий
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={50}
                        value={draftSettings.backup.keep}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            backup: { ...prev.backup, keep: Number(e.target.value) },
                          }))
                        }
                        className="mt-1 w-full rounded-md border border-white/[0.08] bg-[#151A22] px-2 py-1 text-xs text-[#E8EDF4] tabular-nums outline-none focus:border-[#3B82F6]/60"
                      />
                    </label>
                  </div>

                  <div className="mt-3">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[10px] uppercase tracking-wide text-[#6E798B]">
                        Что сохранять
                      </span>
                      <span className="text-[10px] text-[#6E798B]">
                        {scopeSummary(draftSettings.backup.scope)}
                      </span>
                    </div>
                    <div
                      className={`grid gap-1.5 sm:grid-cols-2 ${
                        draftSettings.backup.autoEnabled ? '' : 'pointer-events-none opacity-40'
                      }`}
                    >
                      {BACKUP_SCOPE_FIELDS.map((field) => (
                        <BackupScopeToggle
                          key={field.key}
                          label={field.label}
                          hint={field.hint}
                          checked={draftSettings.backup.scope[field.key]}
                          onChange={(value) =>
                            setDraftSettings((prev) => ({
                              ...prev,
                              backup: {
                                ...prev.backup,
                                scope: { ...prev.backup.scope, [field.key]: value },
                              },
                            }))
                          }
                        />
                      ))}
                    </div>
                    {isScopeEmpty(draftSettings.backup.scope) && (
                      <p className="mt-1.5 text-[11px] text-[#FCA5A5]">
                        Выберите хотя бы один пункт — иначе копия будет пустой.
                      </p>
                    )}
                  </div>

                  <p className="mt-2 flex items-center gap-1.5 text-[11px] text-[#8B95A5]">
                    <Clock className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {draftSettings.backup.autoEnabled
                        ? `Копия ${describeInterval(draftSettings.backup)} · храним ${Math.max(
                            1,
                            Math.min(50, draftSettings.backup.keep || 1)
                          )} шт.`
                        : 'Автосохранение выключено'}
                      {settings.backup.lastSavedAt
                        ? ` · последняя ${formatSnapshotStamp(settings.backup.lastSavedAt)}`
                        : ''}
                    </span>
                  </p>

                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCreateSnapshot()}
                      disabled={snapshotBusy || isScopeEmpty(draftSettings.backup.scope)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-3 py-1.5 text-xs font-medium text-[#93C5FD] hover:bg-[#3B82F6]/25 disabled:opacity-50 transition-colors"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>Сохранить копию сейчас</span>
                    </button>
                  </div>
                </section>

                {snapshots.length > 0 && (
                  <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#151A22]">
                    <div className="flex items-center justify-between px-3.5 py-2 text-[10px] uppercase tracking-wide text-[#6E798B]">
                      <span>Копии в локальной памяти</span>
                      <span className="tabular-nums">{snapshots.length}</span>
                    </div>
                    <ul className="divide-y divide-white/[0.06]">
                      {snapshots.map((snap) => (
                        <li key={snap.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[#E8EDF4]">
                              {formatSnapshotStamp(snap.createdAt)}
                            </div>
                            <div className="text-[11px] text-[#8B95A5]">
                              {snap.messages} сообщ. · {snap.files} файл.
                              {snap.filesOmitted ? ' (без содержимого)' : ''} · {formatBytes(snap.bytes)} ·{' '}
                              {snap.reason === 'auto' ? 'авто' : 'вручную'} · {scopeSummary(snap.scope)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            {confirmRestoreId === snap.id ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleRestoreSnapshot(snap)}
                                  disabled={snapshotBusy}
                                  className="rounded-md bg-[#3B82F6] px-2 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                                >
                                  Восстановить
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRestoreId(null)}
                                  className="rounded-md bg-white/[0.08] px-2 py-1 text-[11px] text-[#E8EDF4]"
                                >
                                  Отмена
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  title="Скачать файлом"
                                  onClick={() => void handleDownloadSnapshot(snap)}
                                  className="rounded-md p-1.5 text-[#8B95A5] hover:bg-white/[0.06] hover:text-[#E8EDF4] transition-colors"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title="Восстановить из копии"
                                  onClick={() => setConfirmRestoreId(snap.id)}
                                  className="rounded-md p-1.5 text-[#8B95A5] hover:bg-white/[0.06] hover:text-[#E8EDF4] transition-colors"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title="Удалить копию"
                                  onClick={() => void handleDeleteSnapshot(snap)}
                                  className="rounded-md p-1.5 text-[#8B95A5] hover:bg-[#EF4444]/15 hover:text-[#FCA5A5] transition-colors"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportBackup()}
                    disabled={isScopeEmpty(draftSettings.backup.scope)}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/[0.1] bg-[#181E27] px-3.5 py-2 text-xs font-medium text-[#E8EDF4] hover:bg-[#222A36] disabled:opacity-50 transition-colors"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Экспортировать все данные (JSON)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/[0.1] bg-[#181E27] px-3.5 py-2 text-xs font-medium text-[#E8EDF4] hover:bg-[#222A36] transition-colors"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Импортировать копию</span>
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

                <div className="border-t border-white/[0.06] pt-4">
                  <div className="flex flex-col gap-3 rounded-xl border border-[#EF4444]/25 bg-[#EF4444]/5 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[#FCA5A5]">
                        <HardDrive className="h-3.5 w-3.5" />
                        <span>Очистить все локальные данные</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#9BA5B4]">
                        Удалит историю, комнаты, кэш файлов и ключи на этом компьютере.
                      </p>
                    </div>
                    {!confirmWipe ? (
                      <button
                        type="button"
                        onClick={() => setConfirmWipe(true)}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#EF4444]/20 px-3 py-2 text-xs font-medium text-[#FCA5A5] hover:bg-[#EF4444]/30 sm:w-auto sm:shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Удалить</span>
                      </button>
                    ) : (
                      <div className="flex w-full items-center gap-1.5 sm:w-auto sm:shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleWipeAll()}
                          className="flex-1 rounded-lg bg-[#EF4444] px-3 py-2 text-xs font-medium text-white sm:flex-none sm:py-1.5"
                        >
                          Подтвердить
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmWipe(false)}
                          className="flex-1 rounded-lg bg-white/[0.08] px-2.5 py-2 text-xs text-[#E8EDF4] sm:flex-none sm:py-1.5"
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

          <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] px-4 py-3 sm:px-5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-xs font-medium text-[#8B95A5] hover:text-white transition-colors"
            >
              Закрыть
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              className="rounded-lg bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2563EB] transition-colors"
            >
              Сохранить
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function BackupScopeToggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0F1319] px-2.5 py-1.5">
      <span className="min-w-0">
        <span className="block truncate text-[11px] font-medium text-[#E8EDF4]">{label}</span>
        <span className="block truncate text-[10px] text-[#6E798B]">{hint}</span>
      </span>
      <span
        className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${
          checked ? 'bg-[#3B82F6]' : 'bg-white/15'
        }`}
      >
        <span
          className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${
            checked ? 'left-3.5' : 'left-0.5'
          }`}
        />
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="sr-only"
      />
    </label>
  );
}
