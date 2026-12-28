#!/bin/bash
# Connects the live website to Shadowfax. Asks for the PRODUCTION token (hidden), checks it with a question that books nothing,
# and only then saves it in the website's settings and restarts the website.   Run: sudo bash shadowfax-token.sh
set -eu
K=/home/sanchit.agrawal/knite-platform; E=$K/backend/.env; C=knite-backend
[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
read -rsp "Paste the Shadowfax PRODUCTION token and press Return (nothing will show): " T; echo
T=$(printf %s "$T" | tr -d '[:space:]'); T=${T#Token}
[[ $T =~ ^[A-Za-z0-9._=-]{20,400}$ ]] || { echo "That does not look like a token. Nothing was changed."; exit 1; }
echo "Asking Shadowfax..."
R=$(printf 'header = "Authorization: Token %s"\n' "$T" | curl -s -m 25 -K - -w '\n%{http_code}' 'https://dale.shadowfax.in/api/v1/clients/serviceability/?service=customer_delivery&pincodes=110017' || true)
[ "$(tail -n1 <<<"$R")" = 200 ] && grep -q 110017 <<<"$R" || { echo "Shadowfax did not accept it (answer $(tail -n1 <<<"$R")). Is it the production token? Nothing was changed."; exit 1; }
echo "Shadowfax accepted the token."
N=$(mktemp); chmod 600 "$N"; trap 'rm -f "$N"' EXIT
sed '/^SHADOWFAX_/d' "$E" > "$N"; [ -z "$(tail -c1 "$N")" ] || echo >> "$N"
printf 'SHADOWFAX_MODE=production\nSHADOWFAX_TOKEN=%s\n' "$T" >> "$N"; unset T
cat "$N" > "$E"; docker restart $C >/dev/null
for i in $(seq 60); do [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://localhost:3000/api/health)" = 200 ] && { echo "DONE. The website is back, and Shadowfax is connected."; exit 0; }; sleep 1; done
echo "The website did not come back within a minute. Tell Claude."; exit 1
