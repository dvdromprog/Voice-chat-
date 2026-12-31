# Gamers Speak SFU — свой сервер голоса на VPS

Мини-сервер (mediasoup) для голосовых комнат на 32+ участников. Ставится на любой VPS,
приложение подключается к нему по адресу — никаких аккаунтов и внешних сервисов.

Три способа поставить: одной командой (`install.sh`, systemd + Caddy), через Docker
(`docker compose up -d --build`) или бесплатно на Oracle Cloud Always Free (пошагово ниже).

## Что нужно от VPS

| Участников | CPU | RAM | Канал |
|---|---|---|---|
| до 32 | 1 vCPU | 1 ГБ | 100 Мбит/с |
| до 64 | 2 vCPU | 2 ГБ | 200 Мбит/с |

Годится любой провайдер с публичным IPv4 (Hetzner, Aeza, Timeweb, VDSina, Contabo…).
Рекомендуется локация ближе к игрокам (Москва / Франкфурт / Хельсинки).

## Установка одной командой (рекомендуется)

На свежем Debian/Ubuntu под root:

```bash
curl -fsSLO https://raw.githubusercontent.com/dvdromprog/Voice-chat-/main/sfu/install.sh
sudo SFU_DOMAIN=sfu.example.com bash install.sh
```

Скрипт поставит Node.js, скачает сервер, сгенерирует токен, создаст systemd-юнит,
откроет порты и (если задан `SFU_DOMAIN`, указывающий на IP сервера) поднимет Caddy
с сертификатом. В конце он печатает адрес и токен — их нужно вставить в приложении.
Без домена сервер поднимется на `http://IP:4443` (годится только для локальных тестов).

## Docker (любой хостинг одной командой)

Нужен только Docker — подойдёт Ubuntu, Debian, Fedora, любой VPS или даже домашний сервер
с публичным IP.

```bash
git clone https://github.com/dvdromprog/Voice-chat-.git
cd Voice-chat-/sfu
docker build -t gamers-speak-sfu .

docker run -d --name gs-sfu --restart unless-stopped --network host \
  -e SFU_TOKEN="$(openssl rand -base64 18 | tr -d '/+=')" \
  -e SFU_ANNOUNCED_IP="$(curl -s ifconfig.me)" \
  gamers-speak-sfu

docker logs gs-sfu            # покажет предупреждения, если чего-то не хватает
curl -s localhost:4443/health # {"ok":true,...}
```

Токен из команды выше нужно сохранить — он понадобится в приложении. Проще через compose:

```bash
cd Voice-chat-/sfu
cp .env.example .env      # впишите SFU_TOKEN и SFU_ANNOUNCED_IP
docker compose up -d --build
```

Обновление сервера: `git pull && docker compose up -d --build`.

Почему `--network host`: mediasoup отдаёт ICE-кандидаты с реального интерфейса, и хост-сеть
избавляет от двойного проброса сотни медиа-портов. Хост-сеть работает на Linux (на macOS/Windows
публикуйте порты явно: `-p 4443:4443 -p 40000-40100:40000-40100/udp`).

HTTPS перед контейнером — тем же Caddy на хосте:

```
sfu.example.com {
    reverse_proxy 127.0.0.1:4443
}
```

## Oracle Cloud Always Free за 15 минут

Бесплатный навсегда ARM-инстанс (до 4 ядер и 24 ГБ RAM) — этого хватает на 64 участника.
Понадобится банковская карта для верификации (списывается и возвращается небольшая сумма).

1. **Аккаунт.** cloud.oracle.com → Sign Up. Внимательно выбирайте **Home Region**: потом его
   не поменять, а ARM-ёмкость в популярных регионах (Франкфурт, Амстердам) часто занята.
2. **Инстанс.** Menu → Compute → Instances → **Create instance**.
   - Image: **Ubuntu 22.04** (aarch64).
   - Shape: **Ampere → VM.Standard.A1.Flex**, 2 OCPU / 12 ГБ (лимит free — 4 OCPU / 24 ГБ на всё).
   - Networking: «Create new virtual cloud network», галочка **Assign a public IPv4 address**.
   - SSH keys: загрузите свой публичный ключ (`~/.ssh/id_ed25519.pub`).
   - Create. Через минуту инстанс в состоянии RUNNING, скопируйте **Public IP address**.
3. **Security List (облачный firewall).** Networking → Virtual Cloud Networks → ваша VCN →
   Security Lists → **Default Security List** → Add Ingress Rules, по одной:

   | Source | Protocol | Destination port |
   |---|---|---|
   | 0.0.0.0/0 | TCP | 22 (обычно уже есть) |
   | 0.0.0.0/0 | TCP | 80 |
   | 0.0.0.0/0 | TCP | 443 |
   | 0.0.0.0/0 | **UDP** | **40000-40100** |
   | 0.0.0.0/0 | TCP | 40000-40100 (запасной путь, если UDP режут) |

4. **Внутренний firewall.** На образах Oracle Ubuntu по умолчанию работает iptables, который
   режет всё, кроме SSH — это самая частая причина «сервер жив, а звука нет»:

   ```bash
   ssh ubuntu@<PUBLIC_IP>
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p udp --dport 40000:40100 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 40000:40100 -j ACCEPT
   sudo netfilter-persistent save
   ```

5. **Домен.** В DNS-провайдере (Cloudflare, Namecheap, reg.ru) создайте запись:

   | Type | Name | Content | Proxy |
   |---|---|---|---|
   | A | sfu | `<PUBLIC_IP>` | DNS only (серое облако) |

   Прокси Cloudflare (оранжевое облако) выключите: с ним не выпустится сертификат по HTTP-01,
   а медиа всё равно идёт напрямую по UDP на IP.

6. **Установка.** На инстансе:

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/dvdromprog/Voice-chat-/main/sfu/install.sh
   sudo SFU_DOMAIN=sfu.example.com SFU_EMAIL=you@example.com bash install.sh
   ```

   Скрипт поставит Node.js, сгенерирует токен, поднимет systemd-юнит и Caddy с сертификатом,
   откроет порты в ufw (если он включён) и напечатает адрес и токен.

7. **Проверка.**

   ```bash
   curl -s https://sfu.example.com/health   # {"ok":true,...,"authRequired":true}
   ```

   Адрес и токен вставьте в приложении: Настройки → «Свой SFU» → «Проверить сервер».

Про бесплатный тариф: Oracle может освобождать простаивающие Always Free инстансы (idle reclaim) —
сервер с реальными пользователями или простой мониторинг раз в сутки этого избегает. Если ARM-ёмкость
не выдаётся, попробуйте другой Availability Domain или регион; как резерв — платный VPS за €4/мес.

## Установка вручную

```bash
# 1. Node.js 20+ (Debian/Ubuntu)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# 2. Файлы сервера (папка sfu из репозитория)
git clone https://github.com/dvdromprog/Voice-chat-.git
cd Voice-chat-/sfu
npm install

# 3. Запуск
SFU_TOKEN='придумайте-длинный-секрет' \
SFU_ANNOUNCED_IP='1.2.3.4' \
SFU_PORT=4443 \
node server.mjs
```

`SFU_ANNOUNCED_IP` — публичный IP сервера, без него WebRTC не поднимется.

## Порты и firewall

```bash
sudo ufw allow 443/tcp           # HTTPS/WSS через прокси
sudo ufw allow 40000:40100/udp   # медиа
sudo ufw allow 40000:40100/tcp   # медиа по TCP, если UDP режут
```

## HTTPS (обязательно)

С страницы по HTTPS нельзя открыть `ws://` — нужен TLS. Простейший вариант — Caddy:

```
sfu.example.com {
    reverse_proxy 127.0.0.1:4443
}
```

Caddy сам получит сертификат. WebSocket проксируется без дополнительных настроек.

## Автозапуск (systemd)

```ini
# /etc/systemd/system/gs-sfu.service
[Unit]
Description=Gamers Speak SFU
After=network.target

[Service]
WorkingDirectory=/root/Voice-chat-/sfu
Environment=SFU_TOKEN=ваш-секрет
Environment=SFU_ANNOUNCED_IP=1.2.3.4
Environment=SFU_PORT=4443
ExecStart=/usr/bin/node server.mjs
Restart=always
User=root

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now gs-sfu
curl http://127.0.0.1:4443/health
```

## Подключение в приложении

Настройки → вкладка **«Свой SFU»** → вставьте `https://sfu.example.com` и токен → «Проверить сервер».
Панель проверки покажет лимит участников и состояние; там же видно, что умеет текущее устройство
(ядра, память, заряд, потолок хост-режима).

Дальше при создании голосовой комнаты выберите **«Через свой SFU»** — комната пойдёт через сервер,
и лимит участников будет определять уже сервер, а не телефон. Хост при создании комнаты получает
**билет комнаты** (`rt_…`): он попадает в ссылку-приглашение, поэтому гостю не нужен токен сервера —
достаточно открыть ссылку.

## Билеты комнат (room tickets)

- `GET /room-token?room=<код>` с заголовком `x-sfu-token: <SFU_TOKEN>` возвращает `rt_…`.
- Билет — это `HMAC-SHA256(SFU_TOKEN, код комнаты)`: он действует только для своей комнаты,
  не даёт доступа к другим комнатам и не раскрывает мастер-токен.
- WebSocket принимает либо `SFU_TOKEN`, либо билет, совпадающий с кодом комнаты.
- Если `SFU_TOKEN` не задан, сервер открыт всем (удобно для тестов, не для интернета).

## Лимиты и мощность устройств

Сервер держит 64 участника в комнате (`SFU_MAX_PEERS`). Клиент при этом отправляет один поток
и принимает N-1, поэтому слабый телефон нормально тянет большие комнаты, а вот **хост-режим**
(без сервера) ограничен возможностями устройства:

| Класс устройства | Гостей в хост-режиме |
|---|---|
| Слабое (бюджетный телефон) | 3 |
| Среднее | 6 |
| Мощное | 10 |
| Компьютер | 16 |

Эти цифры вычисляются в приложении по ядрам, памяти, заряду и короткому замеру CPU —
смотрите Настройки → «Свой SFU» → «Возможности этого устройства».

## Переменные окружения

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `SFU_PORT` | 4443 | HTTP/WebSocket порт |
| `SFU_TOKEN` | — | общий секрет; пусто = сервер открыт всем |
| `SFU_ANNOUNCED_IP` | — | публичный IP для ICE-кандидатов |
| `SFU_MAX_PEERS` | 64 | лимит участников в комнате |
| `SFU_RTC_MIN_PORT` / `SFU_RTC_MAX_PORT` | 40000 / 40100 | диапазон медиа-портов |
| `SFU_LISTEN_IP` | 0.0.0.0 | интерфейс прослушивания |

## HTTP-эндпоинты

| Путь | Назначение |
|---|---|
| `GET /health` | состояние сервера: комнаты, участники, лимит, нагрузка |
| `GET /room-token?room=…` | выдать билет комнаты (нужен `x-sfu-token: SFU_TOKEN`) |
| `GET /ws` | WebSocket-сигналинг SFU |

## Что видит сервер

Только зашифрованные пакеты медиа (SRTP) и непрозрачные блобы чата: ключи комнаты
живут на устройствах, SFU их не получает. Историю сообщений он тоже не хранит.
