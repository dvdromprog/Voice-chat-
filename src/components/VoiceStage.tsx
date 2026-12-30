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
  onJoinVoice: () => void;
  onLeaveVoice: () => void;
  onToggleMute: () => void;
  onToggleDeafen: () => void;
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
  onJoinVoice,
  onLeaveVoice,
  onToggleMute,
  onToggleDeafen,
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
    <div className="border-b border-white/[0.07] bg-[#0B0E13] px-5 py-5">
      <div className="mx-auto max-w-4xl">
        {/* Top strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[#E8EDF4] truncate">
              {room.name}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#8B95A5]">
              <span>{preset.label}</span>
              {room.hostMode && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#22C55E]">Хост-режим</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{audioSettings.inputMode === 'ptt' ? `Рация (${audioSettings.pttKey})` : 'Голосовая активация'}</span>
              {audioSettings.dtx && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>DTX</span>
                </>
              )}
              {audioSettings.fec && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>FEC</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!inVoice && (
              <button
                type="button"
                onClick={() => void handleToggleMicTest()}
                className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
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
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-white/[0.08] bg-[#151A22] text-[#D1D8E2] hover:bg-[#1D2430] transition-colors whitespace-nowrap shrink-0"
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
        <div className="volna-scroll grid max-h-[46vh] grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2 md:grid-cols-3">
          {/* Self tile */}
          <div
            className={`flex flex-col items-center justify-center rounded-xl border p-4 transition-colors ${
              inVoice && localSpeaking && !muted
                ? 'border-[#22C55E]/70 bg-[#121A16]'
                : 'border-white/[0.07] bg-[#12161D]'
            }`}
          >
            <div
              className="relative flex h-14 w-14 items-center justify-center rounded-full text-base font-semibold text-white transition-transform"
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
            <div className="mt-2.5 text-sm font-medium text-[#E8EDF4] truncate max-w-full">
              {profile.name} <span className="text-[#6E798B]">(вы)</span>
            </div>
            <div className="mt-1 text-xs text-[#8B95A5]">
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
              <div className="mt-2.5 h-1 w-24 overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full bg-[#22C55E] origin-left transition-transform duration-75"
                  style={{ transform: `scaleX(${Math.max(0.02, localLevel)})` }}
                />
              </div>
            )}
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
            <div className="sm:col-span-1 md:col-span-2 flex flex-col justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#0F1319] p-4">
              <div className="text-sm font-medium text-[#D1D8E2]">
                Ожидание участников по P2P
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[#8B95A5]">
                Откройте панель «P2P и защита» справа, чтобы передать код комнаты или
                создать прямое приглашение Offer/Answer без участия сервера. Голос передаётся напрямую между устройствами.
              </p>
            </div>
          )}
        </div>

        {/* Controls & Real WebRTC Audio Telemetry */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {!inVoice ? (
              <button
                type="button"
                onClick={onJoinVoice}
                className="inline-flex items-center gap-2 rounded-lg bg-[#22C55E] px-4 py-2 text-sm font-semibold text-[#06130B] hover:bg-[#16A34A] transition-colors whitespace-nowrap shrink-0"
              >
                <Headphones className="h-4 w-4" />
                <span>Подключиться к голосу</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onToggleMute}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium border transition-colors whitespace-nowrap shrink-0 ${
                    muted
                      ? 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5] hover:bg-[#EF4444]/25'
                      : 'border-white/[0.1] bg-[#181E27] text-[#E8EDF4] hover:bg-[#222A36]'
                  }`}
                >
                  {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  <span>{muted ? 'Включить микрофон' : 'Микрофон'}</span>
                </button>
                <button
                  type="button"
                  onClick={onToggleDeafen}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium border transition-colors whitespace-nowrap shrink-0 ${
                    deafened
                      ? 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5] hover:bg-[#EF4444]/25'
                      : 'border-white/[0.1] bg-[#181E27] text-[#E8EDF4] hover:bg-[#222A36]'
                  }`}
                >
                  {deafened ? <HeadphoneOff className="h-4 w-4" /> : <Headphones className="h-4 w-4" />}
                  <span>{deafened ? 'Звук выкл.' : 'Наушники'}</span>
                </button>
                <button
                  type="button"
                  onClick={onLeaveVoice}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#EF4444] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#DC2626] transition-colors whitespace-nowrap shrink-0"
                >
                  <PhoneOff className="h-4 w-4" />
                  <span>Отключиться</span>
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
