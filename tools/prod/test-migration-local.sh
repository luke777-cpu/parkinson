#!/usr/bin/env bash
# 기록 이전 절차 리허설(로컬 전용, 가상 기록): 1차 이전 → 시험 쪽에 새 기록 추가 → 차이분 이전 → 지문 대조 → 재실행해도 중복 없음.
# 필요: 로컬 PostgreSQL에 두 DB(STG_DB·PRD_DB)가 마이그레이션까지 돼 있고, 가상 주인 계정이 있을 것.
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PGPORT_TEST:-54399}"; STG_DB="${STG_DB:-postgres}"; PRD_DB="${PRD_DB:-prd}"
STG_OWNER="${STG_OWNER:?}"; PRD_OWNER="${PRD_OWNER:?}"
W="$(mktemp -d /tmp/yakhyo-mig.XXXXXX)"; trap 'rm -rf "$W"' EXIT
q() { psql -h 127.0.0.1 -p "$PORT" -U postgres -d "$1" -X -q -At -v ON_ERROR_STOP=1 "${@:2}"; }
fp() { python3 -I fill.py 30-records-fingerprint.sql --owner "$2" --after="$3" --until="$4" > "$W/fp.sql"; q "$1" -F'|' -f "$W/fp.sql"; }
export_to() { python3 -I fill.py 31-export-staging.sql --owner "$STG_OWNER" --after="$1" --until="$2" > "$W/ex.sql"; q "$STG_DB" -F$'\t' -f "$W/ex.sql" > "$W/ex.tsv"; cut -f1 "$W/ex.tsv" > "$W/n"; cut -f2- "$W/ex.tsv" > "$W/data.json"; }
import_from() { python3 -I fill.py 32-import-prod.sql --owner "$PRD_OWNER" --expected "$(cat "$W/n")" --data-file "$W/data.json" > "$W/im.sql"; q "$PRD_DB" -f "$W/im.sql" 2>&1 | grep -E 'IMPORT_|ERROR' ; }

CUT="$(q "$STG_DB" -c "select to_char((max(created_at) - interval '50 hours') at time zone 'UTC','YYYY-MM-DD HH24:MI:SS.US')||'+00' from public.diary_events where user_id='$STG_OWNER'")"
echo "1차 마감: $CUT"
export_to "-infinity" "$CUT"; echo "1차 내보냄: $(cat "$W/n")건"; import_from
echo "1차 재실행(중복 없어야):"; import_from
[[ "$(fp "$STG_DB" "$STG_OWNER" -infinity "$CUT")" == "$(fp "$PRD_DB" "$PRD_OWNER" -infinity "$CUT")" ]] && echo "1차 지문 일치" || { echo "1차 지문 불일치"; exit 1; }
export_to "$CUT" "infinity"; echo "차이분 내보냄: $(cat "$W/n")건"; import_from
A="$(fp "$STG_DB" "$STG_OWNER" -infinity infinity)"; B="$(fp "$PRD_DB" "$PRD_OWNER" -infinity infinity)"
echo "시험: $A"; echo "운영: $B"
[[ "$A" == "$B" ]] && echo "전체 지문 일치 — 리허설 통과" || { echo "전체 지문 불일치"; exit 1; }
