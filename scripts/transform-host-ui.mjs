import fs from 'fs';

function apply(file, reps) {
  let src = fs.readFileSync(file, 'utf8');
  for (const [oldStr, newStr] of reps) {
    if (!src.includes(oldStr)) {
      console.error('Pattern not found in ' + file + ':\n' + oldStr.slice(0, 120));
      process.exit(1);
    }
    src = src.replace(oldStr, newStr);
  }
  fs.writeFileSync(file, src);
  console.log('Transformed ' + file);
}

apply('src/types/volna.ts', [
  [
    '  unreadCount: number;\n}',
    '  unreadCount: number;\n  hostMode?: boolean;\n  hostPeerId?: string;\n}',
  ],
  [
    '  volume?: number; // 0..2\n}',
    '  volume?: number; // 0..2\n  virtual?: boolean; // relayed via host, no direct PC\n}',
  ],
  [
    '  roomKeyJwk?: JsonWebKey;\n}',
    '  roomKeyJwk?: JsonWebKey;\n  hostMode?: boolean;\n}',
  ],
]);

apply('src/components/CreateModal.tsx', [
  [
    '  onCreateRoom: (name: string, kind: RoomKind, topic: string) => Promise<void>;',
    '  onCreateRoom: (name: string, kind: RoomKind, topic: string, hostMode?: boolean) => Promise<void>;',
  ],
  [
    "  const [roomKind, setRoomKind] = useState<RoomKind>('text');",
    "  const [roomKind, setRoomKind] = useState<RoomKind>('text');\n  const [hostMode, setHostMode] = useState(false);",
  ],
  [
    '        await onCreateRoom(name.trim(), roomKind, topic.trim());',
    '        await onCreateRoom(name.trim(), roomKind, topic.trim(), hostMode);',
  ],
  [
    '          <label className="block space-y-1.5">\n            <span className="text-xs text-[#8B95A5]">\n              {activeMode === \'group\' && \'Название группы\'}',
    '          {activeMode === \'room\' && roomKind === \'voice\' && (\n            <label className="flex items-start gap-2.5 rounded-xl border border-white/[0.07] bg-[#151A22] px-3 py-2.5 cursor-pointer">\n              <input\n                type="checkbox"\n                checked={hostMode}\n                onChange={(e) => setHostMode(e.target.checked)}\n                className="mt-0.5 h-4 w-4 accent-[#22C55E]"\n              />\n              <span className="text-[11px] leading-relaxed text-[#D1D8E2]">\n                <span className="font-semibold text-[#E8EDF4]">Хост-режим (до 10 человек, без сервера)</span>\n                <br />\n                Вы ретранслируете голос участников. Новичку нужен один код приглашения от вас —\n                остальные подключаются через вас.\n              </span>\n            </label>\n          )}\n\n          <label className="block space-y-1.5">\n            <span className="text-xs text-[#8B95A5]">\n              {activeMode === \'group\' && \'Название группы\'}',
  ],
]);

apply('src/components/VoiceStage.tsx', [
  [
    '              <span>{preset.label}</span>',
    '              <span>{preset.label}</span>\n              {room.hostMode && (\n                <>\n                  <span aria-hidden="true">·</span>\n                  <span className="text-[#22C55E]">Хост-режим</span>\n                </>\n              )}',
  ],
  [
    "                  {peer.inVoice ? (peer.speaking ? 'Говорит' : 'В голосе') : 'В чате P2P'}\n                </div>",
    "                  {peer.inVoice ? (peer.speaking ? 'Говорит' : 'В голосе') : 'В чате P2P'}\n                  {peer.virtual ? ' · через хоста' : ''}\n                </div>",
  ],
  [
    '                {peer.inVoice && (',
    '                {peer.inVoice && !peer.virtual && (',
  ],
]);

apply('src/components/RightInspector.tsx', [
  [
    'Откройте Volna в другой вкладке',
    'Откройте Gamers Speak в другой вкладке',
  ],
  [
    '              <p className="text-[11px] leading-relaxed text-[#7D8796]">\n                Если нужно соединиться напрямую без сигналинг-сервера, обменяйтесь кодами через любой мессенджер.\n              </p>',
    '              <p className="text-[11px] leading-relaxed text-[#7D8796]">\n                Если нужно соединиться напрямую без сигналинг-сервера, обменяйтесь кодами через любой мессенджер.\n              </p>\n              {room.hostMode && (\n                <div className="rounded-lg border border-[#22C55E]/30 bg-[#22C55E]/10 px-3 py-2 text-[11px] leading-relaxed text-[#86EFAC]">\n                  {room.hostPeerId\n                    ? \'Хост-режим: вы подключены через создателя комнаты. Голос остальных участников ретранслируется хостом.\'\n                    : \'Хост-режим: вы — хост. Создайте код приглашения для каждого участника (до 10). Голос и чат идут через вас.\'}\n                </div>\n              )}',
  ],
]);

const readmeSection = `
## Хост-режим (голос до 10 человек без сервера)

Создатель комнаты становится **хостом** и ретранслирует голос участников:

1. Создайте голосовую комнату с галочкой **«Хост-режим»**.
2. Откройте «P2P и защита» → **«Создать код приглашения (Offer)»** — для каждого участника свой код.
3. Новичок вставляет ваш Offer у себя («Принять Offer и создать Answer») и отправляет вам Answer — **один обмен кодами вместо девяти**.
4. Вы вставляете Answer («Завершить соединение») — участник в комнате.

Как это работает:
- Хост принимает аудио каждого гостя, микширует через WebAudio и отправляет каждому **персональный микс** (без его собственного голоса — без эха).
- Чат, файлы и присутствие ретранслируются хостом; гости видят всех участников (пометка «через хоста»).
- Гостям не нужны прямые соединения друг с другом — только с хостом.
- Хосту желательно быть на ПК: он декодирует/кодирует аудио всех участников.
- Если хост выходит — комната завершается (миграция хоста планируется позже).
- Регулятор громкости для участников «через хоста» недоступен (звук идёт одним миксом).

Хост-режим работает через коды приглашений и не требует сигнального сервера. Вход в хост-комнату — по коду приглашения Offer, а не по коду комнаты.
`;

let readme = fs.readFileSync('README.md', 'utf8');
if (!readme.includes('## Хост-режим')) {
  readme += readmeSection;
  fs.writeFileSync('README.md', readme);
  console.log('Transformed README.md');
}
