#!/bin/bash
# Refresh cloud copies from the canonical app API folders. Run before pushing.
set -e
cd "$(dirname "$0")/.."
cp ~/workspace/gather/api/server.js ~/workspace/gather/api/API.md gather/
cp ~/workspace/repos/volleyball-tracker/api/server.js ~/workspace/repos/volleyball-tracker/api/API.md volleyball/
cp ~/workspace/bookedup/api/server.js ~/workspace/bookedup/api/API.md bookedup/
echo "synced gather/volleyball/bookedup API copies"
