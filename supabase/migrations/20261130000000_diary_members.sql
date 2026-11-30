-- 회원 운영(가족·지인 초대제) — 사용자 결정 2026-11-30
--  1) AI 연결을 회원 본인 계정으로: OAuth 동의 때 (회원, OAuth client) 연결을 만든다. AI 전용 계정이 필요 없다.
--     본인 계정의 OAuth 토큰(JWT client_id)은 그 client 연결이 살아 있을 때만 "에이전트" 권한(조회·추가 요청,
--     바로 기록이 켜졌으면 한도 안 즉시 확정)을 갖는다. 사용자 권한(승인·가져오기·연결 관리)은 여전히 불가.
--     기존 AI 전용 계정 방식(diary_agent_links)도 그대로 동작한다.
--  2) 초대 가입: 가입은 Auth "Before User Created" 훅이 초대 코드·건강정보 동의를 확인할 때만 허용.
--     관리자가 대시보드에서 직접 만드는 계정은 diary_signup_allow에 이메일을 먼저 넣어 허용.
-- 계속 SECURITY INVOKER + RLS. 테이블 삭제 없음(제약·함수 재정의만).

set check_function_bodies = off;

-- ─────────────────────────────────────────────────────────────
-- 1. 회원 본인 계정의 AI(OAuth client) 연결
-- ─────────────────────────────────────────────────────────────
create table if not exists public.diary_client_links (
  owner_id   uuid not null references auth.users(id) on delete cascade,
  client_id  text not null check (client_id ~ '^[A-Za-z0-9_.:-]{1,200}$'),
  label      text check (label is null or (char_length(label) between 1 and 40 and label !~ '[[:cntrl:]]')),
  scopes     text[] not null default array['read','request_write']::text[]
             check (scopes <@ array['read','request_write']::text[] and cardinality(scopes) > 0),
  auto_write boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '180 days',
  revoked_at timestamptz,
  primary key (owner_id, client_id)
);
alter table public.diary_client_links enable row level security;

create or replace function public.diary_jwt_client_id()
returns text language sql stable security invoker set search_path = '' as $$
  select nullif((select auth.jwt()) ->> 'client_id', '')
$$;

-- 이 토큰이 회원 본인 계정 + 살아 있는 client 연결인지(연결 행 반환은 아래 정책 아래에서)
create or replace function public.diary_client_link_scope(p_scope text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.diary_client_links c
                  where c.owner_id = (select auth.uid())
                    and c.client_id = public.diary_jwt_client_id()
                    and c.revoked_at is null and c.expires_at > now()
                    and p_scope = any (c.scopes))
$$;

-- 연결 정책: 회원 직접 로그인 세션은 자기 연결 전부, OAuth 토큰은 자기 client 연결 한 줄만 조회.
-- 생성·변경은 직접 로그인 세션만(동의 화면은 직접 로그인 세션으로 연결을 만든다).
grant select on table public.diary_client_links to authenticated;
grant insert (owner_id, client_id, label) on table public.diary_client_links to authenticated;
grant update (label, auto_write, expires_at, revoked_at) on table public.diary_client_links to authenticated;
create policy diary_client_links_select on public.diary_client_links
  for select to authenticated
  using (owner_id = (select auth.uid())
         and (public.diary_jwt_client_id() is null or client_id = public.diary_jwt_client_id()));
create policy diary_client_links_insert on public.diary_client_links
  for insert to authenticated
  with check (owner_id = (select auth.uid()) and public.diary_jwt_client_id() is null);
create policy diary_client_links_update on public.diary_client_links
  for update to authenticated
  using (owner_id = (select auth.uid()) and public.diary_jwt_client_id() is null)
  with check (owner_id = (select auth.uid()));

create or replace function public.diary_client_links_guard()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.expires_at := now() + interval '180 days';
    new.revoked_at := null;
    new.auto_write := false;
    new.scopes := array['read','request_write']::text[];
  else
    if (new.owner_id, new.client_id, new.created_at, new.scopes) is distinct from
       (old.owner_id, old.client_id, old.created_at, old.scopes) then
      raise exception 'CLIENT_LINK_IMMUTABLE' using errcode = '42501';
    end if;
    if new.expires_at > now() + interval '180 days' then
      new.expires_at := now() + interval '180 days';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists diary_client_links_guard on public.diary_client_links;
create trigger diary_client_links_guard before insert or update on public.diary_client_links
  for each row execute function public.diary_client_links_guard();

-- ─────────────────────────────────────────────────────────────
-- 2. 인증 문맥 도우미 확장 (기존 AI 전용 계정 + 회원 본인 client 연결)
-- ─────────────────────────────────────────────────────────────
-- 에이전트 = AI 전용 계정이거나, OAuth 토큰(본인 계정이라도 AI가 들고 있는 토큰)
create or replace function public.diary_is_agent()
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.diary_agent_links l where l.agent_id = (select auth.uid()))
      or public.diary_jwt_client_id() is not null
$$;

create or replace function public.diary_is_agent_account()
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.diary_agent_links l where l.agent_id = (select auth.uid()))
$$;

create or replace function public.diary_agent_owner(p_scope text)
returns uuid language sql stable security invoker set search_path = '' as $$
  select coalesce(
    (select l.owner_id from public.diary_agent_links l
      where l.agent_id = (select auth.uid()) and l.revoked_at is null
        and l.expires_at > now() and p_scope = any (l.scopes)),
    case when not public.diary_is_agent_account() and public.diary_client_link_scope(p_scope)
         then (select auth.uid()) end)
$$;

create or replace function public.diary_auto_write_on()
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.diary_agent_links l
                  where l.agent_id = (select auth.uid()) and l.auto_write
                    and l.revoked_at is null and l.expires_at > now()
                    and 'request_write' = any (l.scopes))
      or (not public.diary_is_agent_account() and exists (
            select 1 from public.diary_client_links c
             where c.owner_id = (select auth.uid()) and c.client_id = public.diary_jwt_client_id()
               and c.auto_write and c.revoked_at is null and c.expires_at > now()
               and 'request_write' = any (c.scopes)))
$$;

-- 요청 행이 어느 client에서 왔는지(AI 전용 계정이면 빈 값)
create or replace function public.diary_request_client_key()
returns text language sql stable security invoker set search_path = '' as $$
  select case when public.diary_is_agent_account() then '' else coalesce(public.diary_jwt_client_id(), '') end
$$;

-- ─────────────────────────────────────────────────────────────
-- 3. 요청 테이블: client 구분
-- ─────────────────────────────────────────────────────────────
alter table public.diary_pending_events add column if not exists client_key text not null default ''
  check (client_key = '' or client_key ~ '^[A-Za-z0-9_.:-]{1,200}$');
alter table public.diary_pending_events drop constraint if exists diary_pending_agent_request_unique;
create unique index if not exists diary_pending_agent_client_request_unique
  on public.diary_pending_events (agent_id, client_key, request_id);

create or replace function public.diary_pending_before_insert()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  v_owner uuid;
begin
  v_owner := public.diary_agent_owner('request_write');
  if v_owner is null then
    raise exception 'AGENT_LINK_INVALID' using errcode = '42501';
  end if;
  new.agent_id := (select auth.uid());
  new.owner_id := v_owner;
  new.client_key := public.diary_request_client_key();
  new.input_hash := public.diary_input_hash(new.kind, new.occurred_at, new.payload);
  new.status := 'pending';
  new.auto := false;
  new.created_at := now();
  new.expires_at := now() + interval '72 hours';
  new.decided_at := null;
  new.confirmed_event_id := null;
  return new;
end $$;

create or replace function public.diary_pending_before_update()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  v_decision boolean := coalesce(current_setting('diary.decision', true), '') = 'on';
  v_auto     boolean := coalesce(current_setting('diary.auto', true), '') = 'on';
  v_undo     boolean := coalesce(current_setting('diary.undo', true), '') = 'on';
begin
  if (new.id, new.agent_id, new.owner_id, new.client_key, new.request_id, new.kind, new.occurred_at, new.source_tz, new.payload, new.input_hash, new.created_at, new.expires_at)
     is distinct from
     (old.id, old.agent_id, old.owner_id, old.client_key, old.request_id, old.kind, old.occurred_at, old.source_tz, old.payload, old.input_hash, old.created_at, old.expires_at) then
    raise exception 'PENDING_IMMUTABLE' using errcode = '42501';
  end if;
  if v_undo then
    if not (old.status = 'approved' and old.auto and new.status = 'undone') then
      raise exception 'PENDING_UNDO_INVALID' using errcode = '42501';
    end if;
    return new;
  end if;
  if not (v_decision or v_auto) then
    raise exception 'PENDING_UPDATE_REQUIRES_DECISION_FUNCTION' using errcode = '42501';
  end if;
  if old.status <> 'pending' then
    raise exception 'PENDING_ALREADY_DECIDED' using errcode = '42501';
  end if;
  if v_auto and not (new.status = 'approved' and new.auto) then
    raise exception 'PENDING_AUTO_INVALID' using errcode = '42501';
  end if;
  if v_decision and not v_auto and new.auto <> old.auto then
    raise exception 'PENDING_IMMUTABLE' using errcode = '42501';
  end if;
  return new;
end $$;

-- OAuth 토큰은 자기가 만든 요청만 본다(같은 회원의 다른 AI 요청은 안 보임)
alter policy diary_pending_oauth_select_cap on public.diary_pending_events
  using (not public.diary_via_oauth_client()
         or (agent_id = (select auth.uid()) and client_key = public.diary_request_client_key()));
alter policy diary_pending_oauth_update_cap on public.diary_pending_events
  using (not public.diary_via_oauth_client()
         or (agent_id = (select auth.uid()) and client_key = public.diary_request_client_key()
             and coalesce(current_setting('diary.auto', true), '') = 'on'));

-- ─────────────────────────────────────────────────────────────
-- 4. RPC
-- ─────────────────────────────────────────────────────────────
-- 기존 승인 대기 함수: 충돌 기준을 (agent, client, request_id)로
create or replace function public.create_pending_event(
  p_request_id text, p_kind text, p_occurred_at timestamptz, p_source_tz text, p_payload jsonb)
returns table (pending_id uuid, status text, expires_at timestamptz, created boolean)
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_hash text := public.diary_input_hash(p_kind, p_occurred_at, p_payload);
  v_id uuid;
  r record;
begin
  if (select auth.uid()) is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  insert into public.diary_pending_events (request_id, kind, occurred_at, source_tz, payload)
  values (p_request_id, p_kind, p_occurred_at, p_source_tz, p_payload)
  on conflict (agent_id, client_key, request_id) do nothing
  returning id into v_id;

  select p.id, p.status, p.expires_at, p.input_hash into r
    from public.diary_pending_events p
   where p.agent_id = (select auth.uid()) and p.client_key = public.diary_request_client_key()
     and p.request_id = p_request_id;
  if not found then
    raise exception 'AGENT_LINK_INVALID' using errcode = '42501';
  end if;
  if v_id is null and r.input_hash <> v_hash then
    raise exception 'CONFLICT: request_id already used with different content' using errcode = 'PT409';
  end if;
  return query select r.id,
    case when r.status = 'pending' and r.expires_at <= now() then 'expired' else r.status end,
    r.expires_at, v_id is not null;
end $$;

create or replace function public.create_agent_event(
  p_request_id text, p_kind text, p_occurred_at timestamptz, p_source_tz text, p_payload jsonb)
returns table (pending_id uuid, status text, expires_at timestamptz, created boolean,
               event_id uuid, auto boolean, auto_reason text)
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_ck text := public.diary_request_client_key();
  v_hash text := public.diary_input_hash(p_kind, p_occurred_at, p_payload);
  v_owner uuid;
  v_id uuid;
  v_event uuid;
  v_reason text := null;
  v_dose numeric;
  r record;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  insert into public.diary_pending_events (request_id, kind, occurred_at, source_tz, payload)
  values (p_request_id, p_kind, p_occurred_at, p_source_tz, p_payload)
  on conflict (agent_id, client_key, request_id) do nothing
  returning id into v_id;

  if v_id is null then
    select p.id, p.status, p.expires_at, p.input_hash, p.confirmed_event_id, p.auto into r
      from public.diary_pending_events p
     where p.agent_id = v_uid and p.client_key = v_ck and p.request_id = p_request_id;
    if not found then
      raise exception 'AGENT_LINK_INVALID' using errcode = '42501';
    end if;
    if r.input_hash <> v_hash then
      raise exception 'CONFLICT: request_id already used with different content' using errcode = 'PT409';
    end if;
    return query select r.id,
      case when r.status = 'pending' and r.expires_at <= now() then 'expired' else r.status end,
      r.expires_at, false, r.confirmed_event_id, r.auto, null::text;
    return;
  end if;

  if not public.diary_auto_write_on() then
    v_reason := 'AUTO_OFF';
  else
    v_owner := public.diary_agent_owner('request_write');
    if p_occurred_at < now() - interval '24 hours' or p_occurred_at > now() + interval '5 minutes' then
      v_reason := 'TIME_WINDOW';
    elsif p_kind = 'med' then
      if jsonb_typeof(p_payload -> 'dose_mg') is distinct from 'number' then
        v_reason := 'DOSE_MISSING';
      else
        v_dose := (p_payload ->> 'dose_mg')::numeric;
        if v_dose > 1000 then v_reason := 'DOSE_LIMIT'; end if;
      end if;
    end if;
    if v_reason is null and public.diary_agent_owner('read') is null then
      v_reason := 'NO_READ_SCOPE';
    end if;
    if v_reason is null and exists (
         select 1 from public.diary_events e where e.user_id = v_owner and e.input_hash = v_hash) then
      v_reason := 'DUPLICATE';
    end if;
    if v_reason is null and exists (
         select 1 from public.diary_events e
          where e.user_id = v_owner and e.kind = p_kind
            and abs(extract(epoch from (e.occurred_at - p_occurred_at))) <=
                case p_kind when 'state' then 600 else 1800 end
            and case p_kind
                  when 'med'  then e.payload ->> 'drug' = p_payload ->> 'drug'
                  when 'life' then e.payload ->> 'kind' = p_payload ->> 'kind'
                  else true end) then
      v_reason := 'NEAR_DUPLICATE';
    end if;
    if v_reason is null and (
         select count(*) from public.diary_pending_events p
          where p.agent_id = v_uid and p.client_key = v_ck and p.auto
            and p.decided_at > now() - interval '1 hour') >= 20 then
      v_reason := 'RATE_LIMIT';
    end if;
  end if;

  if v_reason is null then
    perform set_config('diary.auto', 'on', true);
    insert into public.diary_events (user_id, kind, occurred_at, source_tz, payload, source, legacy_id)
    values (v_owner, p_kind, p_occurred_at, p_source_tz, p_payload, 'agent_auto', null)
    returning id into v_event;
    update public.diary_pending_events
       set status = 'approved', decided_at = now(), confirmed_event_id = v_event, auto = true
     where id = v_id;
    perform set_config('diary.auto', 'off', true);
  end if;

  return query select p.id, p.status, p.expires_at, true, p.confirmed_event_id, p.auto, v_reason
    from public.diary_pending_events p where p.id = v_id;
end $$;

-- Worker용: 이 토큰의 연결(AI 전용 계정 또는 회원 본인 client 연결). 없으면 0행.
create or replace function public.my_principal()
returns table (kind text, owner_id uuid, scopes text[], expires_at timestamptz, label text, auto_write boolean)
language sql stable security invoker set search_path = '' as $$
  select 'agent_account', l.owner_id, l.scopes, l.expires_at, l.label, l.auto_write
    from public.diary_agent_links l
   where l.agent_id = (select auth.uid()) and l.revoked_at is null and l.expires_at > now()
  union all
  select 'client', c.owner_id, c.scopes, c.expires_at, c.label, c.auto_write
    from public.diary_client_links c
   where not public.diary_is_agent_account()
     and c.owner_id = (select auth.uid()) and c.client_id = public.diary_jwt_client_id()
     and c.revoked_at is null and c.expires_at > now()
  limit 1
$$;

-- 동의 화면(회원 직접 로그인 세션): AI 연결 만들기/다시 열기. 다시 열면 바로 기록은 꺼진 상태로.
create or replace function public.connect_client(p_client_id text, p_label text)
returns table (client_id text, label text, expires_at timestamptz)
language plpgsql volatile security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_label text := nullif(left(regexp_replace(coalesce(p_label, ''), '[[:cntrl:]]', '', 'g'), 40), '');
begin
  if (select auth.uid()) is null or public.diary_is_agent() then
    raise exception 'NOT_ALLOWED' using errcode = '42501';
  end if;
  insert into public.diary_client_links as c (owner_id, client_id, label)
  values ((select auth.uid()), p_client_id, v_label)
  on conflict on constraint diary_client_links_pkey do update
     set label = coalesce(excluded.label, c.label), revoked_at = null,
         auto_write = case when c.revoked_at is not null or c.expires_at <= now() then false else c.auto_write end,
         expires_at = now() + interval '180 days';
  return query select c.client_id, c.label, c.expires_at from public.diary_client_links c
   where c.owner_id = (select auth.uid()) and c.client_id = p_client_id;
end $$;

-- 회원: 연결된 AI 목록(AI 전용 계정 연결 + 본인 계정 client 연결)
create or replace function public.list_my_ai_links()
returns table (link_type text, link_id text, label text, auto_write boolean,
               created_at timestamptz, expires_at timestamptz, revoked_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select 'agent_account', l.agent_id::text, l.label, l.auto_write, l.created_at, l.expires_at, l.revoked_at
    from public.diary_agent_links l where l.owner_id = (select auth.uid()) and not public.diary_is_agent()
  union all
  select 'client', c.client_id, c.label, c.auto_write, c.created_at, c.expires_at, c.revoked_at
    from public.diary_client_links c where c.owner_id = (select auth.uid()) and not public.diary_is_agent()
  order by 5
$$;

-- 회원: client 연결 바로 기록 켜기/끄기, 폐기
create or replace function public.set_client_auto_write(p_client_id text, p_on boolean)
returns boolean
language plpgsql volatile security invoker set search_path = '' as $$
declare v boolean;
begin
  if (select auth.uid()) is null or public.diary_is_agent() then
    raise exception 'NOT_ALLOWED' using errcode = '42501';
  end if;
  update public.diary_client_links c set auto_write = coalesce(p_on, false)
   where c.owner_id = (select auth.uid()) and c.client_id = p_client_id
     and c.revoked_at is null and c.expires_at > now()
  returning c.auto_write into v;
  if v is null then raise exception 'NOT_FOUND' using errcode = 'PT404'; end if;
  return v;
end $$;

create or replace function public.revoke_client_link(p_client_id text)
returns timestamptz
language plpgsql volatile security invoker set search_path = '' as $$
declare v timestamptz;
begin
  if (select auth.uid()) is null or public.diary_is_agent() then
    raise exception 'NOT_ALLOWED' using errcode = '42501';
  end if;
  update public.diary_client_links c set revoked_at = coalesce(c.revoked_at, now()), auto_write = false
   where c.owner_id = (select auth.uid()) and c.client_id = p_client_id
  returning c.revoked_at into v;
  if v is null then raise exception 'NOT_FOUND' using errcode = 'PT404'; end if;
  return v;
end $$;

-- 회원 화면용 목록에 client 표시(반환 열 추가 → 다시 만든다)
drop function if exists public.list_my_pending_events();
create function public.list_my_pending_events()
returns table (
  id uuid, agent_id uuid, request_id text, kind text, occurred_at timestamptz, source_tz text,
  payload jsonb, status text, created_at timestamptz, expires_at timestamptz,
  duplicate_event_id uuid, duplicate_pending_count int, client_key text)
language sql stable security invoker set search_path = '' as $$
  select p.id, p.agent_id, p.request_id, p.kind, p.occurred_at, p.source_tz, p.payload,
         case when p.status = 'pending' and p.expires_at <= now() then 'expired' else p.status end,
         p.created_at, p.expires_at,
         (select e.id from public.diary_events e
           where e.user_id = p.owner_id and e.input_hash = p.input_hash
           order by e.created_at limit 1),
         (select count(*)::int from public.diary_pending_events q
           where q.owner_id = p.owner_id and q.input_hash = p.input_hash and q.id <> p.id and q.status = 'pending'),
         p.client_key
    from public.diary_pending_events p
   where p.owner_id = (select auth.uid()) and p.status = 'pending' and not public.diary_is_agent()
   order by p.occurred_at, p.id
   limit 200
$$;

drop function if exists public.list_my_auto_events();
create function public.list_my_auto_events()
returns table (event_id uuid, agent_id uuid, kind text, occurred_at timestamptz, source_tz text,
               payload jsonb, created_at timestamptz, undo_until timestamptz, client_key text)
language sql stable security invoker set search_path = '' as $$
  select e.id, p.agent_id, e.kind, e.occurred_at, e.source_tz, e.payload, e.created_at,
         e.created_at + interval '24 hours', p.client_key
    from public.diary_events e
    join public.diary_pending_events p on p.confirmed_event_id = e.id
   where e.user_id = (select auth.uid()) and e.source = 'agent_auto'
     and e.created_at > now() - interval '24 hours'
     and not public.diary_is_agent()
   order by e.created_at desc
   limit 200
$$;

-- ─────────────────────────────────────────────────────────────
-- 5. 초대 가입 (Auth Before User Created 훅)
-- ─────────────────────────────────────────────────────────────
create table if not exists public.diary_invites (
  code_hash  text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  note       text check (note is null or char_length(note) <= 80),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  max_uses   int not null default 1 check (max_uses between 1 and 50),
  used_count int not null default 0 check (used_count >= 0)
);
create table if not exists public.diary_invite_uses (
  user_id         uuid primary key,
  email           text not null,
  code_hash       text references public.diary_invites(code_hash),
  consent_version text,
  via             text not null check (via in ('invite','allowlist')),
  used_at         timestamptz not null default now()
);
create table if not exists public.diary_signup_allow (
  email text primary key check (email = lower(email)),
  note  text,
  created_at timestamptz not null default now()
);
alter table public.diary_invites enable row level security;
alter table public.diary_invite_uses enable row level security;
alter table public.diary_signup_allow enable row level security;
-- 클라이언트(anon/authenticated)는 접근 불가(정책 없음, 권한 없음). Auth만 훅으로 사용.
revoke all on table public.diary_invites, public.diary_invite_uses, public.diary_signup_allow from anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant usage on schema public to supabase_auth_admin';
    execute 'grant select, update on table public.diary_invites to supabase_auth_admin';
    execute 'grant select, insert on table public.diary_invite_uses to supabase_auth_admin';
    execute 'grant select on table public.diary_signup_allow to supabase_auth_admin';
    execute 'create policy diary_invites_auth on public.diary_invites for all to supabase_auth_admin using (true) with check (true)';
    execute 'create policy diary_invite_uses_auth on public.diary_invite_uses for all to supabase_auth_admin using (true) with check (true)';
    execute 'create policy diary_signup_allow_auth on public.diary_signup_allow for select to supabase_auth_admin using (true)';
  end if;
end $$;

create or replace function public.diary_invite_hash(p_code text)
returns text language sql immutable security invoker set search_path = '' as $$
  select encode(sha256(convert_to(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')), 'UTF8')), 'hex')
$$;

create or replace function public.diary_before_user_created(event jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_user  jsonb := event -> 'user';
  v_email text := lower(coalesce(v_user ->> 'email', ''));
  v_meta  jsonb := coalesce(v_user -> 'user_metadata', '{}'::jsonb);
  v_code  text := v_meta ->> 'invite_code';
  v_hash  text;
  v_uid   uuid := nullif(v_user ->> 'id', '')::uuid;
begin
  if v_email <> '' and exists (select 1 from public.diary_signup_allow a where a.email = v_email) then
    if v_uid is not null then
      insert into public.diary_invite_uses (user_id, email, via) values (v_uid, v_email, 'allowlist')
      on conflict (user_id) do nothing;
    end if;
    return '{}'::jsonb;
  end if;
  if coalesce(v_code, '') = '' then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', '초대 코드가 필요합니다.'));
  end if;
  if coalesce(v_meta ->> 'consent_health', '') <> 'true' then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', '건강정보 수집·이용에 동의해야 가입할 수 있습니다.'));
  end if;
  v_hash := public.diary_invite_hash(v_code);
  update public.diary_invites i set used_count = i.used_count + 1
   where i.code_hash = v_hash and i.expires_at > now() and i.used_count < i.max_uses;
  if not found then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', '초대 코드가 맞지 않거나 만료·소진됐습니다.'));
  end if;
  if v_uid is not null then
    insert into public.diary_invite_uses (user_id, email, code_hash, consent_version, via)
    values (v_uid, v_email, v_hash, left(v_meta ->> 'consent_version', 20), 'invite')
    on conflict (user_id) do nothing;
  end if;
  return '{}'::jsonb;
end $$;

-- 관리자(postgres) 전용: 초대 코드 발급. 코드 원문은 반환할 때 한 번만 보이고 해시만 저장.
create or replace function public.diary_admin_create_invite(p_note text, p_max_uses int default 1, p_days int default 14)
returns text language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_raw text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
  v_code text := substr(v_raw, 1, 4) || '-' || substr(v_raw, 5, 4) || '-' || substr(v_raw, 9, 4);
begin
  insert into public.diary_invites (code_hash, note, expires_at, max_uses)
  values (public.diary_invite_hash(v_code), p_note, now() + make_interval(days => greatest(1, least(p_days, 90))),
          greatest(1, least(coalesce(p_max_uses, 1), 50)));
  return v_code;
end $$;

-- ─────────────────────────────────────────────────────────────
-- 6. 함수 권한
-- ─────────────────────────────────────────────────────────────
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in
       ('diary_jwt_client_id','diary_client_link_scope','diary_is_agent','diary_is_agent_account','diary_agent_owner',
        'diary_auto_write_on','diary_request_client_key','create_pending_event','create_agent_event','my_principal',
        'connect_client','list_my_ai_links','set_client_auto_write','revoke_client_link',
        'list_my_pending_events','list_my_auto_events',
        'diary_before_user_created','diary_admin_create_invite','diary_invite_hash','diary_client_links_guard')
  loop
    execute format('revoke all on function %s from public, anon', f.sig);
    if f.proname in ('diary_before_user_created') then
      execute format('revoke all on function %s from authenticated', f.sig);
      if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
        execute format('grant execute on function %s to supabase_auth_admin', f.sig);
      end if;
    elsif f.proname in ('diary_admin_create_invite') then
      execute format('revoke all on function %s from authenticated', f.sig);
    elsif f.proname = 'diary_invite_hash' then
      execute format('revoke all on function %s from authenticated', f.sig);
      if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
        execute format('grant execute on function %s to supabase_auth_admin', f.sig);
      end if;
    else
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;
