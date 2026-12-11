FROM node:24.11.1-bookworm-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57
COPY requirements.txt /opt/hotteai/requirements.txt
COPY --chmod=755 verify-node.mjs /opt/hotteai/verify-node.mjs
COPY --chmod=755 build-candidate.py /opt/hotteai/build-candidate.py
COPY package.json package-lock.json wrangler.json wrangler.dev.json /opt/hotteai/trusted/
COPY release.py /opt/hotteai/trusted/scripts/release.py
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers PATH=/opt/venv/bin:$PATH
RUN npm ci --prefix /opt/hotteai/trusted --ignore-scripts --include=dev --no-audit --no-fund --no-progress \
    && npm cache clean --force \
    && chmod -R a+rX /opt/hotteai/trusted \
    && apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv \
    && python3 -m venv /opt/venv \
    && pip install --no-cache-dir --require-hashes -r /opt/hotteai/requirements.txt \
    && python3 -m playwright install --with-deps --only-shell chromium \
    && chmod -R a+rX /opt/browsers \
    && rm -rf /var/lib/apt/lists/*
USER node
ENV HOME=/tmp LANG=C.UTF-8
WORKDIR /tmp
