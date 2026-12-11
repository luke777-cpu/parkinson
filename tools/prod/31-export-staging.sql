-- 시험 서버에서 형 기록 내보내기 (읽기 전용 SELECT 하나 — 시험 서버의 기록은 바꾸지도 지우지도 않음).
-- 결과 JSON 한 덩어리를 32-import-prod.sql의 DATA 자리에 그대로 넣는다. 내용은 화면·문서·메모에 옮겨 적지 않는다.
-- 바꿀 곳: OWNER(시험 서버의 형 uuid), AFTER·UNTIL(1차: '-infinity'~마감 시각, 2차(차이분): 1차 마감 시각~'infinity').
-- 주인 uuid는 내보내지 않는다(운영 서버에서 새 계정 uuid로 붙임).
with params as (
  select '00000000-0000-0000-0000-000000000000'::uuid as owner,   -- OWNER
         '-infinity'::timestamptz as after_ts,                    -- AFTER (초과)
         'infinity'::timestamptz  as until_ts                     -- UNTIL (이하)
)
select count(*) as records,
       jsonb_agg(jsonb_build_object(
         'id', d.id, 'kind', d.kind, 'occurred_at', d.occurred_at, 'source_tz', d.source_tz,
         'payload', d.payload, 'source', d.source, 'legacy_id', d.legacy_id,
         'input_hash', d.input_hash, 'created_at', d.created_at) order by d.created_at, d.id) as data
  from public.diary_events d, params p
 where d.user_id = p.owner and d.created_at > p.after_ts and d.created_at <= p.until_ts;
