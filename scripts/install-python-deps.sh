#!/usr/bin/env bash
# Installe les deps pip pour youtube_downloader.py (dossier parent du dépôt).
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REQ="$REPO_ROOT/requirements.txt"
if [[ ! -f "$REQ" ]]; then
  echo "Fichier introuvable : $REQ" >&2
  exit 1
fi
echo "pip install -r $REQ"
pip3 install -r "$REQ"
