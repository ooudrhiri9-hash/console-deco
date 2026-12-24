#!/usr/bin/env bash
# Autorise l'envoi des images HQ (page Impression, 150 Mo) dans nginx.
# A lancer UNE FOIS en root sur le VPS :  bash /srv/maisondeco/deploy/allow-print-uploads.sh
# Ajoute seulement le bloc d'impression : la configuration certbot reste en place.
set -euo pipefail

LINK=/etc/nginx/sites-enabled/maisondeco
CONF=$(readlink -f "$LINK")
grep -q 'location /api/admin/print' "$CONF" && { echo "Deja fait."; exit 0; }
[ "$(grep -c '^    location /api/ {' "$CONF")" = 1 ] || { echo "Configuration inattendue, rien n'est change."; exit 1; }

BACKUP=/root/nginx-maisondeco-$(date +%Y%m%d-%H%M%S).bak
cp "$CONF" "$BACKUP"
BLOCK=$(mktemp)
cat > "$BLOCK" <<'EOF'
    # Impression : images HQ jusqu'a 150 Mo, et premier affichage lent (vignettes a creer).
    location /api/admin/print {
        client_max_body_size 160m;
        proxy_pass http://127.0.0.1:4400;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
    }

EOF
awk -v block="$BLOCK" '/^    location \/api\/ \{/ { while ((getline line < block) > 0) print line } { print }' "$BACKUP" > "$CONF"
rm -f "$BLOCK"
if nginx -t; then
  systemctl reload nginx
  echo "Fait. Sauvegarde : $BACKUP"
else
  cp "$BACKUP" "$CONF"
  echo "Refuse par nginx : configuration d'origine remise."
  exit 1
fi
