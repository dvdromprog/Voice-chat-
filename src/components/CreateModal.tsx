import { useEffect, useState } from 'react';
import { ClipboardPaste, Cpu, Hash, Link2, Lock, Server, Volume2, X } from 'lucide-react';
import { AVATAR_COLORS } from '../types/volna';
import type { RoomKind, RoomTransport } from '../types/volna';
import type { DeviceAnalysis } from '../lib/device';
import { parseJoinInput } from '../lib/invite';

export type CreateModalMode = 'group' | 'room' | 'dm' | 'join';

interface CreateModalProps {
  mode: CreateModalMode;
  groupName?: string;
  onClose: () => void;
  onCreateGroup: (name: string, color: string) => Promise<void>;
  onCreateRoom: (
    name: string,
    kind: RoomKind,
    topic: string,
    hostMode?: boolean,
    transport?: RoomTransport,
    sfuUrl?: string
  ) => Promise<void>;
  device?: DeviceAnalysis | null;
  sfu?: { url: string; maxPeers: number };
  onCreateDm: (name: string, signalCode?: string) => Promise<void>;
  onJoinByCode: (name: string, signalCode: string, kind: RoomKind) => Promise<void>;
}

export function CreateModal({
  mode,
  groupName,
  onClose,
  onCreateGroup,
  onCreateRoom,
  onCreateDm,
  onJoinByCode,
  device = null,
  sfu = { url: '', maxPeers: 0 },
}: CreateModalProps) {
  const [activeMode, setActiveMode] = useState<CreateModalMode>(mode);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [signalCode, setSignalCode] = useState('');
  const [roomKind, setRoomKind] = useState<RoomKind>(mode === 'join' ? 'voice' : 'text');
  // Voice rooms default to host mode: the creator relays, nobody needs a server.
  const [hostMode, setHostMode] = useState(true);
  const [transport, setTransport] = useState<RoomTransport>(sfu.url.trim() ? 'sfu' : 'p2p');
  const [color, setColor] = useState(AVATAR_COLORS[0]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (activeMode === 'group') {
        if (!name.trim()) throw new Error('Введите название группы.');
        await onCreateGroup(name.trim(), color);
      } else if (activeMode === 'room') {
        if (!name.trim()) throw new Error('Введите название комнаты.');
        if (roomKind === 'voice' && transport === 'sfu' && !sfu.url.trim()) {
          throw new Error('Сначала впишите адрес своего SFU в Настройки → «Свой SFU».');
        }
        await onCreateRoom(
          name.trim(),
          roomKind,
          topic.trim(),
          hostMode,
          roomKind === 'voice' ? transport : 'p2p',
          sfu.url.trim() || undefined
        );
      } else if (activeMode === 'dm') {
        if (!name.trim()) throw new Error('Введите имя собеседника или название чата.');
        await onCreateDm(name.trim(), signalCode.trim() || undefined);
      } else if (activeMode === 'join') {
        const parsed = parseJoinInput(signalCode);
        if (!parsed) throw new Error('Вставьте ссылку-приглашение или код комнаты.');
        const kind = signalCode.includes('join=') ? parsed.kind : roomKind;
        await onJoinByCode(parsed.code, parsed.code, kind);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка создания.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="safe-overlay fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="volna-scroll max-h-full w-full max-w-md overflow-y-auto rounded-t-2xl border border-white/[0.1] bg-[#11151B] shadow-2xl sm:max-h-[90vh] sm:rounded-2xl">
        <div className="sticky top-0 z-10 flex h-14 items-center justify-between border-b border-white/[0.07] bg-[#11151B] px-4 sm:px-5">
          <h2 className="text-sm font-semibold text-[#E8EDF4]">
            {activeMode === 'group' && 'Новая группа'}
            {activeMode === 'room' && `Новая комната${groupName ? ` · ${groupName}` : ''}`}
            {activeMode === 'dm' && 'Личный P2P-чат'}
            {activeMode === 'join' && 'Войти по коду комнаты'}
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

        {/* Mode switcher for convenience */}
        <div className="grid grid-cols-2 gap-1 border-b border-white/[0.06] bg-[#0B0E13] px-4 py-2 sm:flex">
          {(
            [
              ['join', 'Войти по коду'],
              ['room', 'Комната'],
              ['dm', 'P2P-чат'],
              ['group', 'Группа'],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                setActiveMode(m);
                setError(null);
              }}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors sm:shrink-0 sm:whitespace-nowrap sm:py-1 ${
                activeMode === m
                  ? 'bg-[#1D2430] text-[#E8EDF4]'
                  : 'text-[#8B95A5] hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-4 sm:p-5">
          {error && (
            <div className="rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
              {error}
            </div>
          )}

          {(activeMode === 'room' || activeMode === 'join') && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setRoomKind('text')}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                  roomKind === 'text'
                    ? 'border-[#3B82F6] bg-[#3B82F6]/10 text-[#E8EDF4]'
                    : 'border-white/[0.07] bg-[#151A22] text-[#8B95A5]'
                }`}
              >
                <Hash className="h-4 w-4 shrink-0" />
                <span>Текстовая</span>
              </button>
              <button
                type="button"
                onClick={() => setRoomKind('voice')}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                  roomKind === 'voice'
                    ? 'border-[#22C55E] bg-[#22C55E]/10 text-[#E8EDF4]'
                    : 'border-white/[0.07] bg-[#151A22] text-[#8B95A5]'
                }`}
              >
                <Volume2 className="h-4 w-4 shrink-0" />
                <span>Голосовая</span>
              </button>
            </div>
          )}

          {activeMode === 'room' && roomKind === 'voice' && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTransport('p2p')}
                  className={`flex flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    transport === 'p2p'
                      ? 'border-[#22C55E] bg-[#22C55E]/10'
                      : 'border-white/[0.07] bg-[#151A22]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E8EDF4]">
                    <Cpu className="h-3.5 w-3.5" /> Напрямую
                  </span>
                  <span className="text-[10px] leading-snug text-[#8B95A5]">
                    Без сервера, лимит задаёт ваше устройство
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setTransport('sfu')}
                  className={`flex flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    transport === 'sfu'
                      ? 'border-[#3B82F6] bg-[#3B82F6]/10'
                      : 'border-white/[0.07] bg-[#151A22]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E8EDF4]">
                    <Server className="h-3.5 w-3.5" /> Через свой SFU
                  </span>
                  <span className="text-[10px] leading-snug text-[#8B95A5]">
                    {sfu.url.trim()
                      ? sfu.maxPeers > 0
                        ? `Сервер держит до ${sfu.maxPeers}`
                        : 'Сервер настроен'
                      : 'Адрес задаётся в настройках'}
                  </span>
                </button>
              </div>

              {transport === 'p2p' ? (
                <>
                  <label className="flex items-start gap-2.5 rounded-xl border border-white/[0.07] bg-[#151A22] px-3 py-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hostMode}
                      onChange={(e) => setHostMode(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#22C55E]"
                    />
                    <span className="text-[11px] leading-relaxed text-[#D1D8E2]">
                      <span className="font-semibold text-[#E8EDF4]">
                        Хост-режим (до {device?.maxHostGuests ?? 10} человек на этом устройстве)
                      </span>
                      <br />
                      Ваше устройство микширует голос участников, остальные подключаются только к вам.
                      Выключите, если хотите прямые связи каждый-с-каждым на 2–4 человека.
                    </span>
                  </label>
                  {device && (
                    <div className="rounded-lg bg-[#151A22] px-3 py-2 text-[11px] leading-relaxed text-[#8B95A5]">
                      <span className="font-semibold text-[#D1D8E2]">
                        {device.tierLabel} · {device.cores} ядер
                        {device.memoryGb ? ` · ${device.memoryGb} ГБ ОЗУ` : ''}
                      </span>
                      <br />
                      {device.summary}
                      {device.sfuRecommended && (
                        <>
                          <br />
                          Для больших комнат (32+) подключите свой SFU-сервер — тогда лимит задаёт
                          сервер, а телефон только отправляет свой голос.
                        </>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-lg bg-[#151A22] px-3 py-2 text-[11px] leading-relaxed text-[#8B95A5]">
                  {sfu.url.trim() ? (
                    <>
                      Голос и чат пойдут через <span className="font-mono text-[#D1D8E2]">{sfu.url}</span>.
                      Лимит участников определяет сервер — слабое устройство больше не узкое место.
                    </>
                  ) : (
                    <>
                      Адрес сервера пока не задан. Откройте Настройки → «Свой SFU», вставьте адрес
                      арендованного VPS и токен, затем вернитесь сюда.
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          <label className={`block space-y-1.5 ${activeMode === 'join' ? 'hidden' : ''}`}>
            <span className="text-xs text-[#8B95A5]">
              {activeMode === 'group' && 'Название группы'}
              {activeMode === 'room' && 'Название комнаты'}
              {activeMode === 'dm' && 'Имя собеседника'}
            </span>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              placeholder={
                activeMode === 'group'
                  ? 'Команда проекта'
                  : activeMode === 'room'
                    ? roomKind === 'voice'
                      ? 'Созвон'
                      : 'обсуждение'
                    : activeMode === 'dm'
                      ? 'Алексей'
                      : 'Общая комната'
              }
              className="w-full rounded-lg border border-white/[0.09] bg-[#0B0E13] px-3 py-2.5 text-sm text-[#E8EDF4] placeholder:text-[#556070]"
            />
          </label>

          {activeMode === 'room' && (
            <label className="block space-y-1.5">
              <span className="text-xs text-[#8B95A5]">Описание (необязательно)</span>
              <input
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                maxLength={90}
                placeholder="Короткая тема комнаты"
                className="w-full rounded-lg border border-white/[0.09] bg-[#0B0E13] px-3 py-2 text-xs text-[#E8EDF4] placeholder:text-[#556070]"
              />
            </label>
          )}

          {activeMode === 'group' && (
            <div className="space-y-2">
              <span className="block text-xs text-[#8B95A5]">Цвет значка</span>
              <div className="grid grid-cols-8 gap-1.5">
                {AVATAR_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`aspect-square w-full rounded-lg ${color === c ? 'ring-2 ring-white' : 'opacity-75 hover:opacity-100'}`}
                    style={{ backgroundColor: c }}
                    aria-label={`Цвет ${c}`}
                  />
                ))}
              </div>
            </div>
          )}

          {(activeMode === 'dm' || activeMode === 'join') && (
            <label className="block space-y-1.5">
              <span className="inline-flex items-center gap-1.5 text-xs text-[#8B95A5]">
                <Link2 className="h-3.5 w-3.5" />
                {activeMode === 'dm'
                  ? 'Общий код P2P (необязательно — создастся автоматически)'
                  : 'Ссылка-приглашение или код комнаты'}
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  autoFocus={activeMode === 'join'}
                  value={signalCode}
                  onChange={(e) => setSignalCode(e.target.value)}
                  placeholder={
                    activeMode === 'join' ? 'вставьте ссылку или код' : 'volna-xxxxxx'
                  }
                  className="min-w-0 flex-1 rounded-lg border border-white/[0.09] bg-[#0B0E13] px-3 py-2.5 font-mono text-xs text-[#E8EDF4] placeholder:text-[#556070]"
                />
                {activeMode === 'join' && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const text = await navigator.clipboard.readText();
                        if (text) setSignalCode(text.trim());
                      } catch {
                        setError('Не удалось прочитать буфер обмена — вставьте вручную.');
                      }
                    }}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.09] bg-[#151A22] text-[#8B95A5] transition-colors hover:text-white"
                    title="Вставить из буфера"
                  >
                    <ClipboardPaste className="h-4 w-4" />
                  </button>
                )}
              </div>
              {activeMode === 'join' && (
                <span className="block text-[11px] leading-relaxed text-[#6E798B]">
                  Подойдёт и ссылка вида …/#join=volna-ab12cd-gen, и сам код.
                </span>
              )}
            </label>
          )}

          <div className="flex items-center gap-2 rounded-lg bg-[#151A22] px-3 py-2 text-[11px] text-[#8B95A5]">
            <Lock className="h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
            <span>
              Все сообщения шифруются локально (AES-GCM 256) и сохраняются только на вашем устройстве.
            </span>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-xs font-medium text-[#8B95A5] hover:text-white transition-colors"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2563EB] disabled:opacity-50 transition-colors"
            >
              {activeMode === 'join' ? 'Войти в комнату' : 'Создать'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
