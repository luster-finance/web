#!/bin/bash
set -euo pipefail
d=/Users/asumayamada/orca/artifacts/lus-128-menu-blur;repo=/Users/asumayamada/orca/workspaces/web/lus-128-menu-blur
node "$d/harness/cls-forward.mjs" > "$d/cold/linux-forward.log" 2>&1 & fpid=$!
trap 'kill "$fpid" 2>/dev/null || true' EXIT
sleep 1
for port in 15331 15332;do curl --max-time 5 -fsS "http://127.0.0.1:$port/api/pay/config" -o /dev/null;done
node -e "const {chromium}=require('$repo/node_modules/playwright');console.log(chromium.executablePath(),process.platform,process.arch,process.version)" > "$d/cold/linux-version.txt"
for side in base candidate;do
 wd="$repo";port=15332;if [[ $side = base ]];then wd="$d/cold/base";port=15331;fi
 (cd "$wd";BASE_URL="http://127.0.0.1:$port" node node_modules/playwright/cli.js test routes.spec.ts --project=desktop-chromium --grep 'coin=62 loads without layout shift on a phone' --output="$d/cold/$side-linux-original-traces" --reporter=line) > "$d/cold/$side-linux-original.log" 2>&1 || true
done
node "$d/harness/cls.mjs" "$d/cold/linux" > "$d/cold/linux/diag.log" 2>&1
