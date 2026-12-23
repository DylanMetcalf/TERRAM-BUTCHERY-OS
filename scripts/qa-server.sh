#!/usr/bin/env bash
# Starts a throwaway production server on :8092 with sample data, for visual QA.
set -e
P=${QA_PORT:-8092}
Q=${QA_DIR:-/tmp/terram-qa}
[ -f "$Q/pid" ] && kill "$(cat "$Q/pid")" 2>/dev/null || true
rm -rf "$Q"; mkdir -p "$Q"
DATABASE_PATH=$Q/t.db PORT=$P TERRAM_DISABLE_AI=1 NODE_ENV=production INSECURE_COOKIES=1 node dist/server/server/index.js > "$Q/server.log" 2>&1 &
echo $! > "$Q/pid"
sleep 2
J="-s -H content-type:application/json -H x-terram:1 -b $Q/c -c $Q/c"
curl $J -X POST localhost:$P/api/auth/setup -d '{"name":"Dylan Metcalf","email":"dylan@terram.test","password":"butchery123"}' >/dev/null
curl $J -X POST localhost:$P/api/admin/sample-data -d '{"action":"load"}' >/dev/null
# QA_PLAIN=1: no pop-ups, for the scripts that click through whole flows (qa-suite.mjs tests the pop-ups)
if [ -n "$QA_PLAIN" ]; then
  curl $J -X PUT localhost:$P/api/admin/settings/content -d '{"socialPopup":false}' >/dev/null
  curl $J -X PUT localhost:$P/api/admin/settings/showcase -d '{"enabled":false,"product_id":null,"sale_option":null,"badge":"","headline":"","blurb":"","image":null,"starts":null,"ends":null,"surfaces":{"home":true,"order":true}}' >/dev/null
fi
echo "QA server ready on $P"
