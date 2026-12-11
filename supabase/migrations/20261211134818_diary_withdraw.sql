-- 3단계 동의와 안전장치 (2026-12-11 작성, 형 승인 후 2026-12-11 22:48 KST 운영 서버 적용, 버전 20261211134818)
--  1) 회원 탈퇴: delete_my_account('탈퇴') — 회원 직접 로그인 세션만. 기록·요청·가져오기·AI 연결·
--     이 회원의 AI 전용 계정·가입 기록(이메일)·로그인 계정을 한 번에 지운다. 되돌릴 수 없다.
--  2) 가입 동의: 초대 가입·허용 목록 가입 모두 [필수] 개인정보 수집·이용 + [필수] 건강정보(민감정보) 처리
--     두 동의가 있어야 통과. 동의 판(version)은 두 경로 모두 기록.
--  3) 끊긴 AI 차단 보강: 연결을 끊거나 만료된 AI(본인 계정 OAuth 토큰·AI 전용 계정)는
--     자기가 예전에 보낸 요청 목록도 더 이상 조회하지 못한다(점검 C-6에서 2건 보였음).

-- ─────────────────────────────────────────────────────────────
-- 1. 끊긴 AI는 요청 목록도 못 봄
-- ─────────────────────────────────────────────────────────────
drop policy if exists diary_pending_agent_live_cap on public.diary_pending_events;
create policy diary_pending_agent_live_cap on public.diary_pending_events
  as restrictive for select to authenticated
  using (not public.diary_is_agent() or public.diary_agent_owner('read') is not null);

-- ─────────────────────────────────────────────────────────────
-- 2. 회원 탈퇴
-- ─────────────────────────────────────────────────────────────
create or replace function public.delete_my_account(p_confirm text)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  n_ev int; n_pe int; n_cl int; n_ag int; n_agu int;
  v_agents uuid[];
begin
  -- 회원 본인 직접 로그인 세션만(AI 토큰·AI 전용 계정 불가)
  if v_uid is null or public.diary_via_oauth_client() or public.diary_is_agent() then
    raise exception 'NOT_ALLOWED' using errcode = '42501';
  end if;
  if coalesce(p_confirm, '') <> '탈퇴' then
    raise exception 'CONFIRM_REQUIRED' using errcode = '22023';
  end if;

  -- 이 회원만 연결된 AI 전용 계정(자기 기록·자기 연결이 없는 계정만)
  select coalesce(array_agg(l.agent_id), '{}') into v_agents
    from public.diary_agent_links l
   where l.owner_id = v_uid
     and not exists (select 1 from public.diary_events e where e.user_id = l.agent_id)
     and not exists (select 1 from public.diary_agent_links o where o.owner_id = l.agent_id)
     and not exists (select 1 from public.diary_client_links c where c.owner_id = l.agent_id);

  delete from public.diary_pending_events where owner_id = v_uid or agent_id = v_uid;
  get diagnostics n_pe = row_count;
  delete from public.diary_events where user_id = v_uid;
  get diagnostics n_ev = row_count;
  delete from public.diary_import_requests where user_id = v_uid;
  delete from public.diary_client_links where owner_id = v_uid;
  get diagnostics n_cl = row_count;
  delete from public.diary_agent_links where owner_id = v_uid;
  get diagnostics n_ag = row_count;
  delete from public.diary_invite_uses where user_id = v_uid or user_id = any (v_agents);
  delete from auth.users where id = any (v_agents);
  get diagnostics n_agu = row_count;
  delete from auth.users where id = v_uid;   -- 세션·OAuth 승인·로그인 수단은 Auth 쪽 연쇄 삭제

  return jsonb_build_object('deleted', true, 'events', n_ev, 'requests', n_pe,
                            'ai_links', n_cl + n_ag, 'ai_accounts', n_agu);
end $$;

revoke all on function public.delete_my_account(text) from public, anon;
grant execute on function public.delete_my_account(text) to authenticated;

-- ─────────────────────────────────────────────────────────────
-- 3. 가입 동의 두 개 (Auth Before User Created 훅)
-- ─────────────────────────────────────────────────────────────
create or replace function public.diary_before_user_created(event jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_user  jsonb := event -> 'user';
  v_email text := lower(coalesce(v_user ->> 'email', ''));
  v_meta  jsonb := coalesce(v_user -> 'user_metadata', '{}'::jsonb);
  v_code  text := v_meta ->> 'invite_code';
  v_ver   text := left(v_meta ->> 'consent_version', 20);
  v_hash  text;
  v_uid   uuid := nullif(v_user ->> 'id', '')::uuid;
begin
  if coalesce(v_meta ->> 'consent_privacy', '') <> 'true' then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', '개인정보 수집·이용에 동의해야 가입할 수 있습니다.'));
  end if;
  if coalesce(v_meta ->> 'consent_health', '') <> 'true' then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', '건강정보(민감정보) 처리에 동의해야 가입할 수 있습니다.'));
  end if;
  if v_email <> '' and exists (select 1 from public.diary_signup_allow a where a.email = v_email) then
    if v_uid is not null then
      insert into public.diary_invite_uses (user_id, email, consent_version, via) values (v_uid, v_email, v_ver, 'allowlist')
      on conflict (user_id) do nothing;
    end if;
    return '{}'::jsonb;
  end if;
  if coalesce(v_code, '') = '' then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', '초대 코드가 필요합니다.'));
  end if;
  v_hash := public.diary_invite_hash(v_code);
  update public.diary_invites i set used_count = i.used_count + 1
   where i.code_hash = v_hash and i.expires_at > now() and i.used_count < i.max_uses;
  if not found then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', '초대 코드가 맞지 않거나 만료·소진됐습니다.'));
  end if;
  if v_uid is not null then
    insert into public.diary_invite_uses (user_id, email, code_hash, consent_version, via)
    values (v_uid, v_email, v_hash, v_ver, 'invite')
    on conflict (user_id) do nothing;
  end if;
  return '{}'::jsonb;
end $$;

-- 훅 권한은 함수를 다시 만들어도 유지되지만, 명시해 둔다
revoke all on function public.diary_before_user_created(jsonb) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant execute on function public.diary_before_user_created(jsonb) to supabase_auth_admin';
  end if;
end $$;
