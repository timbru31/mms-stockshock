FROM timbru31/node-chrome:lithium-slim

ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    NODE_ENV=production

RUN npm install -g pnpm@12.23.0 \
    && mkdir -p /opt/mms-stockshock \
    # && adduser -D stonks
    && useradd -u 1001 -ms /bin/bash stonks

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml /opt/mms-stockshock/
COPY dist /opt/mms-stockshock/dist
RUN  chown -R stonks:stonks /opt/mms-stockshock

USER 1001
WORKDIR /opt/mms-stockshock

RUN pnpm install --frozen-lockfile --prod --ignore-scripts
EXPOSE 8080
CMD ["sh", "-c", "node --unhandled-rejections=strict dist/src/index.js --store ${STORE} --sandbox false --shmUsage false"]
