#!/usr/bin/env bash
# 무료 요금제 수동 백업 — 형 PC에서 주 1회 실행.
# 무료 프로젝트는 자동 백업을 내려받을 수 없어서(공식 문서) 직접 덤프를 떠 둔다.
# 연결 문자열은 대시보드 Connect → Session pooler에서 복사해 이 PC의 환경변수로만 넣는다(채팅·저장소에 붙이지 않기).
#   export SUPABASE_DB_URL='postgresql://postgres.<ref>:<비밀번호>@<host>:5432/postgres'
#   bash tools/prod/backup-free.sh [저장폴더]
# 결과: <저장폴더>/yakhyo-YYYYMMDD-HHMM/{roles,schema,data}.sql + sha256 — 저장소 밖, 형 PC(가능하면 암호화된 드라이브)에 보관.
set -euo pipefail
: "${SUPABASE_DB_URL:?SUPABASE_DB_URL 환경변수를 먼저 넣어 주세요}"
case "$SUPABASE_DB_URL" in *xpvffvecdjwkldohuuyl*) echo "가족 사이트 DB입니다. 멈춥니다." >&2; exit 1;; esac
base="${1:-$HOME/yakhyo-backups}"
out="$base/yakhyo-$(date +%Y%m%d-%H%M)"
mkdir -p "$out"; chmod 700 "$base" "$out"
if command -v supabase >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  supabase db dump --db-url "$SUPABASE_DB_URL" -f "$out/roles.sql" --role-only
  supabase db dump --db-url "$SUPABASE_DB_URL" -f "$out/schema.sql"
  supabase db dump --db-url "$SUPABASE_DB_URL" -f "$out/data.sql" --use-copy --data-only
else
  # Docker가 없으면 pg_dump(서버와 같은 17판)로 public·auth만.
  pg_dump --version | grep -q ' 17\.' || { echo "pg_dump 17이 필요합니다(또는 Supabase CLI+Docker)." >&2; exit 1; }
  pg_dump "$SUPABASE_DB_URL" --schema-only --schema=public -f "$out/schema.sql"
  pg_dump "$SUPABASE_DB_URL" --data-only --schema=public --schema=auth -f "$out/data.sql"
fi
chmod 600 "$out"/*.sql
( cd "$out" && sha256sum *.sql > SHA256SUMS )
grep -c '^' "$out/data.sql" >/dev/null && echo "백업 완료: $out"
echo "확인: 이 폴더 크기와, 직전 백업보다 data.sql이 줄지 않았는지 보세요. 오래된 백업은 4주치만 남기세요."
