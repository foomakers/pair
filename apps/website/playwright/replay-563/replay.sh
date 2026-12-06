#!/usr/bin/env bash
# Replay the landing-page hero from foomakers/pair#563.
set -euo pipefail

scenario=$(cd "$(dirname "$0")" && pwd)
cd "$scenario/../../../.."
base=43d2f28c499d8ccc7c82980076a0abe681246aab
head=0a0f6e2ae07a9ce52c161d34972a642e193ee4e6
output=$(mktemp -d)
output=$(cd "$output" && pwd)
worktree="$output/checkout"
replay='bash apps/website/playwright/replay-563/replay.sh'

cleanup() {
  if [[ -f "$worktree/.git" ]]; then git worktree remove --force "$worktree"; fi
}
trap cleanup EXIT

if ! git cat-file -e "$base^{commit}" 2>/dev/null || ! git cat-file -e "$head^{commit}" 2>/dev/null; then
  if ! git fetch --no-tags --no-write-fetch-head https://github.com/foomakers/pair.git refs/pull/563/head; then
    printf 'Could not fetch #563. Attempting both checkouts using local objects.\n' >&2
  fi
fi

capture() {
  local side=$1 revision=$2 image="$output/$1.png" stage=''
  if git worktree add --detach "$worktree" "$revision"; then
    local actual
    actual=$(git -C "$worktree" rev-parse HEAD)
    if [[ "$actual" != "$revision" ]]; then
      stage='checkout revision mismatch'
    elif ! (cd "$worktree" && CI=1 HUSKY=0 pnpm install --frozen-lockfile); then
      stage='dependency installation failed'
    elif ! (cd "$worktree" && pnpm exec turbo run build --filter=@pair/website); then
      stage='website build failed'
    else
      mkdir -p "$worktree/apps/website/playwright/replay-563"
      cp "$scenario"/{hero.scenario.ts,playwright.config.ts} "$worktree/apps/website/playwright/replay-563/"
      if ! pnpm --dir "$worktree/apps/website" exec playwright install chromium; then
        stage='Chromium installation failed'
      elif ! PAIR_CAPTURE_SIDE="$side" PAIR_CAPTURE_IMAGE="$image" \
        pnpm --dir "$worktree/apps/website" exec playwright test -c playwright/replay-563/playwright.config.ts; then
        stage='hero capture failed; see capture log'
      fi
    fi
    cleanup
  else
    stage='revision checkout failed'
  fi

  node - "$revision" "$image" "$stage" > "$output/$side.json" <<'NODE'
const [sha, image, error] = process.argv.slice(2)
console.log(JSON.stringify(error ? { sha, error } : { sha, image }))
NODE
}

for side in base head; do
  printf 'Capturing %s (log: %s/%s.log)\n' "$side" "$output" "$side"
  capture "$side" "${!side}" > "$output/$side.log" 2>&1
done

node - "$output" "$replay" <<'NODE'
const fs = require('node:fs')
const [output, replay] = process.argv.slice(2)
const base = JSON.parse(fs.readFileSync(output + '/base.json', 'utf8'))
const head = JSON.parse(fs.readFileSync(output + '/head.json', 'utf8'))
fs.writeFileSync(output + '/screenshots.json', JSON.stringify({ base, head, replay }, null, 2) + '\n')
console.log(output + '/screenshots.json')
if (base.error || head.error) process.exitCode = 1
NODE
