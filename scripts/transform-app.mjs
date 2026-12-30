import fs from 'fs';

const file = 'src/App.tsx';
let src = fs.readFileSync(file, 'utf8');

const reps = [
  [
    "import { useCallback, useEffect, useMemo, useRef, useState } from 'react';",
    "import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';",
  ],
  [
`import { MessageAttachment } from './components/MessageAttachment';
import { VoiceStage } from './components/VoiceStage';
import { RightInspector } from './components/RightInspector';
import { SettingsModal } from './components/SettingsModal';
import type { SettingsTab } from './components/SettingsModal';
import { CreateModal } from './components/CreateModal';
import type { CreateModalMode } from './components/CreateModal';
`,
`import { MessageAttachment } from './components/MessageAttachment';
import { VoiceStage } from './components/VoiceStage';
import type { SettingsTab } from './components/SettingsModal';
import type { CreateModalMode } from './components/CreateModal';

const RightInspector = lazy(() =>
  import('./components/RightInspector').then((m) => ({ default: m.RightInspector }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const CreateModal = lazy(() =>
  import('./components/CreateModal').then((m) => ({ default: m.CreateModal }))
);
`
  ],
  [
    '{/* Volna Brand Mark */}',
    '{/* GS Brand Mark */}',
  ],
  [
`            title="Volna — локальный P2P-мессенджер"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M3 12c2.5-5 4.5-5 7 0s4.5 5 7 0 2.5-2.5 4-2.5"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
`,
`            title="Gamers Speak — приватный P2P-голос и чат"
          >
            <img
              src={import.meta.env.BASE_URL + 'logo.svg'}
              alt="GS"
              className="h-7 w-7"
            />
          </button>
`
  ],
  [
    "activeGroup?.name || 'Volna'",
    "activeGroup?.name || 'Gamers Speak'",
  ],
  [
`        <div className="hidden lg:flex h-full">
          <RightInspector
`,
`        <div className="hidden lg:flex h-full">
          <Suspense fallback={null}>
          <RightInspector
`
  ],
  [
`            onFetchIpfsCid={handleFetchIpfsCid}
          />
        </div>
      )}

      {/* Mobile Inspector Overlay */}
`,
`            onFetchIpfsCid={handleFetchIpfsCid}
          />
          </Suspense>
        </div>
      )}

      {/* Mobile Inspector Overlay */}
`
  ],
  [
`          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setInspectorTab(null);
          }}
        >
          <RightInspector
`,
`          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setInspectorTab(null);
          }}
        >
          <Suspense fallback={null}>
          <RightInspector
`
  ],
  [
`            onFetchIpfsCid={handleFetchIpfsCid}
          />
        </div>
      )}

      {/* Modals */}
`,
`            onFetchIpfsCid={handleFetchIpfsCid}
          />
          </Suspense>
        </div>
      )}

      {/* Modals */}
`
  ],
  [
`      {settingsOpen && (
        <SettingsModal
`,
`      {settingsOpen && (
        <Suspense fallback={null}>
        <SettingsModal
`
  ],
  [
`          onDataWipedOrRestored={async () => {
            handleLeaveVoice();
            await bootstrap();
          }}
        />
      )}
`,
`          onDataWipedOrRestored={async () => {
            handleLeaveVoice();
            await bootstrap();
          }}
        />
        </Suspense>
      )}
`
  ],
  [
`      {createMode && (
        <CreateModal
`,
`      {createMode && (
        <Suspense fallback={null}>
        <CreateModal
`
  ],
  [
`          onJoinByCode={handleJoinByCode}
        />
      )}
    </div>
  );
}
`,
`          onJoinByCode={handleJoinByCode}
        />
        </Suspense>
      )}
    </div>
  );
}
`
  ],
];

for (const [oldStr, newStr] of reps) {
  if (!src.includes(oldStr)) {
    console.error('Pattern not found in ' + file + ':\n' + oldStr.slice(0, 120));
    process.exit(1);
  }
  src = src.replace(oldStr, newStr);
}

fs.writeFileSync(file, src);
console.log('Transformed ' + file);
