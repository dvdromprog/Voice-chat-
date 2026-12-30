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

apply('src/App.tsx', [
  [
    '      className="flex h-screen w-screen overflow-hidden bg-[#0E1116] text-[#E8EDF4]"',
    '      className="app-shell flex w-screen overflow-hidden bg-[#0E1116] text-[#E8EDF4]"',
  ],
  [
    '      <main className="relative flex min-w-0 flex-1 flex-col bg-[#0E1116]">',
    '      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-[#0E1116]">',
  ],
  [
    '        <div className="volna-scroll flex-1 overflow-y-auto px-4 sm:px-6 py-4">',
    '        <div className="volna-scroll min-h-0 flex-1 overflow-y-auto px-4 sm:px-6 py-4">',
  ],
  [
    '          <div className="volna-scroll flex-1 overflow-y-auto px-2 py-2 space-y-0.5">',
    '          <div className="volna-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2 space-y-0.5">',
  ],
]);

apply('src/components/VoiceStage.tsx', [
  [
    '        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">',
    '        <div className="volna-scroll grid max-h-[46vh] grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2 md:grid-cols-3">',
  ],
]);

apply('src/components/RightInspector.tsx', [
  [
    '      <div className="volna-scroll flex-1 overflow-y-auto p-4 space-y-5">',
    '      <div className="volna-scroll min-h-0 flex-1 overflow-y-auto p-4 space-y-5">',
  ],
]);

apply('src/components/SettingsModal.tsx', [
  [
    '          <div className="volna-scroll flex-1 overflow-y-auto p-5 space-y-5">',
    '          <div className="volna-scroll min-h-0 flex-1 overflow-y-auto p-5 space-y-5">',
  ],
]);

apply('src/components/CreateModal.tsx', [
  [
    '      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-white/[0.1] bg-[#11151B] shadow-2xl">',
    '      <div className="volna-scroll max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/[0.1] bg-[#11151B] shadow-2xl">',
  ],
]);

let css = fs.readFileSync('src/index.css', 'utf8');
if (!css.includes('.app-shell')) {
  css += '\n/* Full-height app shell that respects mobile dynamic toolbars */\n.app-shell {\n  height: 100vh;\n  height: 100dvh;\n}\n';
  fs.writeFileSync('src/index.css', css);
  console.log('Transformed src/index.css');
}
