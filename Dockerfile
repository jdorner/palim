# ============================================================
# Stage 1: Install dependencies and build frontend and portal
# ============================================================
FROM docker.io/oven/bun:1.5-alpine AS builder

WORKDIR /app

# Install root dependencies
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Install frontend dependencies and build
COPY frontend/package.json frontend/bun.lock frontend/
RUN cd frontend && bun install --frozen-lockfile

# Copy source for frontend build
COPY shared/ shared/
COPY frontend/ frontend/

RUN cd frontend && bun run build

# Portal (end-user app): reuses the frontend's UI kit and dependencies
COPY portal/package.json portal/bun.lock portal/
RUN cd portal && bun install --frozen-lockfile
COPY portal/ portal/
RUN cd portal && bun run build

# ============================================================
# Stage 2: Production dependencies
# ============================================================
# Installing dependencies is isolated in its own stage so the large "just-bash"
# tarball is extracted exactly once. Raising the open-file-descriptor limit for
# the install avoids intermittent "Fail extracting tarball" errors,
# where Bun extracts many files concurrently (just-bash unpacks ~900 files).
FROM docker.io/oven/bun:1.5-alpine AS deps

WORKDIR /app

COPY package.json bun.lock ./
RUN ulimit -n 65535 && bun install --frozen-lockfile --production

# Frontend runtime dependencies (bits-ui, phosphor-svelte, tailwind-variants, ...):
# extension UI pages are compiled at runtime against the UI kit in frontend/src,
# which imports these. Dev tooling (vite, svelte-check) is not needed.
COPY frontend/package.json frontend/bun.lock frontend/
RUN cd frontend && bun install --frozen-lockfile --production

# Drop what only development needs: source maps, type declarations, and the build
# tools and type packages that are installed as peer dependencies.
RUN find node_modules frontend/node_modules -type f \
    \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete \
  && rm -rf \
    node_modules/typescript node_modules/@typescript node_modules/@types node_modules/bun-types \
    node_modules/@tailwindcss/oxide-wasm32-wasi \
    frontend/node_modules/typescript frontend/node_modules/@typescript frontend/node_modules/@types \
    frontend/node_modules/vite frontend/node_modules/rolldown frontend/node_modules/@rolldown \
    frontend/node_modules/lightningcss frontend/node_modules/lightningcss-*

# ============================================================
# Stage 3: Production image
# ============================================================
FROM docker.io/oven/bun:1.5-alpine

# git and ssh for the Extension Hub, which installs extensions from git
# repositories. GNU tar for backups, which BusyBox tar does not fully support.
RUN apk add --no-cache git openssh-client ca-certificates tar tzdata

WORKDIR /app

# Reuse the already-extracted production dependencies from the deps stage
# instead of running a second install/extract in the final image.
COPY package.json bun.lock ./
COPY --from=deps /app/node_modules node_modules

# Copy application source
COPY src/ src/
COPY shared/ shared/
COPY drizzle/ drizzle/
COPY tsconfig.json biome.json ./

# Copy built frontend from builder stage
COPY --from=builder /app/frontend/dist frontend/dist

# Served at /portal/
COPY --from=builder /app/portal/dist portal/dist

# Extension UI builder: compiles extension Svelte pages at runtime against the
# UI kit and theme in frontend/src, resolving kit imports from frontend/node_modules
COPY frontend/src frontend/src
COPY --from=deps /app/frontend/node_modules frontend/node_modules

# Create persistent directories
RUN mkdir -p .work/inbox .work/outbox .work/data .palim

# Default environment
ENV NODE_ENV=production

# Commit shown in the UI next to the version (.git is not part of the image):
# > podman build --build-arg PALIM_COMMIT=$(git rev-parse HEAD) -t palim .
# Written with RUN, not ENV: Podman reuses a cached ENV layer when only the argument changed.
ARG PALIM_COMMIT=""
RUN echo "$PALIM_COMMIT" > .build-commit

EXPOSE 3000


# Mount at runtime (not baked into image):
#   - .env.production (encrypted secrets)
#   - .env.keys (decryption keys)
# Example:
# > podman build -t palim .
# > podman run -v ./.env.keys:/app/.env.keys -v ./.env.docker:/app/.env.production -p 3000:3000/tcp --name palim -it palim

CMD ["bun", "run", "src/main.ts"]
