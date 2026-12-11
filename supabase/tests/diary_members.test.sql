-- pgTAP: 회원 본인 계정 AI 연결(client 연결) + 초대 가입 훅. 가상 계정만, 롤백.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(40);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-4000-8000-00000000030a', 'm-owner@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000030b', 'm-other@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000003aa', 'm-agentacct@example.test', 'authenticated', 'authenticated');
insert into public.diary_agent_links (agent_id, owner_id, expires_at, label) values
  ('00000000-0000-4000-8000-0000000003aa', '00000000-0000-4000-8000-00000000030a', now() + interval '1 day', '예전 방식 AI');
insert into public.diary_events (user_id, kind, occurred_at, source_tz, payload, source, legacy_id) values
  ('00000000-0000-4000-8000-00000000030a', 'med', now() - interval '3 hours', 'Asia/Seoul', '{"drug":"가상약A","dose_mg":100}', 'browser_upload', 'm-own-1'),
  ('00000000-0000-4000-8000-00000000030b', 'med', now() - interval '3 hours', 'Asia/Seoul', '{"drug":"가상약B","dose_mg":50}', 'browser_upload', 'm-oth-1');

create function pg_temp.act(p uuid, p_client text) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', (case when p_client is null
    then json_build_object('sub', p, 'role', 'authenticated')
    else json_build_object('sub', p, 'role', 'authenticated', 'client_id', p_client) end)::text, true);
end $$;
create function pg_temp.adm() returns void language plpgsql as $$
begin perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true); end $$;

-- 연결 전: 본인 계정 OAuth 토큰은 아무것도 못 함
select pg_temp.act('00000000-0000-4000-8000-00000000030a', 'client-claude');
select is((select count(*)::int from public.my_principal()), 0, '연결 전: principal 없음');
select is((select count(*)::int from public.diary_events), 0, '연결 전: 기록 조회 0');
select throws_ok($$ select * from public.create_agent_event('m-r-0001', 'state', now() - interval '10 minutes', 'Asia/Seoul', '{"state":"on"}') $$,
  '42501', null, '연결 전: 요청 불가');
select throws_ok($$ select * from public.connect_client('client-claude', 'Claude') $$, '42501', null, 'OAuth 토큰은 스스로 연결 못 만듦');

-- 회원 직접 세션(동의 화면): 연결 만들기
select pg_temp.act('00000000-0000-4000-8000-00000000030a', null);
select is((select label from public.connect_client('client-claude', 'Claude')), 'Claude', '동의 화면: Claude 연결 생성');
select is((select label from public.connect_client('client-gpt', E'Chat\nGPT')), 'ChatGPT', '두 번째 연결(제어문자 제거)');
select is((select count(*)::int from public.list_my_ai_links()), 3, '연결 목록: 예전 방식 1 + client 2');
select throws_ok($$ insert into public.diary_client_links(owner_id, client_id) values ('00000000-0000-4000-8000-00000000030b', 'x') $$,
  '42501', null, '남의 이름으로 연결 생성 불가');

-- 연결 후: 본인 계정 OAuth 토큰 = 에이전트 권한
select pg_temp.act('00000000-0000-4000-8000-00000000030a', 'client-claude');
select is((select kind || '/' || label from public.my_principal()), 'client/Claude', 'principal: client 연결');
select is((select count(*)::int from public.diary_events), 1, '자기 기록만 조회(다른 회원 기록 안 보임)');
create temp table c1 as select * from public.create_agent_event('m-r-0001', 'state', now() - interval '10 minutes', 'Asia/Seoul', '{"state":"on"}');
select is((select status || '/' || auto_reason from c1), 'pending/AUTO_OFF', '바로 기록 꺼짐 → 승인 대기');
select is((select client_key from public.diary_pending_events where id = (select pending_id from c1)), 'client-claude', '요청에 client 표시');
select throws_ok($$ select public.approve_pending_event((select pending_id from c1)) $$, null, null, 'OAuth 토큰은 승인 불가');
select throws_ok($$ select public.set_client_auto_write('client-claude', true) $$, '42501', null, 'OAuth 토큰은 스위치 못 켬');
select throws_ok($$ select public.revoke_client_link('client-gpt') $$, '42501', null, 'OAuth 토큰은 연결 폐기 못 함');
select is((select count(*)::int from public.list_my_ai_links()), 0, 'OAuth 토큰은 연결 목록 못 봄');
select is((select count(*)::int from public.diary_client_links), 1, 'OAuth 토큰은 자기 연결 한 줄만');
select is((select count(*)::int from public.diary_agent_links), 0, 'OAuth 토큰은 예전 방식 연결 안 보임');

-- 다른 AI(client-gpt)는 Claude 요청을 못 봄, 같은 request_id 써도 충돌 없음
select pg_temp.act('00000000-0000-4000-8000-00000000030a', 'client-gpt');
select is((select count(*)::int from public.diary_pending_events), 0, 'ChatGPT는 Claude의 요청 안 보임');
select is((select status from public.create_agent_event('m-r-0001', 'life', now() - interval '20 minutes', 'Asia/Seoul', '{"kind":"meal","meal_type":"점심"}')),
  'pending', '같은 request_id라도 AI별로 따로');

-- 연결 안 된 client
select pg_temp.act('00000000-0000-4000-8000-00000000030a', 'client-unknown');
select is((select count(*)::int from public.diary_events), 0, '연결 안 된 AI: 조회 0');

-- 회원 직접 세션: 요청 목록(client 표시)·승인·바로 기록 켜기
select pg_temp.act('00000000-0000-4000-8000-00000000030a', null);
select is((select count(*)::int from public.list_my_pending_events() where client_key in ('client-claude','client-gpt')), 2, '승인 목록에 두 AI 요청');
select ok(public.approve_pending_event((select pending_id from c1)) is not null, '직접 세션 승인');
select is(public.set_client_auto_write('client-claude', true), true, 'Claude 바로 기록 켬');
select pg_temp.act('00000000-0000-4000-8000-00000000030a', 'client-claude');
create temp table c2 as select * from public.create_agent_event('m-r-0002', 'med', now() - interval '40 minutes', 'Asia/Seoul', '{"drug":"가상약C","dose_mg":25}');
select is((select status || '/' || auto::text from c2), 'approved/true', 'Claude: 바로 확정');
select is((select source from public.diary_events where id = (select event_id from c2)), 'agent_auto', '출처 agent_auto');
select is((select auto_reason from public.create_agent_event('m-r-0003', 'med', now() - interval '35 minutes', 'Asia/Seoul', '{"drug":"가상약C","dose_mg":25}')),
  'NEAR_DUPLICATE', '한도 검사 그대로');
select pg_temp.act('00000000-0000-4000-8000-00000000030a', 'client-gpt');
select is((select auto_reason from public.create_agent_event('m-r-0004', 'med', now() - interval '90 minutes', 'Asia/Seoul', '{"drug":"가상약D","dose_mg":25}')),
  'AUTO_OFF', 'ChatGPT는 여전히 승인 대기');

-- 폐기 → 즉시 차단, 다시 연결 → 바로 기록은 꺼진 상태
select pg_temp.act('00000000-0000-4000-8000-00000000030a', null);
select ok(public.revoke_client_link('client-claude') is not null, 'Claude 연결 폐기');
select pg_temp.act('00000000-0000-4000-8000-00000000030a', 'client-claude');
select is((select count(*)::int from public.diary_events), 0, '폐기 후 조회 0');
select throws_ok($$ select * from public.create_agent_event('m-r-0005', 'state', now() - interval '5 minutes', 'Asia/Seoul', '{"state":"off"}') $$,
  '42501', null, '폐기 후 요청 불가');
select pg_temp.act('00000000-0000-4000-8000-00000000030a', null);
select is((select auto_write from public.list_my_ai_links() where link_id = 'client-claude'), false, '폐기하면 바로 기록도 꺼짐');
select is((select count(*)::int from public.connect_client('client-claude', 'Claude')), 1, '다시 연결');
select is((select auto_write::text || '/' || (revoked_at is null)::text from public.list_my_ai_links() where link_id = 'client-claude'), 'false/true', '다시 연결: 살아 있고 바로 기록 꺼짐');

-- 다른 회원은 이 회원의 연결·요청을 못 봄
select pg_temp.act('00000000-0000-4000-8000-00000000030b', null);
select is((select count(*)::int from public.list_my_ai_links()), 0, '다른 회원: 연결 0');
select is((select count(*)::int from public.list_my_pending_events()), 0, '다른 회원: 요청 0');

-- 예전 방식(AI 전용 계정)도 그대로
select pg_temp.act('00000000-0000-4000-8000-0000000003aa', 'client-legacy');
select is((select kind from public.my_principal()), 'agent_account', '예전 방식 principal');

-- 초대 훅
select pg_temp.adm();
select is(public.diary_before_user_created('{"user":{"id":"00000000-0000-4000-8000-0000000003f1","email":"Who@Example.test","user_metadata":{"consent_privacy":"true","consent_health":"true"}}}') -> 'error' ->> 'http_code',
  '403', '코드 없으면 거부');
select is(public.diary_before_user_created('{"user":{"id":"00000000-0000-4000-8000-0000000003f1","email":"Who@Example.test","user_metadata":{"invite_code":"AAAA-BBBB-CCCC","consent_health":"true"}}}') -> 'error' ->> 'http_code',
  '400', '개인정보 동의 없으면 거부');
select is(public.diary_before_user_created('{"user":{"id":"00000000-0000-4000-8000-0000000003f1","email":"Who@Example.test","user_metadata":{"invite_code":"AAAA-BBBB-CCCC","consent_privacy":"true"}}}') -> 'error' ->> 'http_code',
  '400', '건강정보 동의 없으면 거부');
select * from finish();
rollback;
