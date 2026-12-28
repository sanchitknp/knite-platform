#!/bin/zsh -il
# Double-click to open the KNITE website on this Mac only: http://localhost:3000
cd "$(dirname "$0")/backend" || exit 1
if ! command -v node >/dev/null; then echo "Node.js is not installed. Get the LTS version from https://nodejs.org, then open this again."; exit 1; fi
if [ ! -d node_modules/pg ] || [ ! -d node_modules/embedded-postgres ]; then echo "First time: downloading packages, this takes a minute or two..."; npm install --omit=dev --no-audit --no-fund || exit 1; fi
exec node scripts/run-local.js
