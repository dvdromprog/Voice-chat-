import { useEffect, useRef, useState } from 'react';
import {
  Headphones,
  HeadphoneOff,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AUDIO_PRESETS } from '../types/volna';
import type {
  AudioSettings,
  AudioStats,
  PeerPresence,
  Room,
  UserProfile,
} from '../types/volna';
import { StreamLevelMonitor, createMicStream } from '../lib/audio';

interface VoiceStageProps {
  room: Room;
  profile: UserProfile;
  peers: PeerPresence[];
  inVoice: boolean;
  muted: boolean;
  deafened: boolean;
  localSpeaking: boolean;
  localLevel: number;
  pttActive: boolean;
  audioSettings: AudioSettings;
  audioStats: AudioStats | null;
  errorMessage: string | null;
  hostLimit: number;
  sfuState?: 'off' | 'connecting' | 'connected' | 'error';
  onJoinVoice: () => void;
  onLeaveVoice: () => void;
  onToggleMute: () => void;
  onToggleDeafen: () => void;
  onPttDown: () => void;
  onPttUp: () => void;
  onPeerVolumeChange: (peerId: string, volume: number) => void;
  onOpenAudioSettings: () => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase() || 'VN';
}

export function VoiceStage({
  room,
  profile,
  peers,
  inVoice,
  muted,
  deafened,
  localSpeaking,
  localLevel,
  pttActive,
  audioSettings,
  audioStats,
  errorMessage,
  hostLimit,
  sfuState = 'off',
  onJoinVoice,
  onLeaveVoice,
  onToggleMute,
  onToggleDeafen,
  onPttDown,
  onPttUp,
  onPeerVolumeChange,
  onOpenAudioSettings,
}: VoiceStageProps) {
  const [testingMic, setTestingMic] = useState(false);
  const [testLevel, setTestLevel] = useState(0);
  const [testError, setTestError] = useState<string | null>(null);
  const testStreamRef = useRef<MediaStream | null>(null);
  const testMonitorRef = useRef<StreamLevelMonitor | null>(null);
  const rafRef = useRef<number | null>(null);

  const stopMicTest = () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    testMonitorRef.current?.stop();
    testMonitorRef.current = null;
    testStreamRef.current?.getTracks().forEach((t) => t.stop());
    testStreamRef.current = null;
    setTestingMic(false);
    setTestLevel(0);
  };

  useEffect(() => {
    return () => stopMicTest();
  }, []);

  useEffect(() => {
    if (inVoice && testingMic) {
      stopMicTest();
    }
  }, [inVoice, testingMic]);

  const handleToggleMicTest = async () => {
    if (testingMic) {
      stopMicTest();
      return;
    }
    setTestError(null);
    try {
      const stream = await createMicStream(audioSettings);
      const monitor = new StreamLevelMonitor(stream);
      testStreamRef.current = stream;
      testMonitorRef.current = monitor;
      setTestingMic(true);

      const loop = () => {
        if (!testMonitorRef.current) return;
        const { normalized } = testMonitorRef.current.getDbLevel();
        setTestLevel(normalized);
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Не удалось получить доступ к микрофону.');
    }
  };

  const voicePeers = peers.filter((p) => p.inVoice || p.connectionState === 'connected');
  const preset = AUDIO_PRESETS[audioSettings.preset];

  return (
    <div className="border-b border-white/[0.07] bg-[#0B0E13] px-3 py-3 sm:px-5 sm:py-5">
      <div className="mx-auto max-w-4xl">
        {/* Top strip */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 sm:mb-4 sm:gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[#E8EDF4] truncate">
              {room.name}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#8B95A5]">
              <span>{preset.label}</span>
              {room.transport === 'sfu' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      sfuState === 'error'
                        ? 'text-[#EF4444]'
                        : sfuState === 'connecting'
                          ? 'text-[#F59E0B]'
                          : 'text-[#22C55E]'
                    }
                    title={`Голос идёт через ваш SFU-сервер${room.maxPeers ? `, лимит ${room.maxPeers} участников` : ''}`}
                  >
                    {sfuState === 'connecting'
                      ? 'SFU · подключение…'
                      : sfuState === 'error'
                        ? 'SFU · ошибка связи'
                        : 'SFU · архитектура «звезда»'}
                    {room.maxPeers ? ` · до ${room.maxPeers}` : ''}
                  </span>
                </>
              )}
              {room.transport !== 'sfu' && room.hostMode && (
                <>
                  <span aria-hidden="true">·</span>
                  {room.hostPeerId ? (
                    <span className="text-[#22C55E]">Через хоста</span>
                  ) : (
                    <span
                      className={
                        peers.length >= hostLimit
                          ? 'text-[#EF4444]'
                          : peers.length >= hostLimit - 2
                            ? 'text-[#F59E0B]'
                            : 'text-[#22C55E]'
                      }
                      title={`Хост микширует голос каждого гостя; это устройство держит до ${hostLimit} человек`}
                    >
                      Хост · {peers.length}/{hostLimit}
                    </span>
                  )}
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{audioSettings.inputMode === 'ptt' ? `Рация (${audioSettings.pttKey})` : 'Голосовая активация'}</span>
              {audioSettings.dtx && (
                <span className="hidden sm:inline-flex items-center gap-2">
                  <span aria-hidden="true">·</span>
                  <span>DTX</span>
                </span>
              )}
              {audioSettings.fec && (
                <span className="hidden sm:inline-flex items-center gap-2">
                  <span aria-hidden="true">·</span>
                  <span>FEC</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0">
            {!inVoice && (
              <button
                type="button"
                onClick={() => void handleToggleMicTest()}
                className={`flex-1 rounded-lg border px-2 py-2 text-[11px] font-medium transition-colors whitespace-nowrap sm:flex-none sm:px-3 sm:text-xs ${
                  testingMic
                    ? 'border-[#3B82F6]/50 bg-[#3B82F6]/15 text-[#93C5FD]'
                    : 'border-white/[0.08] bg-[#151A22] text-[#D1D8E2] hover:bg-[#1D2430]'
                }`}
              >
                {testingMic ? 'Остановить проверку' : 'Проверить микрофон'}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenAudioSettings}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#151A22] px-2 py-2 text-[11px] font-medium text-[#D1D8E2] transition-colors hover:bg-[#1D2430] whitespace-nowrap sm:flex-none sm:px-3 sm:text-xs"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Звук</span>
            </button>
          </div>
        </div>

        {(errorMessage || testError) && (
          <div className="mb-4 rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
            {errorMessage || testError}
          </div>
        )}

        {/* Local mic check bar */}
        {testingMic && !inVoice && (
          <div className="mb-4 rounded-xl border border-white/[0.08] bg-[#12171F] p-3">
            <div className="flex items-center justify-between text-xs text-[#8B95A5] mb-2">
              <span>Живой уровень микрофона (48 кГц)</span>
              <span className="font-mono tabular-nums">{Math.round(testLevel * 100)}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.07]">
              <div
                className="h-full bg-[#22C55E] transition-transform duration-75 origin-left"
                style={{ transform: `scaleX(${Math.max(0.01, testLevel)})` }}
              />
            </div>
          </div>
        )}

        {/* Participant tiles */}
        <div className="volna-scroll grid max-h-[34vh] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:max-h-[46vh] sm:grid-cols-2 sm:gap-3 md:grid-cols-3">
          {/* Self tile */}
          <div
            className={`flex items-center gap-3 rounded-xl border p-2.5 transition-colors sm:flex-col sm:justify-center sm:p-4 ${
              inVoice && localSpeaking && !muted
                ? 'border-[#22C55E]/70 bg-[#121A16]'
                : 'border-white/[0.07] bg-[#12161D]'
            }`}
          >
            <div
              className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white transition-transform sm:h-14 sm:w-14 sm:text-base"
              style={{
                backgroundColor: profile.avatarColor,
                boxShadow:
                  inVoice && localSpeaking && !muted
                    ? '0 0 0 3px rgba(34,197,94,0.45)'
                    : 'none',
              }}
            >
              {getInitials(profile.name)}
              {inVoice && (muted || deafened) && (
                <span className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[#12161D] bg-[#EF4444] text-white">
                  {deafened ? <HeadphoneOff className="h-3 w-3" /> : <MicOff className="h-3 w-3" />}
                </span>
              )}
            </div>
            <div className="min-w-0 sm:mt-2.5">
            <div className="truncate text-sm font-medium text-[#E8EDF4] sm:max-w-full">
              {profile.name} <span className="text-[#6E798B]">(вы)</span>
            </div>
            <div className="mt-0.5 text-xs text-[#8B95A5] sm:mt-1">
              {!inVoice
                ? 'Не в голосе'
                : muted
                  ? 'Микрофон выкл.'
                  : pttActive
                    ? 'Передача (рация)'
                    : localSpeaking
                      ? 'Говорите'
                      : 'В эфире'}
            </div>
            {inVoice && !muted && (
              <div className="mt-1.5 h-1 w-20 overflow-hidden rounded-full bg-white/[0.08] sm:mt-2.5 sm:w-24">
                <div
                  className="h-full bg-[#22C55E] origin-left transition-transform duration-75"
                  style={{ transform: `scaleX(${Math.max(0.02, localLevel)})` }}
                />
              </div>
            )}
            </div>
          </div>

          {/* Connected peers */}
          {voicePeers.map((peer) => {
            const vol = peer.volume ?? 1;
            return (
              <div
                key={peer.peerId}
                className={`flex flex-col items-center justify-center rounded-xl border p-4 transition-colors ${
                  peer.speaking
                    ? 'border-[#22C55E]/70 bg-[#121A16]'
                    : 'border-white/[0.07] bg-[#12161D]'
                }`}
              >
                <div
                  className="relative flex h-14 w-14 items-center justify-center rounded-full text-base font-semibold text-white"
                  style={{
                    backgroundColor: peer.avatarColor || '#3B82F6',
                    boxShadow: peer.speaking ? '0 0 0 3px rgba(34,197,94,0.45)' : 'none',
                  }}
                >
                  {getInitials(peer.name)}
                  {peer.muted && (
                    <span className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[#12161D] bg-[#EF4444] text-white">
                      <MicOff className="h-3 w-3" />
                    </span>
                  )}
                </div>
                <div className="mt-2.5 text-sm font-medium text-[#E8EDF4] truncate max-w-full">
                  {peer.name}
                </div>
                <div className="mt-0.5 text-xs text-[#8B95A5]">
                  {peer.inVoice ? (peer.speaking ? 'Говорит' : 'В голосе') : 'В чате P2P'}
                  {peer.virtual ? ' · через хоста' : ''}
                </div>
                {peer.inVoice && !peer.virtual && (
                  <div className="mt-2.5 flex w-full max-w-[160px] items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onPeerVolumeChange(peer.peerId, vol > 0 ? 0 : 1)}
                      className="text-[#8B95A5] hover:text-white transition-colors"
                      title={vol > 0 ? 'Выключить звук собеседника' : 'Включить звук собеседника'}
                    >
                      {vol === 0 ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      value={vol}
                      onChange={(e) => onPeerVolumeChange(peer.peerId, Number(e.target.value))}
                      className="volna-range flex-1"
                      aria-label={`Громкость ${peer.name}`}
                    />
                    <span className="w-8 text-right font-mono text-[10px] text-[#8B95A5] tabular-nums">
                      {Math.round(vol * 100)}%
                    </span>
                  </div>
                )}
              </div>
            );
          })}

          {voicePeers.length === 0 && (
            <div className="hidden flex-col justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#0F1319] p-3 sm:col-span-1 sm:flex sm:p-4 md:col-span-2">
              <div className="text-sm font-medium text-[#D1D8E2]">
                Ожидание участников по P2P
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[#8B95A5]">
                Нажмите «P2P» в шапке комнаты, чтобы отправить другу ссылку-приглашение
                или код. Голос идёт напрямую между устройствами, без сервера.
              </p>
            </div>
          )}
        </div>

        {inVoice && audioSettings.inputMode === 'ptt' && (
          <button
            type="button"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              onPttDown();
            }}
            onPointerUp={onPttUp}
            onPointerCancel={onPttUp}
            onContextMenu={(e) => e.preventDefault()}
            className={`mt-3 flex w-full touch-none select-none items-center justify-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold transition-colors ${
              pttActive
                ? 'border-[#22C55E] bg-[#22C55E] text-[#06130B]'
                : 'border-white/[0.12] bg-[#181E27] text-[#E8EDF4] active:bg-[#222A36]'
            }`}
          >
            <Radio className="h-4 w-4" />
            {pttActive ? 'Передаю…' : muted ? 'Микрофон выключен' : 'Держите, чтобы говорить'}
          </button>
        )}

        {/* Controls & Real WebRTC Audio Telemetry */}
        <div className="mt-3 flex flex-col gap-2 sm:mt-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
          <div className="grid w-full grid-cols-3 gap-2 sm:flex sm:w-auto sm:items-center">
            {!inVoice ? (
              <button
                type="button"
                onClick={onJoinVoice}
                className="col-span-3 inline-flex items-center justify-center gap-2 rounded-lg bg-[#22C55E] px-4 py-2.5 text-sm font-semibold text-[#06130B] transition-colors hover:bg-[#16A34A] sm:col-span-1 sm:w-auto sm:py-2"
              >
                <Headphones className="h-4 w-4" />
                <span>Подключиться к голосу</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onToggleMute}
                  className={`flex flex-col items-center justify-center gap-1 rounded-lg border px-2 py-2 text-[11px] font-medium transition-colors sm:flex-row sm:gap-2 sm:px-3.5 sm:py-2 sm:text-sm ${
                    muted
                      ? 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5] hover:bg-[#EF4444]/25'
                      : 'border-white/[0.1] bg-[#181E27] text-[#E8EDF4] hover:bg-[#222A36]'
                  }`}
                >
                  {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  <span className="truncate">{muted ? 'Вкл. микро' : 'Микрофон'}</span>
                </button>
                <button
                  type="button"
                  onClick={onToggleDeafen}
                  className={`flex flex-col items-center justify-center gap-1 rounded-lg border px-2 py-2 text-[11px] font-medium transition-colors sm:flex-row sm:gap-2 sm:px-3.5 sm:py-2 sm:text-sm ${
                    deafened
                      ? 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5] hover:bg-[#EF4444]/25'
                      : 'border-white/[0.1] bg-[#181E27] text-[#E8EDF4] hover:bg-[#222A36]'
                  }`}
                >
                  {deafened ? <HeadphoneOff className="h-4 w-4" /> : <Headphones className="h-4 w-4" />}
                  <span className="truncate">{deafened ? 'Звук выкл.' : 'Наушники'}</span>
                </button>
                <button
                  type="button"
                  onClick={onLeaveVoice}
                  className="flex flex-col items-center justify-center gap-1 rounded-lg bg-[#EF4444] px-2 py-2 text-[11px] font-medium text-white transition-colors hover:bg-[#DC2626] sm:flex-row sm:gap-2 sm:px-3.5 sm:py-2 sm:text-sm"
                >
                  <PhoneOff className="h-4 w-4" />
                  <span className="truncate">Отключиться</span>
                </button>
              </>
            )}
          </div>

          {/* Live WebRTC Stats (shown only when actually measured in a call) */}
          {inVoice && audioStats && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-[#8B95A5] tabular-nums">
              <span className="inline-flex items-center gap-1 text-[#22C55E]">
                <Radio className="h-3 w-3" />
                {audioStats.codec} {Math.round(audioStats.sampleRate / 1000)}кГц
              </span>
              {audioStats.rttMs !== null && <span>RTT {audioStats.rttMs} мс</span>}
              {audioStats.jitterMs !== null && <span>Джиттер {audioStats.jitterMs} мс</span>}
              {audioStats.bitrateKbps !== null && <span>{audioStats.bitrateKbps} кбит/с</span>}
              {audioStats.packetLossPct !== null && (
                <span className={audioStats.packetLossPct > 2 ? 'text-[#F59E0B]' : undefined}>
                  Потери {audioStats.packetLossPct}%
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
