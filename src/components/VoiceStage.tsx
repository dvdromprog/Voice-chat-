import {
  HeadphoneOff,
  Mic,
  MicOff,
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
  onPeerVolumeChange,
  onOpenAudioSettings,
}: VoiceStageProps) {
  const voicePeers = peers.filter((p) => p.inVoice || p.connectionState === 'connected');
  const preset = AUDIO_PRESETS[audioSettings.preset];

  return (
    <div className="volna-scroll max-h-[52vh] shrink-0 overflow-y-auto border-b border-line bg-rail px-5 py-5 [@media(max-height:520px)]:max-h-[46vh]">
      <div className="mx-auto max-w-4xl">
        {/* Top strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-ink truncate">
              {room.name}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span>{preset.label}</span>
              {room.hostMode && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-live">Хост-режим</span>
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
            <button
              type="button"
              onClick={onOpenAudioSettings}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-line bg-surface text-ink hover:bg-surface-hover transition-colors whitespace-nowrap shrink-0"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Настройки звука</span>
            </button>
          </div>
        </div>

        {errorMessage && (
          <div className="mb-4 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger-soft">
            {errorMessage}
          </div>
        )}

        {/* Participant tiles */}
        <div className="volna-scroll grid max-h-[46vh] grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2 md:grid-cols-3">
          {/* Self tile */}
          <div
            className={`flex flex-col items-center justify-center rounded-xl border p-4 transition-colors ${
              inVoice && localSpeaking && !muted
                ? 'border-live/70 bg-live/10'
                : 'border-line bg-sidebar'
            }`}
          >
            <div
              className="relative flex h-14 w-14 items-center justify-center rounded-full text-base font-semibold text-ink-strong transition-transform"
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
                <span className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-line bg-danger text-white">
                  {deafened ? <HeadphoneOff className="h-3 w-3" /> : <MicOff className="h-3 w-3" />}
                </span>
              )}
            </div>
            <div className="mt-2.5 text-sm font-medium text-ink truncate max-w-full">
              {profile.name} <span className="text-ink-subtle">(вы)</span>
            </div>
            <div className="mt-1 text-xs text-ink-muted">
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
              <div className="mt-2.5 h-1 w-24 overflow-hidden rounded-full bg-elevated-strong">
                <div
                  className="h-full bg-live origin-left transition-transform duration-75"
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
                    ? 'border-live/70 bg-live/10'
                    : 'border-line bg-sidebar'
                }`}
              >
                <div
                  className="relative flex h-14 w-14 items-center justify-center rounded-full text-base font-semibold text-ink-strong"
                  style={{
                    backgroundColor: peer.avatarColor || '#3B82F6',
                    boxShadow: peer.speaking ? '0 0 0 3px rgba(34,197,94,0.45)' : 'none',
                  }}
                >
                  {getInitials(peer.name)}
                  {peer.muted && (
                    <span className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-line bg-danger text-white">
                      <MicOff className="h-3 w-3" />
                    </span>
                  )}
                </div>
                <div className="mt-2.5 text-sm font-medium text-ink truncate max-w-full">
                  {peer.name}
                </div>
                <div className="mt-0.5 text-xs text-ink-muted">
                  {peer.inVoice ? (peer.speaking ? 'Говорит' : 'В голосе') : 'В чате P2P'}
                  {peer.virtual ? ' · через хоста' : ''}
                </div>
                {peer.inVoice && !peer.virtual && (
                  <div className="mt-2.5 flex w-full max-w-[160px] items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onPeerVolumeChange(peer.peerId, vol > 0 ? 0 : 1)}
                      className="text-ink-muted hover:text-ink-strong transition-colors"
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
                    <span className="w-8 text-right font-mono text-[10px] text-ink-muted tabular-nums">
                      {Math.round(vol * 100)}%
                    </span>
                  </div>
                )}
              </div>
            );
          })}

          {voicePeers.length === 0 && (
            <div className="sm:col-span-1 md:col-span-2 flex flex-col justify-center rounded-xl border border-dashed border-line-strong bg-canvas p-4">
              <div className="text-sm font-medium text-ink">
                Ожидание участников по P2P
              </div>
              <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                Откройте панель «P2P и защита» справа, чтобы передать код комнаты или
                создать прямое приглашение Offer/Answer без участия сервера. Голос передаётся напрямую между устройствами.
              </p>
            </div>
          )}
        </div>

        {/* Live WebRTC stats — the call controls live in the room header */}
        {inVoice && audioStats && (
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-ink-muted tabular-nums">
            <span className="inline-flex items-center gap-1 text-live">
              <Radio className="h-3 w-3" />
              {audioStats.codec} {Math.round(audioStats.sampleRate / 1000)}кГц
            </span>
            {audioStats.rttMs !== null && <span>RTT {audioStats.rttMs} мс</span>}
            {audioStats.jitterMs !== null && <span>Джиттер {audioStats.jitterMs} мс</span>}
            {audioStats.bitrateKbps !== null && <span>{audioStats.bitrateKbps} кбит/с</span>}
            {audioStats.packetLossPct !== null && (
              <span className={audioStats.packetLossPct > 2 ? 'text-warn' : undefined}>
                Потери {audioStats.packetLossPct}%
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
