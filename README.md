# Gamers Speak (GS)

Приватный P2P-голос и чат для геймеров: локальная история, сквозное шифрование AES-GCM 256, голосовые комнаты Opus 48 кГц, файлы P2P/IPFS. Нативные приложения для **Windows**, **Linux** и **Android** на Tauri 2.

## Скачать

Готовые сборки — во вкладке **Releases** (репозиторий приватный, нужен доступ):

| Платформа | Файл |
|---|---|
| Windows (установщик) | `Gamers Speak_*_x64-setup.exe` |
| Windows (портативный) | `GamersSpeak-*-portable-x64.exe` — без установки, все ресурсы внутри |
| Linux | `*.AppImage` (универсальный) или `*.deb` (Debian/Ubuntu) |
| Android | `*.apk` |

Каждый пуш в `main` автоматически собирает все платформы и публикует новый релиз с версией **1.0.x** (номер патча растёт на каждое изменение).

## Обновления

В приложении: **Настройки → «Сервер и обновления»**. Там же — автопроверка при запуске и баннер «доступна новая версия».

Репозиторий приватный, поэтому для проверки обновлений нужен **GitHub-токен** (fine-grained PAT с правом `Contents: Read` на этот репозиторий, либо classic `repo`). Токен хранится только на вашем устройстве (IndexedDB) и отправляется только на `api.github.com`.

## Работа без своего сервера

- **Полностью без сервера**: панель «P2P и защита» → обмен кодами приглашений (Offer/Answer). Соединение идёт напрямую между устройствами.
- **С сервером сигнализации**: автоматический поиск собеседников по коду комнаты. Сервер передаёт только рукопожатия WebRTC — сообщения, ключи, голос и файлы идут напрямую P2P и нигде не хранятся.

### Развернуть сервер сигнализации

```bash
npm install
npm run build
npm start            # PORT=3000, NODE_ENV=production
```

Или Docker:

```bash
docker build -t gamers-speak-signal .
docker run -d -p 3000:3000 --restart unless-stopped gamers-speak-signal
```

За HTTPS/WSS поставьте reverse-proxy (nginx/caddy). Пример nginx:

```nginx
location /ws/signal {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
}
```

В приложении укажите адрес в **Настройки → «Сервер и обновления» → Адрес сигнального сервера**, например `wss://gs.example.com`.

## Требования Linux для голоса

Tauri на Linux использует WebKitGTK. Для WebRTC/микрофона нужны:
- WebKitGTK **≥ 2.44** (свежие дистрибутивы: Ubuntu 24.04+, Fedora 40+, Arch);
- GStreamer-плагины: `gstreamer1.0-plugins-good`, `gstreamer1.0-plugins-bad`, `gstreamer1.0-libav` (в `.deb` уже в зависимостях; для AppImage установите вручную).

Если голос недоступен, приложение покажет предупреждение.

## Подпись Android (чтобы обновления ставились поверх)

Без ключа CI собирает debug APK — его можно установить, но обновление поверх другой сборки потребует переустановки. Для стабильных обновлений:

1. Создайте ключ (один раз):
   ```bash
   keytool -genkeypair -v -keystore gamers-speak.keystore -alias gs \
     -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Закодируйте: `base64 -w0 gamers-speak.keystore > keystore.b64`
3. Добавьте в **Settings → Secrets and variables → Actions** секреты:
   - `ANDROID_KEYSTORE_BASE64` — содержимое `keystore.b64`
   - `ANDROID_KEYSTORE_PASSWORD` — пароль хранилища
   - `ANDROID_KEY_ALIAS` — `gs`
   - `ANDROID_KEY_PASSWORD` — пароль ключа

Храните `.keystore` в надёжном месте: потеряете — придётся переустанавливать приложение на всех устройствах.

## Разработка

```bash
npm install
npm run dev          # веб-клиент + сигналинг на http://localhost:3000
npm run lint         # tsc --noEmit
npm run build        # web-сборка в dist/
npm run tauri dev    # десктоп-приложение (нужен Rust)
npm run icons        # иконки всех платформ из public/logo.svg
```

Android локально: `npx tauri android init` и `npx tauri android dev` (нужны Android SDK/NDK, JDK 17).

## Версионирование

Старт — **1.0.0**. Каждый пуш в `main`: CI берёт последний тег `v1.0.*`, увеличивает патч на 1, собирает Windows/Linux/Android и публикует приватный GitHub Release.
