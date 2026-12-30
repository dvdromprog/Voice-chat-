import fs from 'fs';

function apply(file, reps) {
  let src = fs.readFileSync(file, 'utf8');
  for (const [oldStr, newStr, all] of reps) {
    if (!src.includes(oldStr)) {
      console.error('Pattern not found in ' + file + ':\n' + oldStr.slice(0, 120));
      process.exit(1);
    }
    src = all ? src.split(oldStr).join(newStr) : src.replace(oldStr, newStr);
  }
  fs.writeFileSync(file, src);
  console.log('Transformed ' + file);
}

apply('src/App.tsx', [
  [
    "import { VolnaP2PEngine } from './lib/p2p';\n",
    "import { VolnaP2PEngine } from './lib/p2p';\nimport { parseInviteHash, clearInviteHash } from './lib/invite';\n",
  ],
  [
`    showToast(\`Подключена P2P-комната: \${signalCode}\`);
  };
`,
`    showToast(\`Подключена P2P-комната: \${signalCode}\`);
  };

  // Auto-join from an invite link (#join=CODE&kind=voice)
  useEffect(() => {
    if (!ready) return;
    const invite = parseInviteHash();
    if (!invite) return;
    clearInviteHash();
    void handleJoinByCode(invite.code, invite.code, invite.kind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
`,
  ],
  [
`            ipfsSettings={settings.ipfs}
            onCreateOffer={handleManualCreateOffer}
`,
`            ipfsSettings={settings.ipfs}
            signalServerUrl={settings.signalServerUrl}
            onCreateOffer={handleManualCreateOffer}
`,
    true,
  ],
]);

apply('src/components/RightInspector.tsx', [
  [
    "import { buildIpfsGatewayUrl, extractIpfsCid, formatBytes } from '../lib/ipfs';\n",
    "import { buildIpfsGatewayUrl, extractIpfsCid, formatBytes } from '../lib/ipfs';\nimport { buildInviteLink } from '../lib/invite';\n",
  ],
  [
    '  ipfsSettings: IpfsSettings;\n',
    '  ipfsSettings: IpfsSettings;\n  signalServerUrl: string;\n',
  ],
  [
    '  ipfsSettings,\n  onCreateOffer,',
    '  ipfsSettings,\n  signalServerUrl,\n  onCreateOffer,',
  ],
  [
`              <p className="text-[11px] leading-relaxed text-[#7D8796]">
                Откройте Gamers Speak в другой вкладке или на другом ПК, нажмите «+» → «Войти по коду» и
                вставьте этот код. История не проходит через сервер.
              </p>`,
`              <button
                type="button"
                onClick={() =>
                  void copyText('invite-link', buildInviteLink(room.signalCode, room.kind, signalServerUrl))
                }
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-3 py-2 text-xs font-medium text-[#93C5FD] hover:bg-[#3B82F6]/25 transition-colors"
              >
                {copiedId === 'invite-link' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#22C55E]" />
                    <span>Ссылка скопирована</span>
                  </>
                ) : (
                  <>
                    <Link2 className="h-3.5 w-3.5" />
                    <span>Скопировать ссылку-приглашение</span>
                  </>
                )}
              </button>
              <p className="text-[11px] leading-relaxed text-[#7D8796]">
                Отправьте ссылку собеседнику — она откроет приложение и сразу подключит к комнате.
                Нужен доступный сигналинг-сервер (Настройки → «Сервер и обновления») или одна локальная сеть.
                История не проходит через сервер.
              </p>`,
  ],
]);
