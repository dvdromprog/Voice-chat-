import { useEffect, useState } from 'react';
import { Hash, Link2, Lock, Volume2, X } from 'lucide-react';
import { AVATAR_COLORS } from '../types/volna';
import { parseInviteInput } from '../lib/invite';
import type { RoomKind } from '../types/volna';

export type CreateModalMode = 'group' | 'room' | 'dm' | 'join';

interface CreateModalProps {
  mode: CreateModalMode;
  groupName?: string;
  onClose: () => void;
  onCreateGroup: (name: string, color: string) => Promise<void>;
  onCreateRoom: (name: string, kind: RoomKind, topic: string, hostMode?: boolean) => Promise<void>;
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
}: CreateModalProps) {
  const [activeMode, setActiveMode] = useState<CreateModalMode>(mode);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [signalCode, setSignalCode] = useState('');
  const [roomKind, setRoomKind] = useState<RoomKind>('text');
  const [hostMode, setHostMode] = useState(true);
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
        await onCreateRoom(name.trim(), roomKind, topic.trim(), hostMode);
      } else if (activeMode === 'dm') {
        if (!name.trim()) throw new Error('Введите имя собеседника или название чата.');
        await onCreateDm(name.trim(), signalCode.trim() || undefined);
      } else if (activeMode === 'join') {
        const target = parseInviteInput(signalCode);
        if (!target) throw new Error('Вставьте ссылку-приглашение или код комнаты.');
        await onJoinByCode(name.trim() || target.code, target.code, target.kind);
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
      className="safe-top fixed inset-0 z-50 flex items-end justify-center bg-scrim p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="volna-scroll safe-bottom max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-white/[0.1] bg-sidebar shadow-2xl sm:rounded-2xl">
        <div className="flex h-14 items-center justify-between border-b border-line px-5">
          <h2 className="text-sm font-semibold text-ink">
            {activeMode === 'group' && 'Новая группа'}
            {activeMode === 'room' && `Новая комната${groupName ? ` · ${groupName}` : ''}`}
            {activeMode === 'dm' && 'Личный P2P-чат'}
            {activeMode === 'join' && 'Войти по ссылке'}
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

        {/* Mode switcher for convenience */}
        <div className="flex gap-1 border-b border-line bg-rail px-4 py-2 overflow-x-auto">
          {(
            [
              ['room', 'Комната'],
              ['dm', 'P2P-чат'],
              ['group', 'Группа'],
              ['join', 'По ссылке'],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                setActiveMode(m);
                setError(null);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeMode === m
                  ? 'bg-surface-hover text-ink'
                  : 'text-ink-muted hover:text-ink-strong'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger-soft">
              {error}
            </div>
          )}

          {activeMode === 'room' && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setRoomKind('text')}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                  roomKind === 'text'
                    ? 'border-accent bg-accent/10 text-ink'
                    : 'border-line bg-surface text-ink-muted'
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
                    ? 'border-live bg-live/10 text-ink'
                    : 'border-line bg-surface text-ink-muted'
                }`}
              >
                <Volume2 className="h-4 w-4 shrink-0" />
                <span>Голосовая</span>
              </button>
            </div>
          )}

          {activeMode === 'room' && (
            <label className="flex items-start gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={hostMode}
                onChange={(e) => setHostMode(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-live"
              />
              <span className="text-[11px] leading-relaxed text-ink">
                <span className="font-semibold text-ink">
                  Я хост комнаты — до 32 участников, без сервера
                </span>
                <br />
                Ваш компьютер становится сервером комнаты: он передаёт сообщения, файлы и голос
                остальным. История хранится у вас и у каждого участника. Без хоста комната работает
                напрямую и вмещает до 8 человек.
              </span>
            </label>
          )}

          <label className="block space-y-1.5">
            <span className="text-xs text-ink-muted">
              {activeMode === 'group' && 'Название группы'}
              {activeMode === 'room' && 'Название комнаты'}
              {activeMode === 'dm' && 'Имя собеседника'}
              {activeMode === 'join' && 'Локальное название (необязательно)'}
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
              className="w-full rounded-lg border border-line bg-rail px-3 py-2.5 text-sm text-ink placeholder:text-ink-subtle"
            />
          </label>

          {activeMode === 'room' && (
            <label className="block space-y-1.5">
              <span className="text-xs text-ink-muted">Описание (необязательно)</span>
              <input
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                maxLength={90}
                placeholder="Короткая тема комнаты"
                className="w-full rounded-lg border border-line bg-rail px-3 py-2 text-xs text-ink placeholder:text-ink-subtle"
              />
            </label>
          )}

          {activeMode === 'group' && (
            <div className="space-y-2">
              <span className="block text-xs text-ink-muted">Цвет значка</span>
              <div className="flex flex-wrap gap-2">
                {AVATAR_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`h-7 w-7 rounded-lg ${color === c ? 'ring-2 ring-ink-strong' : 'opacity-75 hover:opacity-100'}`}
                    style={{ backgroundColor: c }}
                    aria-label={`Цвет ${c}`}
                  />
                ))}
              </div>
            </div>
          )}

          {activeMode === 'join' && (
            <label className="block space-y-1.5">
              <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
                <Link2 className="h-3.5 w-3.5" />
                Ссылка или код приглашения
              </span>
              <input
                type="text"
                value={signalCode}
                onChange={(e) => setSignalCode(e.target.value)}
                placeholder="https://…/j/k7m2p9 или k7m2p9"
                className="w-full rounded-lg border border-line bg-rail px-3 py-2.5 font-mono text-xs text-ink placeholder:text-ink-subtle"
              />
              <span className="block text-[11px] leading-relaxed text-ink-muted">
                Подойдёт и полная ссылка, и короткий код. Тип комнаты определяется автоматически.
              </span>
            </label>
          )}

          {activeMode === 'dm' && (
            <label className="block space-y-1.5">
              <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
                <Link2 className="h-3.5 w-3.5" />
                Общий код P2P (необязательно — создастся автоматически)
              </span>
              <input
                type="text"
                value={signalCode}
                onChange={(e) => setSignalCode(e.target.value)}
                placeholder="k7m2p9"
                className="w-full rounded-lg border border-line bg-rail px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-subtle"
              />
            </label>
          )}

          <div className="flex items-center gap-2 rounded-lg bg-surface px-3 py-2 text-[11px] text-ink-muted">
            <Lock className="h-3.5 w-3.5 shrink-0 text-live" />
            <span>
              Все сообщения шифруются локально (AES-GCM 256) и сохраняются только на вашем устройстве.
            </span>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-xs font-medium text-ink-muted hover:text-ink-strong transition-colors"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
            >
              {activeMode === 'join' ? 'Войти' : 'Создать'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
