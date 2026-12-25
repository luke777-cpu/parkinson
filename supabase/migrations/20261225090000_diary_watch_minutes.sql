-- 애플워치 1분 요약 (2026-12-25 작성, 운영 적용은 형 승인 뒤)
--  · 아이폰 약효일지 앱이 시계가 만든 1분 요약(움직임·떨림 추정치, 허가 뒤 애플 떨림·이상운동증 비율)을
--    회원 본인 계정으로 올린다. 50Hz 원자료는 올리지 않는다.
--  · 따로 켜고 동의한 회원만 올릴 수 있다(diary_watch_consent 행이 있어야 함). 기본은 꺼짐.
--  · 쓰기(올리기·지우기·동의)는 회원 직접 로그인 세션만. AI 전용 계정·OAuth 토큰은 불가.
--  · 읽기: 회원 본인(직접 로그인), 그리고 회원이 연결한 AI(read 범위) — 확정 기록과 같은 규칙.
--  · diary_events와 섞지 않는다. 탈퇴(auth.users 삭제) 때 연쇄 삭제된다.
--  · SECURITY DEFINER 함수 없음. 추가 전용.

set check_function_bodies = off;

-- ─────────────────────────────────────────────────────────────
-- 1. 테이블
-- ─────────────────────────────────────────────────────────────
create table if not exists public.diary_watch_consent (
  user_id         uuid primary key references auth.users (id) on delete cascade,
  consent_version text not null check (consent_version ~ '^[A-Za-z0-9_.:-]{1,40}$'),
  consented_at    timestamptz not null default now()
);

create table if not exists public.diary_watch_minutes (
  user_id     uuid not null references auth.users (id) on delete cascade,
  minute_at   timestamptz not null,
  src         text not null check (src in ('acc','mda')),
  act         real check (act is null or (act >= 0 and act <= 16)),
  trem        real check (trem is null or (trem >= 0 and trem <= 100)),
  trem_amp    real check (trem_amp is null or (trem_amp >= 0 and trem_amp <= 16)),
  dysk        real check (dysk is null or (dysk >= 0 and dysk <= 100)),
  unk         real check (unk is null or (unk >= 0 and unk <= 100)),
  n           int  check (n is null or (n >= 0 and n <= 10000)),
  uploaded_at timestamptz not null default now(),
  primary key (user_id, minute_at, src),
  constraint diary_watch_minutes_whole_minute check (mod(extract(epoch from minute_at)::numeric, 60) = 0),
  constraint diary_watch_minutes_range check (minute_at >= timestamptz '2026-01-01 00:00:00+00')
);

-- ─────────────────────────────────────────────────────────────
-- 2. 권한·정책
-- ─────────────────────────────────────────────────────────────
alter table public.diary_watch_consent enable row level security;
alter table public.diary_watch_minutes enable row level security;
revoke all on table public.diary_watch_consent, public.diary_watch_minutes from public, anon, authenticated;

-- 동의: 회원 본인 직접 로그인만 조회·생성·삭제
grant select, insert (user_id, consent_version), delete on table public.diary_watch_consent to authenticated;
create policy diary_watch_consent_owner on public.diary_watch_consent
  for all to authenticated
  using (user_id = (select auth.uid()) and not public.diary_is_agent())
  with check (user_id = (select auth.uid()) and not public.diary_is_agent());

-- 1분 요약
grant select, delete on table public.diary_watch_minutes to authenticated;
grant insert (user_id, minute_at, src, act, trem, trem_amp, dysk, unk, n) on table public.diary_watch_minutes to authenticated;
grant update (act, trem, trem_amp, dysk, unk, n, uploaded_at) on table public.diary_watch_minutes to authenticated;

create policy diary_watch_minutes_owner_select on public.diary_watch_minutes
  for select to authenticated
  using (user_id = (select auth.uid()) and not public.diary_is_agent());
create policy diary_watch_minutes_agent_select on public.diary_watch_minutes
  for select to authenticated
  using (user_id = public.diary_agent_owner('read'));
create policy diary_watch_minutes_owner_insert on public.diary_watch_minutes
  for insert to authenticated
  with check (user_id = (select auth.uid()) and not public.diary_is_agent()
              and exists (select 1 from public.diary_watch_consent c where c.user_id = (select auth.uid())));
create policy diary_watch_minutes_owner_update on public.diary_watch_minutes
  for update to authenticated
  using (user_id = (select auth.uid()) and not public.diary_is_agent())
  with check (user_id = (select auth.uid()) and not public.diary_is_agent()
              and exists (select 1 from public.diary_watch_consent c where c.user_id = (select auth.uid())));
create policy diary_watch_minutes_owner_delete on public.diary_watch_minutes
  for delete to authenticated
  using (user_id = (select auth.uid()) and not public.diary_is_agent());

-- OAuth 토큰 상한(다른 표와 같은 방식): 에이전트로서의 조회만, 쓰기는 불가
create policy diary_watch_minutes_oauth_select_cap on public.diary_watch_minutes
  as restrictive for select to authenticated
  using (not public.diary_via_oauth_client() or public.diary_is_agent());
create policy diary_watch_minutes_oauth_write_cap on public.diary_watch_minutes
  as restrictive for insert to authenticated
  with check (not public.diary_via_oauth_client());
create policy diary_watch_minutes_oauth_update_cap on public.diary_watch_minutes
  as restrictive for update to authenticated
  using (not public.diary_via_oauth_client());
create policy diary_watch_minutes_oauth_delete_cap on public.diary_watch_minutes
  as restrictive for delete to authenticated
  using (not public.diary_via_oauth_client());
-- 끊긴 AI는 못 읽는다
create policy diary_watch_minutes_agent_live_cap on public.diary_watch_minutes
  as restrictive for select to authenticated
  using (not public.diary_is_agent() or public.diary_agent_owner('read') is not null);
create policy diary_watch_consent_oauth_cap on public.diary_watch_consent
  as restrictive for all to authenticated
  using (not public.diary_via_oauth_client())
  with check (not public.diary_via_oauth_client());

-- ─────────────────────────────────────────────────────────────
-- 3. 함수 (모두 SECURITY INVOKER — 호출자 RLS 아래에서 동작)
-- ─────────────────────────────────────────────────────────────
-- 켜기: 동의 기록(이미 있으면 판만 갱신하지 않고 그대로 둔다)
create or replace function public.watch_upload_enable(p_consent_version text)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare v_at timestamptz;
begin
  if (select auth.uid()) is null or public.diary_is_agent() then
    raise exception 'NOT_ALLOWED' using errcode = '42501';
  end if;
  if p_consent_version is null or p_consent_version !~ '^[A-Za-z0-9_.:-]{1,40}$' then
    raise exception 'CONSENT_VERSION_INVALID' using errcode = '22023';
  end if;
  insert into public.diary_watch_consent (user_id, consent_version)
  values ((select auth.uid()), p_consent_version)
  on conflict (user_id) do nothing;
  select consented_at into v_at from public.diary_watch_consent where user_id = (select auth.uid());
  return jsonb_build_object('enabled', true, 'consented_at', v_at);
end $$;

-- 끄기: 동의 행을 지운다(더 올라가지 않음). p_delete_data가 true면 올라간 요약도 모두 지운다.
create or replace function public.watch_upload_disable(p_delete_data boolean)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare n int := 0;
begin
  if (select auth.uid()) is null or public.diary_is_agent() then
    raise exception 'NOT_ALLOWED' using errcode = '42501';
  end if;
  delete from public.diary_watch_consent where user_id = (select auth.uid());
  if coalesce(p_delete_data, false) then
    delete from public.diary_watch_minutes where user_id = (select auth.uid());
    get diagnostics n = row_count;
  end if;
  return jsonb_build_object('enabled', false, 'deleted_minutes', n);
end $$;

-- 올리기: [{t(ms, 분의 시작), src, act?, trem?, tremAmp?, dysk?, unk?, n?}] 최대 1500개.
-- 같은 (분, 출처)는 새 값으로 덮는다. 형식이 틀린 항목은 건너뛰고 수를 돌려준다.
create or replace function public.upload_watch_minutes(p_items jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_total int;
  v_ok int;
begin
  if v_uid is null or public.diary_is_agent() then
    raise exception 'NOT_ALLOWED' using errcode = '42501';
  end if;
  if not exists (select 1 from public.diary_watch_consent c where c.user_id = v_uid) then
    raise exception 'WATCH_UPLOAD_OFF' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'ITEMS_INVALID' using errcode = '22023';
  end if;
  v_total := jsonb_array_length(p_items);
  if v_total < 1 or v_total > 1500 then
    raise exception 'ITEMS_COUNT' using errcode = '22023';
  end if;

  with raw as (
    select e
      from jsonb_array_elements(p_items) e
     where jsonb_typeof(e) = 'object'
       and jsonb_typeof(e -> 't') = 'number'
       and (e ->> 'src') in ('acc','mda')
       and public.diary_is_num_between(e -> 'act', 0, 16)
       and public.diary_is_num_between(e -> 'trem', 0, 100)
       and public.diary_is_num_between(e -> 'tremAmp', 0, 16)
       and public.diary_is_num_between(e -> 'dysk', 0, 100)
       and public.diary_is_num_between(e -> 'unk', 0, 100)
       and public.diary_is_num_between(e -> 'n', 0, 10000)
  ), typed as (
    select to_timestamp(((e ->> 't')::numeric) / 1000) as minute_at,
           (e ->> 't')::numeric as t_ms,
           e ->> 'src' as src,
           (e ->> 'act')::real as act, (e ->> 'trem')::real as trem, (e ->> 'tremAmp')::real as trem_amp,
           (e ->> 'dysk')::real as dysk, (e ->> 'unk')::real as unk,
           case when e ? 'n' and jsonb_typeof(e -> 'n') = 'number' then round((e ->> 'n')::numeric)::int end as n
      from raw
  ), good as (
    -- 같은 요청 안의 같은 (분, 출처)는 마지막 것만
    select distinct on (minute_at, src) *
      from (select row_number() over () as rn, * from typed) x
     where mod(t_ms, 60000) = 0
       and minute_at >= timestamptz '2026-01-01 00:00:00+00'
       and minute_at <= now() + interval '10 minutes'
     order by minute_at, src, rn desc
  ), up as (
    insert into public.diary_watch_minutes as w (user_id, minute_at, src, act, trem, trem_amp, dysk, unk, n)
    select v_uid, minute_at, src, act, trem, trem_amp, dysk, unk, n from good
    on conflict (user_id, minute_at, src) do update
      set act = excluded.act, trem = excluded.trem, trem_amp = excluded.trem_amp,
          dysk = excluded.dysk, unk = excluded.unk, n = excluded.n, uploaded_at = now()
    returning 1
  )
  select count(*) into v_ok from up;

  return jsonb_build_object('received', v_total, 'saved', v_ok, 'skipped', v_total - v_ok);
end $$;

-- 내 상태(앱 설정 화면용): 켜짐 여부, 올라간 분 수, 가장 최근 분
create or replace function public.watch_upload_status()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'enabled', exists (select 1 from public.diary_watch_consent c where c.user_id = (select auth.uid())),
    'consent_version', (select c.consent_version from public.diary_watch_consent c where c.user_id = (select auth.uid())),
    'minutes', (select count(*) from public.diary_watch_minutes w where w.user_id = (select auth.uid())),
    'last_minute', (select max(w.minute_at) from public.diary_watch_minutes w where w.user_id = (select auth.uid())))
$$;

-- 읽기(회원 본인 또는 연결된 AI): [p_from, p_to)를 p_bucket_min 분 칸으로 묶은 평균.
-- 칸 시작은 1970 기준 정렬이라 60의 약수 칸은 서울 시각으로도 정시·정분에 맞는다.
create or replace function public.get_watch_buckets(p_from timestamptz, p_to timestamptz, p_bucket_min int)
returns table (bucket_at timestamptz, src text, minutes int, act real, trem real, trem_max real, trem_amp real, dysk real, unk real)
language plpgsql stable security invoker set search_path = '' as $$
declare v_owner uuid;
begin
  if p_bucket_min is null or not (p_bucket_min = any (array[1,5,10,15,30,60])) then
    raise exception 'BUCKET_INVALID' using errcode = '22023';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '8 days' then
    raise exception 'RANGE_INVALID' using errcode = '22023';
  end if;
  if p_bucket_min = 1 and p_to - p_from > interval '1 day' then
    raise exception 'RANGE_TOO_LONG_FOR_1MIN' using errcode = '22023';
  end if;
  v_owner := case when public.diary_is_agent() then public.diary_agent_owner('read') else (select auth.uid()) end;
  if v_owner is null then
    raise exception 'NOT_ALLOWED' using errcode = '42501';
  end if;
  return query
    select to_timestamp(floor(extract(epoch from w.minute_at) / (p_bucket_min * 60)) * (p_bucket_min * 60)) as bucket_at,
           w.src,
           count(*)::int,
           round(avg(w.act)::numeric, 4)::real,
           round(avg(w.trem)::numeric, 1)::real,
           max(w.trem),
           round(avg(w.trem_amp)::numeric, 4)::real,
           round(avg(w.dysk)::numeric, 1)::real,
           round(avg(w.unk)::numeric, 1)::real
      from public.diary_watch_minutes w
     where w.user_id = v_owner and w.minute_at >= p_from and w.minute_at < p_to
     group by 1, 2
     order by 1, 2;
end $$;

-- 함수 실행 권한: authenticated에만
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in
       ('watch_upload_enable','watch_upload_disable','upload_watch_minutes','watch_upload_status','get_watch_buckets')
  loop
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;
