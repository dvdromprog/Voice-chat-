import { useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  HardDrive,
  Link2,
  Loader2,
  Lock,
  Share2,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  IpfsSettings,
  PeerPresence,
  Room,
  UserProfile,
} from '../types/volna';
import { buildIpfsGatewayUrl, extractIpfsCid, formatBytes } from '../lib/ipfs';
import { buildInviteLink, inviteLinkLabel, shareInvite } from '../lib/invite';
import { MAX_MESH_PEERS, MAX_ROOM_PEERS } from '../lib/limits';

interface RightInspectorProps {
  tab: 'p2p' | 'files';
  onTabChange: (tab: 'p2p' | 'files') => void;
  onClose: () => void;
  room: Room;
  profile: UserProfile;
  peers: PeerPresence[];
  messages: ChatMessage[];
  signalingState: 'connected' | 'local-only' | 'connecting';
  ipfsSettings: IpfsSettings;
  signalServerUrl: string;
  onCreateOffer: (room: Room) => Promise<{ inviteCode: string; tempPeerId: string }>;
  onAcceptOffer: (
    inviteCode: string,
    room: Room
  ) => Promise<{ answerCode: string }>;
  onApplyAnswer: (tempPeerId: string, answerCode: string) => Promise<void>;
  onFetchIpfsCid: (cid: string) => Promise<void>;
}

export function RightInspector({
  tab,
  onTabChange,
  onClose,
  room,
  profile,
  peers,
  messages,
  signalingState,
  ipfsSettings,
  signalServerUrl,
  onCreateOffer,
  onAcceptOffer,
  onApplyAnswer,
  onFetchIpfsCid,
}: RightInspectorProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [manualOffer, setManualOffer] = useState('');
  const [manualTempPeerId, setManualTempPeerId] = useState<string | null>(null);
  const [remoteInput, setRemoteInput] = useState('');
  const [generatedAnswer, setGeneratedAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [cidInput, setCidInput] = useState('');
  const [fetchingCid, setFetchingCid] = useState(false);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  const inviteLink = buildInviteLink(room.signalCode, room.kind, signalServerUrl);

  const handleShare = async () => {
    const result = await shareInvite(inviteLink, room.signalCode, room.name);
    if (result === 'copied') {
      setCopiedId('invite-link');
      setTimeout(() => setCopiedId(null), 1500);
    } else if (result === 'failed') {
      setNotice({ kind: 'err', text: 'Системное «Поделиться» недоступно — скопируйте код вручную.' });
    }
  };

  const handleGenerateOffer = async () => {
    setBusy(true);
    setNotice(null);
    setGeneratedAnswer('');
    try {
      const { inviteCode, tempPeerId } = await onCreateOffer(room);
      setManualOffer(inviteCode);
      setManualTempPeerId(tempPeerId);
      setNotice({
        kind: 'ok',
        text: 'Код приглашения готов. Передайте его собеседнику, затем вставьте его ответный код ниже.',
      });
    } catch (err) {
      setNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Ошибка генерации Offer.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleProcessRemoteCode = async () => {
    const trimmed = remoteInput.trim();
    if (!trimmed) return;
    setBusy(true);
    setNotice(null);
    try {
      if (manualTempPeerId) {
        await onApplyAnswer(manualTempPeerId, trimmed);
        setManualTempPeerId(null);
        setManualOffer('');
        setRemoteInput('');
        setNotice({ kind: 'ok', text: 'P2P-соединение установлено напрямую!' });
      } else {
        const { answerCode } = await onAcceptOffer(trimmed, room);
        setGeneratedAnswer(answerCode);
        setRemoteInput('');
        setNotice({
          kind: 'ok',
          text: 'Ответный код готов! Отправьте его обратно создателю приглашения.',
        });
      }
    } catch (err) {
      setNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Неверный код приглашения или ответа.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleImportCid = async () => {
    const cid = extractIpfsCid(cidInput);
    if (!cid) {
      setNotice({ kind: 'err', text: 'Введите корректный CID (bafkrei…, bafy… или Qm…).' });
      return;
    }
    setFetchingCid(true);
    setNotice(null);
    try {
      await onFetchIpfsCid(cid);
      setCidInput('');
      setNotice({ kind: 'ok', text: 'Файл загружен из IPFS и сохранён локально.' });
    } catch (err) {
      setNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Не удалось загрузить файл из IPFS.',
      });
    } finally {
      setFetchingCid(false);
    }
  };

  const roomFiles = messages.filter((m) => Boolean(m.file)).map((m) => m.file!);
  const totalBytes = roomFiles.reduce((acc, f) => acc + (f.size || 0), 0);

  return (
    <aside className="safe-top flex h-full w-full shrink-0 flex-col border-l border-line bg-sidebar sm:w-80">
      {/* Header tabs */}
      <div className="flex h-[52px] items-center justify-between border-b border-line px-3">
        <div className="flex items-center gap-1 rounded-lg bg-rail p-0.5">
          <button
            type="button"
            onClick={() => onTabChange('p2p')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === 'p2p'
                ? 'bg-surface-hover text-ink'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            P2P и защита
          </button>
          <button
            type="button"
            onClick={() => onTabChange('files')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === 'files'
                ? 'bg-surface-hover text-ink'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            Файлы ({roomFiles.length})
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-elevated hover:text-ink-strong transition-colors"
          title="Закрыть панель"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="volna-scroll min-h-0 flex-1 overflow-y-auto p-4 space-y-5">
        {notice && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
              notice.kind === 'ok'
                ? 'border-live/30 bg-live/10 text-live-soft'
                : 'border-danger/30 bg-danger/10 text-danger-soft'
            }`}
          >
            {notice.text}
          </div>
        )}

        {tab === 'p2p' ? (
          <>
            {/* Encryption card */}
            <section className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <ShieldCheck className="h-4 w-4 text-live" />
                <span>Сквозное шифрование</span>
              </div>
              <div className="rounded-xl border border-line bg-surface p-3 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-muted">Шифр сообщений</span>
                  <span className="font-mono text-ink">AES-GCM 256</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-muted">Обмен ключами</span>
                  <span className="font-mono text-ink">ECDH P-256</span>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
                  <span className="text-ink-muted">Отпечаток комнаты</span>
                  <button
                    type="button"
                    onClick={() => void copyText('room-key', room.keyFingerprint)}
                    className="inline-flex items-center gap-1 font-mono text-ink hover:text-accent-soft"
                    title="Скопировать"
                  >
                    <span>{room.keyFingerprint}</span>
                    {copiedId === 'room-key' ? (
                      <Check className="h-3 w-3 text-live" />
                    ) : (
                      <Copy className="h-3 w-3 text-ink-subtle" />
                    )}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-muted">Ваш ключ узла</span>
                  <button
                    type="button"
                    onClick={() => void copyText('my-fp', profile.fingerprint)}
                    className="inline-flex items-center gap-1 font-mono text-ink hover:text-ink-strong"
                    title={profile.fingerprint}
                  >
                    <span>{profile.fingerprint.slice(0, 9)}</span>
                    {copiedId === 'my-fp' ? (
                      <Check className="h-3 w-3 text-live" />
                    ) : (
                      <Copy className="h-3 w-3 text-ink-subtle" />
                    )}
                  </button>
                </div>
                {room.peerFingerprint && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-muted">Ключ собеседника</span>
                    <span className="font-mono text-live">
                      {room.peerFingerprint.slice(0, 9)}
                    </span>
                  </div>
                )}
              </div>
            </section>

            {/* Invite: one short link, code as a fallback */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <Link2 className="h-4 w-4 text-accent" />
                  <span>Приглашение</span>
                </div>
                <span className="text-[11px] text-ink-muted">
                  {signalingState === 'connected' ? 'Реле готово' : 'Локальная сеть'}
                </span>
              </div>

              {inviteLink ? (
                <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2.5">
                  <code className="min-w-0 flex-1 truncate font-mono text-xs text-ink">
                    {inviteLinkLabel(inviteLink, room.signalCode)}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyText('invite-link', inviteLink)}
                    className="inline-flex items-center gap-1 rounded-md bg-surface-hover px-2 py-1 text-[11px] font-medium text-ink hover:bg-surface-active transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedId === 'invite-link' ? (
                      <>
                        <Check className="h-3 w-3 text-live" />
                        <span>Скопировано</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>Копия</span>
                      </>
                    )}
                  </button>
                </div>
              ) : (
                <p className="rounded-xl border border-warn/25 bg-warn/10 px-3 py-2 text-[11px] leading-relaxed text-warn-soft">
                  В нативном приложении ссылке нужен адрес веб-клиента — укажите сервер сигнализации в
                  Настройках → «Сервер и обновления». Пока делитесь кодом ниже.
                </p>
              )}

              <button
                type="button"
                onClick={() => void handleShare()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2.5 text-xs font-semibold text-white hover:bg-accent-hover transition-colors"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span>{inviteLink ? 'Поделиться ссылкой' : 'Поделиться кодом'}</span>
              </button>

              <div className="flex items-center justify-between gap-2 rounded-lg bg-surface px-3 py-2 text-[11px] text-ink-muted">
                <span>Короткий код</span>
                <button
                  type="button"
                  onClick={() => void copyText('sig-code', room.signalCode)}
                  className="inline-flex items-center gap-1 font-mono text-xs text-ink hover:text-accent-soft"
                  title="Скопировать код"
                >
                  <span>{room.signalCode}</span>
                  {copiedId === 'sig-code' ? (
                    <Check className="h-3 w-3 text-live" />
                  ) : (
                    <Copy className="h-3 w-3 text-ink-subtle" />
                  )}
                </button>
              </div>

              <p className="text-[11px] leading-relaxed text-ink-muted">
                Собеседник открывает ссылку — приложение сразу подключает его к комнате.
                Ключи, голос и история идут напрямую между устройствами.
              </p>
            </section>

            {/* Connected peers */}
            <section className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <Users className="h-4 w-4 text-ink-muted" />
                <span>
                  Подключённые узлы ({peers.length + 1}/
                  {room.hostMode ? MAX_ROOM_PEERS : MAX_MESH_PEERS})
                </span>
                {room.hostMode && (
                  <span className="rounded-full bg-live/15 px-2 py-0.5 text-[10px] font-medium text-live-soft">
                    {room.hostPeerId ? 'гость' : 'хост'}
                  </span>
                )}
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-2.5 rounded-lg bg-surface px-2.5 py-2">
                  <div
                    className="h-7 w-7 shrink-0 rounded-full flex items-center justify-center text-[11px] font-semibold text-ink-strong"
                    style={{ backgroundColor: profile.avatarColor }}
                  >
                    {profile.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-ink">
                      {profile.name} <span className="text-ink-subtle">(вы)</span>
                    </div>
                    <div className="text-[11px] text-live">Локально · E2EE</div>
                  </div>
                </div>

                {peers.map((peer) => (
                  <div
                    key={peer.peerId}
                    className="flex items-center gap-2.5 rounded-lg bg-surface px-2.5 py-2"
                  >
                    <div
                      className="h-7 w-7 shrink-0 rounded-full flex items-center justify-center text-[11px] font-semibold text-ink-strong"
                      style={{ backgroundColor: peer.avatarColor || '#3B82F6' }}
                    >
                      {peer.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-ink">
                        {peer.name}
                      </div>
                      <div className="text-[11px] text-ink-muted">
                        {peer.connectionState === 'connected' ? 'WebRTC P2P' : 'Соединение…'}
                        {peer.inVoice ? ' · В голосе' : ''}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Serverless manual SDP handshake */}
            <section className="space-y-2.5 border-t border-line pt-4">
              <div className="text-xs font-semibold text-ink">
                Прямое P2P без сервера (Offer / Answer)
              </div>
              <p className="text-[11px] leading-relaxed text-ink-muted">
                Если нужно соединиться напрямую без сигналинг-сервера, обменяйтесь кодами через любой мессенджер.
              </p>
              {room.hostMode && (
                <div className="rounded-lg border border-live/30 bg-live/10 px-3 py-2 text-[11px] leading-relaxed text-live-soft">
                  {room.hostPeerId
                    ? 'Хост-режим: вы подключены через создателя комнаты. Он ретранслирует чат, файлы и голос остальных участников.'
                    : `Хост-режим: вы — сервер комнаты (до ${MAX_ROOM_PEERS} участников). Приглашайте по ссылке или кодом Offer — чат, файлы и голос идут через вас, история хранится у вас.`}
                </div>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleGenerateOffer()}
                className="w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50 transition-colors"
              >
                {busy && !manualOffer ? 'Сбор ICE-кандидатов…' : '1. Создать код приглашения (Offer)'}
              </button>

              {manualOffer && (
                <div className="space-y-1.5">
                  <textarea
                    readOnly
                    value={manualOffer}
                    rows={3}
                    className="w-full rounded-lg border border-line bg-rail p-2 font-mono text-[10px] text-ink"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText('offer', manualOffer)}
                    className="w-full rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover transition-colors"
                  >
                    {copiedId === 'offer' ? 'Offer скопирован!' : 'Скопировать Offer'}
                  </button>
                </div>
              )}

              <div className="space-y-1.5 pt-1">
                <label className="block text-[11px] text-ink-muted">
                  {manualTempPeerId
                    ? '2. Вставьте ответный код (Answer) от собеседника:'
                    : 'Или вставьте полученный код Offer:'}
                </label>
                <textarea
                  value={remoteInput}
                  onChange={(e) => setRemoteInput(e.target.value)}
                  rows={2}
                  placeholder="Вставьте строку приглашения…"
                  className="w-full rounded-lg border border-line bg-rail p-2 font-mono text-[10px] text-ink placeholder:text-ink-subtle"
                />
                <button
                  type="button"
                  disabled={busy || !remoteInput.trim()}
                  onClick={() => void handleProcessRemoteCode()}
                  className="w-full rounded-lg border border-accent/40 bg-accent/15 px-3 py-2 text-xs font-medium text-accent-soft hover:bg-accent/25 disabled:opacity-40 transition-colors"
                >
                  {manualTempPeerId ? 'Завершить соединение' : 'Принять Offer и создать Answer'}
                </button>
              </div>

              {generatedAnswer && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] text-live">
                    Отправьте этот ответный код (Answer) собеседнику:
                  </div>
                  <textarea
                    readOnly
                    value={generatedAnswer}
                    rows={3}
                    className="w-full rounded-lg border border-live/30 bg-rail p-2 font-mono text-[10px] text-ink"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText('answer', generatedAnswer)}
                    className="w-full rounded-lg bg-live px-3 py-1.5 text-xs font-semibold text-live-ink hover:bg-live transition-colors"
                  >
                    {copiedId === 'answer' ? 'Answer скопирован!' : 'Скопировать Answer'}
                  </button>
                </div>
              )}
            </section>
          </>
        ) : (
          <>
            {/* Import by IPFS CID */}
            <section className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <Globe className="h-4 w-4 text-accent" />
                <span>Загрузить по IPFS CID</span>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={cidInput}
                  onChange={(e) => setCidInput(e.target.value)}
                  placeholder="bafkrei… или ipfs://…"
                  className="min-w-0 flex-1 rounded-lg border border-line bg-rail px-2.5 py-2 font-mono text-xs text-ink placeholder:text-ink-subtle"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleImportCid();
                  }}
                />
                <button
                  type="button"
                  disabled={fetchingCid || !cidInput.trim()}
                  onClick={() => void handleImportCid()}
                  className="inline-flex items-center justify-center rounded-lg bg-accent px-3 py-2 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-40 transition-colors shrink-0"
                >
                  {fetchingCid ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Найти'}
                </button>
              </div>
              <p className="text-[11px] text-ink-muted">
                Шлюз: <span className="font-mono text-ink-muted">{ipfsSettings.gatewayUrl}</span>
              </p>
            </section>

            {/* Summary */}
            <div className="flex items-center justify-between rounded-lg bg-surface px-3 py-2 text-xs text-ink-muted tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5" />
                Файлы в комнате
              </span>
              <span className="font-mono text-ink">
                {roomFiles.length} · {formatBytes(totalBytes)}
              </span>
            </div>

            {/* File list */}
            {roomFiles.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-xs text-ink-muted">
                В этой комнате пока нет файлов. Перетащите файл в окно чата или нажмите скрепку.
              </div>
            ) : (
              <div className="space-y-2">
                {roomFiles.map((f) => (
                  <div
                    key={f.fileId}
                    className="rounded-xl border border-line bg-surface p-2.5"
                  >
                    <div className="truncate text-xs font-medium text-ink" title={f.name}>
                      {f.name}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-ink-muted tabular-nums">
                      <span>{formatBytes(f.size)}</span>
                      <span className="inline-flex items-center gap-1">
                        {f.transferMode === 'ipfs' ? (
                          <Globe className="h-3 w-3 text-accent" />
                        ) : (
                          <Lock className="h-3 w-3 text-live" />
                        )}
                        {f.transferMode === 'ipfs' ? 'IPFS' : 'E2EE'}
                      </span>
                    </div>
                    {f.cid && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-line pt-1.5 font-mono text-[10px] text-ink-subtle">
                        <span className="truncate" title={f.cid}>
                          {f.cid.slice(0, 14)}…{f.cid.slice(-6)}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void copyText(f.fileId, f.cid)}
                            className="hover:text-ink-strong transition-colors"
                            title="Скопировать CID"
                          >
                            {copiedId === f.fileId ? (
                              <Check className="h-3 w-3 text-live" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                          <a
                            href={buildIpfsGatewayUrl(f.cid, ipfsSettings.gatewayUrl)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:text-ink-strong transition-colors"
                            title="Открыть в IPFS"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
