import fs from 'fs';
import path from 'path';

const manifestPath = 'src-tauri/gen/android/app/src/main/AndroidManifest.xml';
const gradlePath = 'src-tauri/gen/android/app/build.gradle.kts';

let manifest = fs.readFileSync(manifestPath, 'utf8');
const permissions = [
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
];
const toAdd = permissions
  .filter((p) => !manifest.includes(p))
  .map((p) => '    <uses-permission android:name="' + p + '" />')
  .join('\n');
if (toAdd) {
  if (!manifest.includes('<application')) {
    throw new Error('AndroidManifest.xml: <application> not found');
  }
  manifest = manifest.replace('<application', toAdd + '\n    <application');
  fs.writeFileSync(manifestPath, manifest);
  console.log('Manifest permissions added');
}

const keystoreB64 = process.env.ANDROID_KEYSTORE_BASE64;
if (!keystoreB64) {
  console.log('No ANDROID_KEYSTORE_BASE64 secret — release APK will not be signed (CI builds debug APK).');
  process.exit(0);
}

const keystorePath = process.env.ANDROID_KEYSTORE_PATH;
if (!keystorePath) throw new Error('ANDROID_KEYSTORE_PATH is not set');
fs.mkdirSync(path.dirname(keystorePath), { recursive: true });
fs.writeFileSync(keystorePath, Buffer.from(keystoreB64, 'base64'));
console.log('Keystore written to ' + keystorePath);

let gradle = fs.readFileSync(gradlePath, 'utf8');
if (gradle.includes('signingConfigs')) {
  console.log('Signing already configured');
  process.exit(0);
}

const signingBlock = [
  '    signingConfigs {',
  '        create("release") {',
  '            storeFile = file(System.getenv("ANDROID_KEYSTORE_PATH"))',
  '            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")',
  '            keyAlias = System.getenv("ANDROID_KEY_ALIAS")',
  '            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")',
  '        }',
  '    }',
  '',
].join('\n');

if (!gradle.includes('    buildTypes {')) {
  throw new Error('build.gradle.kts: buildTypes block not found');
}
gradle = gradle.replace('    buildTypes {', signingBlock + '    buildTypes {');

if (!gradle.includes('        release {')) {
  throw new Error('build.gradle.kts: release buildType not found');
}
gradle = gradle.replace(
  '        release {',
  '        release {\n            signingConfig = signingConfigs.getByName("release")'
);

fs.writeFileSync(gradlePath, gradle);
console.log('Release signing configured');
