import fs from 'fs';

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Usage: node scripts/set-version.mjs <major.minor.patch>');
  process.exit(1);
}

const pkgPath = 'package.json';
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
pkg.version = version;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

const confPath = 'src-tauri/tauri.conf.json';
const conf = fs.readFileSync(confPath, 'utf8');
// Rewrite the field in place so the file keeps its original formatting.
fs.writeFileSync(confPath, conf.replace(/("version":\s*")[^"]*(")/, '$1' + version + '$2'));

const cargoPath = 'src-tauri/Cargo.toml';
let cargo = fs.readFileSync(cargoPath, 'utf8');
cargo = cargo.replace(/^version = "[^"]*"/m, 'version = "' + version + '"');
fs.writeFileSync(cargoPath, cargo);

console.log('Version set to ' + version);
