#!/bin/bash
# Lets the live website report orders to Meta (Conversions API). Asks for the access token from
# Events Manager > KNITE website > Settings > Conversions API > Generate access token (hidden while you paste it),
# checks it with a request that records nothing, then saves it in the website's settings and restarts the website.
# Run: sudo bash meta-token.sh
set -eu
K=/home/sanchit.agrawal/knite-platform; E=$K/backend/.env; C=knite-backend; V=v26.0
[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
P=$(sed -n 's/^META_PIXEL_ID=//p' "$E" | tail -n1 | tr -d '"[:space:]')
[[ $P =~ ^[0-9]{8,20}$ ]] || { echo "META_PIXEL_ID is missing in the website's settings. Nothing was changed."; exit 1; }
read -rsp "Paste the Meta access token and press Return (nothing will show): " T; echo
T=$(printf %s "$T" | tr -d '[:space:]')
[[ $T =~ ^[A-Za-z0-9_-]{60,600}$ ]] || { echo "That does not look like a Meta token. Nothing was changed."; exit 1; }
echo "Asking Meta..."
# No events are sent, so Meta answers "events missing" (code 100) when the token is good, and something else when it is not
R=$(printf 'header = "Authorization: Bearer %s"\n' "$T" | curl -s -m 25 -K - -H 'Content-Type: application/json' -d '{"data":[]}' "https://graph.facebook.com/$V/$P/events" || true)
if ! grep -q '"code":100[,}]' <<<"$R" || grep -q '"error_subcode":33[,}]' <<<"$R"; then
  echo "Meta did not accept it: $(grep -o '"message":"[^"]*"' <<<"$R" | head -c 300). Nothing was changed."; exit 1
fi
echo "Meta accepted the token."
N=$(mktemp); chmod 600 "$N"; trap 'rm -f "$N"' EXIT
sed '/^META_CAPI_TOKEN=/d' "$E" > "$N"; [ -z "$(tail -c1 "$N")" ] || echo >> "$N"
printf 'META_CAPI_TOKEN=%s\n' "$T" >> "$N"; unset T
cat "$N" > "$E"; cd "$K"
grep -q '^META_CAPI_TOKEN=' "$E" || { echo "It was not saved. Tell Claude."; exit 1; }
docker restart $C >/dev/null
for i in $(seq 60); do [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://localhost:3000/api/health)" = 200 ] && { docker exec $C node -e 'require("dotenv").config();console.log(process.env.META_CAPI_TOKEN?"DONE. Orders are now reported to Meta.":"The website is back but does not see the token. Tell Claude.")'; exit 0; }; sleep 1; done
echo "The website did not come back within a minute. Tell Claude."; exit 1
