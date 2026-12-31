#!/usr/bin/env bash
# 주소록의 메일 주소를 계정에 넣기(비밀번호 찾기용).
#   bash scripts/set-emails.sh <구글주소록.csv>            # 미리보기
#   bash scripts/set-emails.sh <구글주소록.csv> --apply    # 저장
set -euo pipefail
cd "$(dirname "$0")/.."
BOOK="${1:?주소록 CSV 경로를 넣어 주세요}"; shift
if [ ! -f .env.local ]; then
  trap 'rm -f .env.local' EXIT
  vercel env pull .env.local --environment=production --yes >/dev/null
fi
node scripts/set-emails.mjs "$BOOK" "$@"
