# syntax=docker/dockerfile:1
FROM node:24.24.0-bookworm-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
# Corepack's bundled node-gyp entrypoint can lose its executable bit when the
# ARM64 stage runs under QEMU, which breaks native dependency compilation.
RUN find /root/.cache/node/corepack -type f -name gyp_main.py -exec chmod 755 {} +

# Preview stills: dokploy-preview links libwebp and runs in this image (same Debian release, so the same glibc);
# dokploy-shot is copied into a headless Chrome container at runtime, so it is a static musl binary.
# Only the crate is copied in, so app changes reuse this stage from the layer cache.
FROM rust:1.100.1-slim-bookworm AS preview-tool
RUN apt-get update && apt-get install -y --no-install-recommends musl-tools && rm -rf /var/lib/apt/lists/* \
    && rustup target add "$(uname -m)-unknown-linux-musl"
WORKDIR /src
COPY apps/preview-tool ./
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=preview-tool-target,target=/src/target \
    set -eu; \
    musl="$(uname -m)-unknown-linux-musl"; \
    cargo build --locked --release --bin dokploy-preview; \
    cargo build --locked --release --bin dokploy-shot --no-default-features --features shot --target "$musl"; \
    mkdir -p /out; \
    cp target/release/dokploy-preview "target/$musl/release/dokploy-shot" /out/

FROM base AS build
WORKDIR /usr/src/app
RUN apt-get update && apt-get install -y python3 make g++ git pkg-config libsecret-1-dev && rm -rf /var/lib/apt/lists/*

# Download dependencies from the lockfile alone, so this layer survives any
# change that does not touch dependencies. The CI layer cache does not keep
# BuildKit cache mounts, so without this every release re-downloads the store.
COPY pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs ./
# pnpm fetch applies patched dependencies, so the patches go in first.
COPY patches ./patches
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm fetch --frozen-lockfile

COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prefer-offline

ENV NODE_ENV=production
RUN pnpm --filter=./apps/dokploy run build

# Only the API server's externals are runtime dependencies; the UI and the SSR bundle are self-contained.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --filter=./apps/dokploy --prod deploy --legacy /prod/app

# Optional peers pnpm auto-installs for better-auth/drizzle adapters Dokploy never loads (Next, Prisma, SQLite,
# PGlite, Mongo, MySQL, pg), the Vite/TanStack/Babel toolchain those peers drag in, packages left orphaned by
# removing them, and type-only packages. Each was checked against a node-file-trace of dist-server and dist/server.
# Then files Node never reads: source maps, TypeScript sources and declarations, docs, and node-pty's
# macOS/Windows prebuilds and C++ sources (Linux loads build/Release/pty.node, compiled above).
RUN cd /prod/app/node_modules/.pnpm && rm -rf \
    next@* @next+* prisma@* @prisma+* effect@* typescript@* @typescript+* \
    @electric-sql+* better-sqlite3@* sharp@* @img+* rolldown@* @rolldown+* drizzle-kit@* @drizzle-team+* \
    mongodb@* mongodb-connection-string-url@* bson@* @mongodb-js+* mysql2@* pg@* pg-pool@* pg-protocol@* \
    @better-auth+mongo-adapter@* @better-auth+prisma-adapter@* @mrleebo+prisma-ast@* chevrotain@* @chevrotain+* \
    regexp-to-ast@* remeda@* lodash@* valibot@* styled-jsx@* @swc+helpers@* hono@* @hono+* c12@* giget@* nypm@* \
    esbuild@* @esbuild+* @esbuild-kit+* esbuild-register@* lightningcss* rollup@* @rollup+* vite@* vitefu@* \
    vitest@* @vitest+* unplugin@* webpack-virtual-modules@* @tanstack+* seroval@* seroval-plugins@* srvx@* \
    crossws@* @babel+* babel-dead-code-elimination@* @oxc-project+* jiti@* tsx@* xmlbuilder2@* @oozcitak+* \
    caniuse-lite@* browserslist@* electron-to-chromium@* baseline-browser-mapping@* node-releases@* \
    update-browserslist-db@* postcss@* fast-check@* pure-rand@* chai@* tinybench@* expect-type@* \
    @octokit+openapi-types@* @octokit+openapi-webhooks-types@* @octokit+webhooks-types@* @types+* csstype@* \
    undici-types@* bare-fs@* bare-url@* bare-path@* bare-os@* bare-stream@* bare-buffer@* \
    nan@* node-addon-api@* prebuild-install@* node-abi@* \
    && rm -rf node-pty@*/node_modules/node-pty/prebuilds node-pty@*/node_modules/node-pty/deps \
       node-pty@*/node_modules/node-pty/third_party node-pty@*/node_modules/node-pty/src \
    && find /prod/app/node_modules -type f \( -name '*.map' -o -name '*.ts' -o -name '*.mts' -o -name '*.cts' \
       -o \( -iname '*.md' ! -iname 'license*' \) \) -delete

FROM base AS dokploy
WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update && apt-get install -y tini curl unzip zip apache2-utils iproute2 rsync git-lfs age procps && git lfs install && rm -rf /var/lib/apt/lists/*

# Dokploy drives the host's Docker through the mounted socket: the CLI and its plugins are enough, no engine.
RUN install -m 0755 -d /etc/apt/keyrings \
    && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian bookworm stable" > /etc/apt/sources.list.d/docker.list \
    && apt-get update \
    && apt-get install -y docker-ce-cli=5:28.5.2-1~debian.12~bookworm docker-buildx-plugin docker-compose-plugin \
    && rm -rf /var/lib/apt/lists/* \
    && curl https://rclone.org/install.sh | bash

ARG NIXPACKS_VERSION=1.41.0
RUN curl -sSL https://nixpacks.com/install.sh -o install.sh \
    && chmod +x install.sh \
    && ./install.sh \
    && rm install.sh

ARG RAILPACK_VERSION=0.15.4
RUN curl -sSL https://railpack.com/install.sh | bash

COPY --from=buildpacksio/pack:0.40.11 /usr/local/bin/pack /usr/local/bin/pack
COPY --from=preview-tool /out/dokploy-preview /usr/local/bin/dokploy-preview
COPY --from=preview-tool /out/dokploy-shot /usr/local/lib/dokploy/dokploy-shot

COPY --from=build /prod/app/node_modules ./node_modules
COPY --from=build /prod/app/package.json ./package.json
COPY --from=build /usr/src/app/apps/dokploy/dist ./dist
COPY --from=build /usr/src/app/apps/dokploy/dist-server ./dist-server
COPY --from=build /usr/src/app/apps/dokploy/drizzle ./drizzle
COPY apps/dokploy/.env.production.example ./.env

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=5 \
  CMD curl -fs http://localhost:3000/api/trpc/settings.health || exit 1

# tini reaps HEALTHCHECK child processes that Node (as PID 1) leaves defunct.
ENTRYPOINT ["/usr/bin/tini", "--"]

CMD ["sh", "-c", "node -r dotenv/config dist-server/wait-for-postgres.mjs && node -r dotenv/config dist-server/migration.mjs && exec node -r dotenv/config dist-server/server.mjs"]
