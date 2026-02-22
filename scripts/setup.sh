#!/usr/bin/env bash
# DAEMON//MASTER -- First-run setup script
# Safe to run multiple times: only writes missing values, never overwrites existing ones.
# Usage: ./scripts/setup.sh
set -euo pipefail

ENV_FILE=".env"
EXAMPLE_FILE=".env.example"

if ! command -v openssl &>/dev/null; then
  echo "[setup] ERROR: openssl is required but not found. Install openssl and retry." >&2
  exit 1
fi

# Create .env from example if missing
if [ ! -f "$ENV_FILE" ]; then
  cp "$EXAMPLE_FILE" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "[setup] Created $ENV_FILE from $EXAMPLE_FILE"
fi

# Auto-generate CHROMADB_TOKEN if missing or empty
if ! grep -q "^CHROMADB_TOKEN=.\+" "$ENV_FILE" 2>/dev/null; then
  TOKEN=$(openssl rand -hex 32)
  if grep -q "^CHROMADB_TOKEN=" "$ENV_FILE"; then
    sed -i "s/^CHROMADB_TOKEN=.*/CHROMADB_TOKEN=$TOKEN/" "$ENV_FILE"
  else
    echo "CHROMADB_TOKEN=$TOKEN" >> "$ENV_FILE"
  fi
  chmod 600 "$ENV_FILE"
  echo "[setup] Generated CHROMADB_TOKEN"
fi

# Auto-generate ADMIN_TOKEN if missing or empty
if ! grep -q "^ADMIN_TOKEN=.\+" "$ENV_FILE" 2>/dev/null; then
  TOKEN=$(openssl rand -hex 32)
  if grep -q "^ADMIN_TOKEN=" "$ENV_FILE"; then
    sed -i "s/^ADMIN_TOKEN=.*/ADMIN_TOKEN=$TOKEN/" "$ENV_FILE"
  else
    echo "ADMIN_TOKEN=$TOKEN" >> "$ENV_FILE"
  fi
  chmod 600 "$ENV_FILE"
  echo "[setup] Generated ADMIN_TOKEN"
fi

echo "[setup] Done. Run: docker-compose up -d --build"
