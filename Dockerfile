# Pinned by digest: Node v24.24.0 on Debian bookworm-slim (pulled 2026-12-21).
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /capsule
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Writes to /out so the published results/ inside the image stay untouched for comparison.
CMD ["node", "scripts/reproduce.mjs", "/out"]
