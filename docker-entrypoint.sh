#!/usr/bin/env bash
set -euo pipefail

PUID="${PUID:-99}"
PGID="${PGID:-100}"
DATA_DIR="${DATA_DIR:-/data}"
DB_HOST="${DB_HOST:-cleanplate-mariadb}"
DB_PORT="${DB_PORT:-3306}"

# Ensure /data, uploads, and whisper model cache exist with requested Unraid PUID/PGID ownership
mkdir -p "${DATA_DIR}/uploads" "${DATA_DIR}/whisper"
chown -R "${PUID}:${PGID}" "${DATA_DIR}" /app/.next 2>/dev/null || true

# Wait for MariaDB TCP readiness before running migrations
echo "[cleanplate] Waiting for MariaDB at ${DB_HOST}:${DB_PORT}..."
node -e "
const net = require('node:net');
const host = process.env.DB_HOST || 'cleanplate-mariadb';
const port = Number(process.env.DB_PORT || 3306);
const deadline = Date.now() + 60000;

function attempt() {
  const socket = net.createConnection({ host, port });
  socket.setTimeout(2000);
  socket.on('connect', () => {
    socket.destroy();
    process.exit(0);
  });
  const retry = () => {
    socket.destroy();
    if (Date.now() > deadline) {
      console.error('[cleanplate] Timed out waiting for MariaDB.');
      process.exit(1);
    }
    setTimeout(attempt, 1500);
  };
  socket.on('error', retry);
  socket.on('timeout', retry);
}
attempt();
"

echo "[cleanplate] Running Drizzle database migrations..."
node /app/dist/migrate.js

echo "[cleanplate] Starting CleanPlate server on port ${PORT:-3000}..."
if [ "$(id -u)" = "0" ]; then
  exec gosu "${PUID}:${PGID}" "$@"
else
  exec "$@"
fi
