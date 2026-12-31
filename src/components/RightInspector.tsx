import { useState } from 'react';
import {
  Check,
  ChevronDown,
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
import { buildInviteLinkOrEmpty, buildShareText } from '../lib/invite';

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

  const handleShareInvite = async () => {
    const text = buildShareText(room.name, room.signalCode, room.kind, {
      signalServerUrl,
      sfuUrl: room.sfuUrl,
      sfuToken: room.sfuToken,
      roomName: room.name,
    });
    const nav = navigator as Navigator & { share?: (data: ShareData) => Promise<void> };
    if (typeof nav.share === 'function') {
      try {
        await nav.share({ title: 'Gamers Speak', text });
        return;
      } catch {
        // user cancelled or share sheet unavailable — fall back to clipboard
      }
    }
    await copyText('share-invite', text);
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
    <aside className="flex h-full w-full max-w-sm shrink-0 flex-col border-l border-white/[0.07] bg-[#11151B] sm:w-80">
      {/* Header tabs */}
      <div className="flex h-[52px] items-center justify-between border-b border-white/[0.07] px-3">
        <div className="flex items-center gap-1 rounded-lg bg-[#0B0E13] p-0.5">
          <button
            type="button"
            onClick={() => onTabChange('p2p')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === 'p2p'
                ? 'bg-[#1D2430] text-[#E8EDF4]'
                : 'text-[#8B95A5] hover:text-[#E8EDF4]'
            }`}
          >
            P2P и защита
          </button>
          <button
            type="button"
            onClick={() => onTabChange('files')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === 'files'
                ? 'bg-[#1D2430] text-[#E8EDF4]'
                : 'text-[#8B95A5] hover:text-[#E8EDF4]'
            }`}
          >
            Файлы ({roomFiles.length})
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-[#8B95A5] hover:bg-white/[0.06] hover:text-white transition-colors"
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
                ? 'border-[#22C55E]/30 bg-[#22C55E]/10 text-[#86EFAC]'
                : 'border-[#EF4444]/30 bg-[#EF4444]/10 text-[#FCA5A5]'
            }`}
          >
            {notice.text}
          </div>
        )}

        {tab === 'p2p' ? (
          <>
            {/* Encryption card */}
            <section className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#E8EDF4]">
                <ShieldCheck className="h-4 w-4 text-[#22C55E]" />
                <span>Сквозное шифрование</span>
              </div>
              <div className="rounded-xl border border-white/[0.07] bg-[#151A22] p-3 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#8B95A5]">Шифр сообщений</span>
                  <span className="font-mono text-[#E8EDF4]">AES-GCM 256</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#8B95A5]">Обмен ключами</span>
                  <span className="font-mono text-[#E8EDF4]">ECDH P-256</span>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
                  <span className="text-[#8B95A5]">Отпечаток комнаты</span>
                  <button
                    type="button"
                    onClick={() => void copyText('room-key', room.keyFingerprint)}
                    className="inline-flex items-center gap-1 font-mono text-[#E8EDF4] hover:text-[#93C5FD]"
                    title="Скопировать"
                  >
                    <span>{room.keyFingerprint}</span>
                    {copiedId === 'room-key' ? (
                      <Check className="h-3 w-3 text-[#22C55E]" />
                    ) : (
                      <Copy className="h-3 w-3 text-[#6E798B]" />
                    )}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#8B95A5]">Ваш ключ узла</span>
                  <button
                    type="button"
                    onClick={() => void copyText('my-fp', profile.fingerprint)}
                    className="inline-flex items-center gap-1 font-mono text-[#C7D2E0] hover:text-white"
                    title={profile.fingerprint}
                  >
                    <span>{profile.fingerprint.slice(0, 9)}</span>
                    {copiedId === 'my-fp' ? (
                      <Check className="h-3 w-3 text-[#22C55E]" />
                    ) : (
                      <Copy className="h-3 w-3 text-[#6E798B]" />
                    )}
                  </button>
                </div>
                {room.peerFingerprint && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8B95A5]">Ключ собеседника</span>
                    <span className="font-mono text-[#22C55E]">
                      {room.peerFingerprint.slice(0, 9)}
                    </span>
                  </div>
                )}
              </div>
            </section>

            {/* Quick signaling code */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#E8EDF4]">
                  <Link2 className="h-4 w-4 text-[#3B82F6]" />
                  <span>Пригласить в комнату</span>
                </div>
                <span className="text-[11px] text-[#8B95A5]">
                  {room.transport === 'sfu'
                    ? 'Через SFU'
                    : signalingState === 'connected'
                      ? 'Реле готово'
                      : 'Локальная сеть'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleShareInvite()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#3B82F6] px-3 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#2563EB]"
              >
                {copiedId === 'share-invite' ? (
                  <>
                    <Check className="h-4 w-4" />
                    <span>Приглашение скопировано</span>
                  </>
                ) : (
                  <>
                    <Share2 className="h-4 w-4" />
                    <span>Поделиться приглашением</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void copyText('sig-code', room.signalCode)}
                className="flex w-full items-center gap-2 rounded-xl border border-white/[0.07] bg-[#151A22] px-3 py-2.5 text-left transition-colors hover:bg-[#1B2129]"
                title="Скопировать код комнаты"
              >
                <code className="min-w-0 flex-1 truncate font-mono text-xs text-[#E8EDF4]">
                  {room.signalCode}
                </code>
                {copiedId === 'sig-code' ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0 text-[#8B95A5]" />
                )}
              </button>
              {room.transport === 'sfu' && room.sfuUrl && (
                <div className="flex flex-col gap-1 rounded-xl border border-[#3B82F6]/25 bg-[#3B82F6]/5 px-3 py-2 text-[11px] leading-relaxed text-[#B9C4D3]">
                  <span className="font-semibold text-[#E8EDF4]">Голос через ваш SFU</span>
                  <span className="font-mono text-[10px] break-all text-[#8B95A5]">{room.sfuUrl}</span>
                  <span>
                    {room.sfuToken
                      ? 'Ссылка уже содержит билет комнаты — гость подключится без настроек.'
                      : 'В ссылке нет билета: гостю придётся вписать адрес и токен сервера в настройках.'}
                    {room.maxPeers ? ` Лимит сервера: ${room.maxPeers}.` : ''}
                  </span>
                </div>
              )}
              <p className="text-[11px] leading-relaxed text-[#7D8796]">
                {buildInviteLinkOrEmpty(room.signalCode, room.kind, {
                  signalServerUrl,
                  sfuUrl: room.sfuUrl,
                  sfuToken: room.sfuToken,
                  roomName: room.name,
                })
                  ? 'Собеседник откроет ссылку — приложение сразу подключит его к комнате. Нужен доступный сигналинг-сервер (Настройки → «Сервер и обновления»). История через сервер не проходит.'
                  : 'Отправьте этот код — его вставляют в «Войти по коду». Работает в одной локальной сети или через ваш сигналинг-сервер (Настройки → «Сервер и обновления»).'}
              </p>
            </section>

            {/* Connected peers */}
            <section className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#E8EDF4]">
                <Users className="h-4 w-4 text-[#8B95A5]" />
                <span>Подключённые узлы ({peers.length + 1})</span>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-2.5 rounded-lg bg-[#151A22] px-2.5 py-2">
                  <div
                    className="h-7 w-7 shrink-0 rounded-full flex items-center justify-center text-[11px] font-semibold text-white"
                    style={{ backgroundColor: profile.avatarColor }}
                  >
                    {profile.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-[#E8EDF4]">
                      {profile.name} <span className="text-[#6E798B]">(вы)</span>
                    </div>
                    <div className="text-[11px] text-[#22C55E]">Локально · E2EE</div>
                  </div>
                </div>

                {peers.map((peer) => (
                  <div
                    key={peer.peerId}
                    className="flex items-center gap-2.5 rounded-lg bg-[#151A22] px-2.5 py-2"
                  >
                    <div
                      className="h-7 w-7 shrink-0 rounded-full flex items-center justify-center text-[11px] font-semibold text-white"
                      style={{ backgroundColor: peer.avatarColor || '#3B82F6' }}
                    >
                      {peer.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-[#E8EDF4]">
                        {peer.name}
                      </div>
                      <div className="text-[11px] text-[#8B95A5]">
                        {peer.connectionState !== 'connected'
                          ? 'Соединение…'
                          : room.transport === 'sfu'
                            ? 'SFU'
                            : 'WebRTC P2P'}
                        {peer.inVoice ? ' · В голосе' : ''}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Serverless manual SDP handshake — advanced, hidden by default */}
            <details className="group border-t border-white/[0.06] pt-4">
              <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-semibold text-[#8B95A5] hover:text-[#E8EDF4]">
                <span>Дополнительно: соединение без сервера</span>
                <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
              </summary>
              <div className="mt-2 space-y-2.5">
              <p className="text-[11px] leading-relaxed text-[#7D8796]">
                Если сигналинг-сервер недоступен, обменяйтесь кодами вручную через любой мессенджер.
              </p>
              {room.hostMode && (
                <div className="rounded-lg border border-[#22C55E]/30 bg-[#22C55E]/10 px-3 py-2 text-[11px] leading-relaxed text-[#86EFAC]">
                  {room.hostPeerId
                    ? 'Хост-режим: вы подключены через создателя комнаты. Голос остальных участников ретранслируется хостом.'
                    : 'Хост-режим: вы — хост. Создайте код приглашения для каждого участника. Голос и чат идут через вас.'}
                </div>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleGenerateOffer()}
                className="w-full rounded-lg border border-white/[0.1] bg-[#171D26] px-3 py-2 text-xs font-medium text-[#E8EDF4] hover:bg-[#202836] disabled:opacity-50 transition-colors"
              >
                {busy && !manualOffer ? 'Сбор ICE-кандидатов…' : '1. Создать код приглашения (Offer)'}
              </button>

              {manualOffer && (
                <div className="space-y-1.5">
                  <textarea
                    readOnly
                    value={manualOffer}
                    rows={3}
                    className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] p-2 font-mono text-[10px] text-[#B6C0CE]"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText('offer', manualOffer)}
                    className="w-full rounded-lg bg-[#3B82F6] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2563EB] transition-colors"
                  >
                    {copiedId === 'offer' ? 'Offer скопирован!' : 'Скопировать Offer'}
                  </button>
                </div>
              )}

              <div className="space-y-1.5 pt-1">
                <label className="block text-[11px] text-[#8B95A5]">
                  {manualTempPeerId
                    ? '2. Вставьте ответный код (Answer) от собеседника:'
                    : 'Или вставьте полученный код Offer:'}
                </label>
                <textarea
                  value={remoteInput}
                  onChange={(e) => setRemoteInput(e.target.value)}
                  rows={2}
                  placeholder="Вставьте строку приглашения…"
                  className="w-full rounded-lg border border-white/[0.08] bg-[#0B0E13] p-2 font-mono text-[10px] text-[#E8EDF4] placeholder:text-[#556070]"
                />
                <button
                  type="button"
                  disabled={busy || !remoteInput.trim()}
                  onClick={() => void handleProcessRemoteCode()}
                  className="w-full rounded-lg border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-3 py-2 text-xs font-medium text-[#93C5FD] hover:bg-[#3B82F6]/25 disabled:opacity-40 transition-colors"
                >
                  {manualTempPeerId ? 'Завершить соединение' : 'Принять Offer и создать Answer'}
                </button>
              </div>

              {generatedAnswer && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] text-[#22C55E]">
                    Отправьте этот ответный код (Answer) собеседнику:
                  </div>
                  <textarea
                    readOnly
                    value={generatedAnswer}
                    rows={3}
                    className="w-full rounded-lg border border-[#22C55E]/30 bg-[#0B0E13] p-2 font-mono text-[10px] text-[#B6C0CE]"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText('answer', generatedAnswer)}
                    className="w-full rounded-lg bg-[#22C55E] px-3 py-1.5 text-xs font-semibold text-[#06130B] hover:bg-[#16A34A] transition-colors"
                  >
                    {copiedId === 'answer' ? 'Answer скопирован!' : 'Скопировать Answer'}
                  </button>
                </div>
              )}
              </div>
            </details>
          </>
        ) : (
          <>
            {/* Import by IPFS CID */}
            <section className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#E8EDF4]">
                <Globe className="h-4 w-4 text-[#3B82F6]" />
                <span>Загрузить по IPFS CID</span>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={cidInput}
                  onChange={(e) => setCidInput(e.target.value)}
                  placeholder="bafkrei… или ipfs://…"
                  className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0B0E13] px-2.5 py-2 font-mono text-xs text-[#E8EDF4] placeholder:text-[#556070]"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleImportCid();
                  }}
                />
                <button
                  type="button"
                  disabled={fetchingCid || !cidInput.trim()}
                  onClick={() => void handleImportCid()}
                  className="inline-flex items-center justify-center rounded-lg bg-[#3B82F6] px-3 py-2 text-xs font-medium text-white hover:bg-[#2563EB] disabled:opacity-40 transition-colors shrink-0"
                >
                  {fetchingCid ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Найти'}
                </button>
              </div>
              <p className="text-[11px] text-[#7D8796]">
                Шлюз: <span className="font-mono text-[#A6B1C2]">{ipfsSettings.gatewayUrl}</span>
              </p>
            </section>

            {/* Summary */}
            <div className="flex items-center justify-between rounded-lg bg-[#151A22] px-3 py-2 text-xs text-[#8B95A5] tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5" />
                Файлы в комнате
              </span>
              <span className="font-mono text-[#E8EDF4]">
                {roomFiles.length} · {formatBytes(totalBytes)}
              </span>
            </div>

            {/* File list */}
            {roomFiles.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.09] px-4 py-6 text-center text-xs text-[#8B95A5]">
                В этой комнате пока нет файлов. Перетащите файл в окно чата или нажмите скрепку.
              </div>
            ) : (
              <div className="space-y-2">
                {roomFiles.map((f) => (
                  <div
                    key={f.fileId}
                    className="rounded-xl border border-white/[0.06] bg-[#151A22] p-2.5"
                  >
                    <div className="truncate text-xs font-medium text-[#E8EDF4]" title={f.name}>
                      {f.name}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-[#8B95A5] tabular-nums">
                      <span>{formatBytes(f.size)}</span>
                      <span className="inline-flex items-center gap-1">
                        {f.transferMode === 'ipfs' ? (
                          <Globe className="h-3 w-3 text-[#3B82F6]" />
                        ) : (
                          <Lock className="h-3 w-3 text-[#22C55E]" />
                        )}
                        {f.transferMode === 'ipfs' ? 'IPFS' : 'E2EE'}
                      </span>
                    </div>
                    {f.cid && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-white/[0.05] pt-1.5 font-mono text-[10px] text-[#6E798B]">
                        <span className="truncate" title={f.cid}>
                          {f.cid.slice(0, 14)}…{f.cid.slice(-6)}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void copyText(f.fileId, f.cid)}
                            className="hover:text-white transition-colors"
                            title="Скопировать CID"
                          >
                            {copiedId === f.fileId ? (
                              <Check className="h-3 w-3 text-[#22C55E]" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                          <a
                            href={buildIpfsGatewayUrl(f.cid, ipfsSettings.gatewayUrl)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:text-white transition-colors"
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
