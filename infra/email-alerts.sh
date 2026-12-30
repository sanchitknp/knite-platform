#!/bin/bash
# Switches on emails to the owner about new orders, payments, call-back requests and enquiries.
# Asks for the Gmail address that sends them and its app password (Google Account > Security > App passwords;
# hidden while you paste it), sends a test email, then saves them in the website's settings and restarts the website.
# Run: sudo bash email-alerts.sh
set -eu
K=/home/sanchit.agrawal/knite-platform; E=$K/backend/.env; C=knite-backend
[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
A='^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'
D=axios.enterprise26@gmail.com
read -rp "Gmail address that sends the alerts (press Return for $D): " U; U=$(printf %s "${U:-$D}" | tr -d '[:space:]')
[[ $U =~ $A ]] || { echo "That is not an email address. Nothing was changed."; exit 1; }
read -rp "Who should get them? Press Return for the same address: " T; T=$(printf %s "${T:-$U}" | tr -d '[:space:]')
for x in ${T//,/ }; do [[ $x =~ $A ]] || { echo "$x is not an email address. Nothing was changed."; exit 1; }; done
read -rsp "Paste the 16-letter app password and press Return (nothing will show): " P; echo
P=$(printf %s "$P" | tr -d '[:space:]')
[[ $P =~ ^[a-z]{16}$ ]] || { echo "An app password is 16 small letters. Nothing was changed."; exit 1; }
echo "Sending a test email..."
if ! printf %s "$P" | docker exec -i -e MAIL_USER="$U" -e ALERT_EMAIL="$T" $C node -e '
  process.env.MAIL_PASS = require("fs").readFileSync(0, "utf8");
  const m = require("/app/src/services/ownerAlert"), c = m.config();
  m.smtp(c, m.compose(c, "KNITE alerts are on\nYou will get an email like this for every new order, payment, call-back request and website message.\nAdmin: https://knite.in/admin.html"))
    .then(() => process.exit(0), (e) => { console.log("The mail server said: " + e.message); process.exit(1); });'; then
  echo "The email was not sent. Nothing was changed."; exit 1
fi
N=$(mktemp); chmod 600 "$N"; trap 'rm -f "$N"' EXIT
sed '/^MAIL_USER=/d;/^MAIL_PASS=/d;/^ALERT_EMAIL=/d' "$E" > "$N"; [ -z "$(tail -c1 "$N")" ] || echo >> "$N"
printf 'MAIL_USER=%s\nMAIL_PASS=%s\nALERT_EMAIL=%s\n' "$U" "$P" "$T" >> "$N"; unset P
cat "$N" > "$E"; cd "$K"
docker restart $C >/dev/null
for i in $(seq 60); do [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://localhost:3000/api/health)" = 200 ] && { docker exec $C node -e 'require("dotenv").config();console.log(require("/app/src/services/ownerAlert").config()?"DONE. Check the inbox (and Spam) for the test email.":"The website is back but does not see the settings. Tell Claude.")'; exit 0; }; sleep 1; done
echo "The website did not come back within a minute. Tell Claude."; exit 1
