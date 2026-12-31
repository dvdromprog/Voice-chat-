# Gamers Speak SFU — self-hosted voice server.
#
#   docker build -t gamers-speak-sfu .
#   docker run -d --name gs-sfu --restart unless-stopped --network host \
#     -e SFU_TOKEN=<secret> -e SFU_ANNOUNCED_IP=<public-ip> gamers-speak-sfu
FROM node:22-bookworm-slim

# mediasoup builds its worker from source where no prebuilt binary exists.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.mjs ./

ENV SFU_PORT=4443 \
    SFU_RTC_MIN_PORT=40000 \
    SFU_RTC_MAX_PORT=40100 \
    SFU_MAX_PEERS=64

EXPOSE 4443/tcp
EXPOSE 40000-40100/udp
EXPOSE 40000-40100/tcp

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.SFU_PORT||4443)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
