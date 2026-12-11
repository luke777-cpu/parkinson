-- 기록 이전 대조용 지문 (읽기 전용). 시험 서버와 운영 서버에서 각각 실행해 모든 값이 같아야 이전 성공.
-- 주인 uuid만 다르고(서버마다 계정이 새로 생김) 나머지 내용은 그대로여야 한다. 기록 내용은 출력하지 않고 건수·지문만 낸다.
-- 바꿀 곳: OWNER(그 서버에서의 형 계정 uuid), AFTER·UNTIL(이전 구간; 전체면 AFTER='-infinity', UNTIL='infinity').
with params as (
  select '00000000-0000-0000-0000-000000000000'::uuid as owner,   -- OWNER
         '-infinity'::timestamptz as after_ts,                    -- AFTER (초과)
         'infinity'::timestamptz  as until_ts                     -- UNTIL (이하)
), e as (
  select d.* from public.diary_events d, params p
   where d.user_id = p.owner and d.created_at > p.after_ts and d.created_at <= p.until_ts
)
select count(*)                                         as records,
       count(*) filter (where kind = 'med')             as med,
       count(*) filter (where kind = 'state')           as state,
       count(*) filter (where kind = 'life')            as life,
       count(*) filter (where source = 'agent_auto')    as agent_auto,
       count(*) filter (where source = 'agent_request') as agent_request,
       count(*) filter (where source = 'browser_upload') as browser_upload,
       min(occurred_at)                                 as first_occurred,
       max(occurred_at)                                 as last_occurred,
       max(created_at)                                  as last_created,
       md5(coalesce(string_agg(concat_ws('|', id, kind, extract(epoch from occurred_at), source_tz, payload::text,
                                         source, coalesce(legacy_id, ''), input_hash, extract(epoch from created_at)),
                               E'\n' order by id), ''))  as content_md5
  from e;
