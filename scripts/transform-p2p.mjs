import fs from 'fs';

const file = 'src/lib/p2p.ts';
let src = fs.readFileSync(file, 'utf8');

const reps = [
  [
`  updateSettings(settings: AppSettings): void {
    const prevRelay = this.settings.useSignalingRelay;
    this.settings = settings;
    if (settings.useSignalingRelay && !prevRelay) {
      this.connectWebSocket();
    } else if (!settings.useSignalingRelay && prevRelay) {
      this.disconnectWebSocket();
      this.callbacks.onSignalingState('local-only');
    }
`,
`  updateSettings(settings: AppSettings): void {
    const prevRelay = this.settings.useSignalingRelay;
    const prevSignalUrl = this.settings.signalServerUrl;
    this.settings = settings;
    if (settings.useSignalingRelay && !prevRelay) {
      this.connectWebSocket();
    } else if (!settings.useSignalingRelay && prevRelay) {
      this.disconnectWebSocket();
      this.callbacks.onSignalingState('local-only');
    } else if (
      settings.useSignalingRelay &&
      prevRelay &&
      settings.signalServerUrl !== prevSignalUrl
    ) {
      this.disconnectWebSocket();
      this.connectWebSocket();
    }
`
  ],
  [
`  private connectWebSocket(): void {
`,
`  private resolveSignalUrl(): string | null {
    const configured = this.settings.signalServerUrl.trim();
    if (configured) {
      try {
        const u = new URL(configured);
        u.protocol = u.protocol === 'https:' || u.protocol === 'wss:' ? 'wss:' : 'ws:';
        u.pathname = '/ws/signal';
        u.search = '';
        u.hash = '';
        return u.toString();
      } catch {
        return null;
      }
    }
    // Same-origin fallback only makes sense when served over http(s) by server.ts
    if (!/^https?:$/.test(window.location.protocol)) return null;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + window.location.host + '/ws/signal';
  }

  private connectWebSocket(): void {
`
  ],
  [
`    this.callbacks.onSignalingState('connecting');
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = \`\${proto}//\${window.location.host}/ws/signal\`;
    try {
`,
`    const url = this.resolveSignalUrl();
    if (!url) {
      this.callbacks.onSignalingState('local-only');
      return;
    }
    this.callbacks.onSignalingState('connecting');
    try {
`
  ],
  [
`      ws.onclose = () => {
        this.ws = null;
`,
`      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
`
  ],
  [
`    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
`,
`    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // socket may already be closing
      }
    }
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
