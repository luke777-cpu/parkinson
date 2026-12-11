-- 3단계(동의와 안전장치) 운영 서버 점검 (2026-12-11)
-- 가상 회원·가상 AI 계정·가상 기록만 만들고, 마지막 RAISE로 트랜잭션 전체를 되돌린다(아무것도 남지 않음).
-- 결과는 오류 메시지 "VTEST_ROLLBACK ..." 한 줄. 실제 기록·요청·회원 수 전후를 함께 출력한다.
-- 점검: AI 연결 끊기(본인 계정 client 연결·AI 전용 계정 연결), 바로 기록 끄기, 회원 삭제 시 남는 것.
-- (C) 현재 서버(마이그레이션 6까지): 회원 삭제는 관리자가 auth.users 행을 지우는 것(대시보드 삭제와 같음)
-- (D) 마이그레이션 7(diary_withdraw) 적용 뒤: 회원 본인 delete_my_account()
-- (C)와 (D)는 따로 실행한다.

-- (C)
do $vt$
declare
  m uuid := gen_random_uuid(); g uuid := gen_random_uuid();
  tag text := substr(md5(random()::text),1,8);
  cid text;
  log text := '';
  r record; n int;
  ev_before int; pend_before int; users_before int; links_before int;
begin
  cid := 'vtest-client-' || tag;
  select count(*) into ev_before from public.diary_events;
  select count(*) into pend_before from public.diary_pending_events;
  select count(*) into users_before from auth.users;
  select count(*) into links_before from public.diary_agent_links;

  insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  select '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated',
         'vtest-'||u.n||'-'||tag||'@example.invalid', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
    from (values (m,'m'),(g,'g')) u(id,n);
  insert into public.diary_agent_links (agent_id, owner_id, expires_at, auto_write, label)
  values (g, m, now() + interval '30 days', true, 'vtest G');
  insert into public.diary_invite_uses (user_id, email, consent_version, via)
  values (m, 'vtest-m-'||tag||'@example.invalid', 'vtest', 'allowlist');

  execute 'set local role authenticated';

  -- 회원 M 직접 세션: 본인 계정 AI 연결 만들고 바로 기록 켜기
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated')::text, true);
  perform public.connect_client(cid, 'vtest AI');
  perform public.set_client_auto_write(cid, true);

  -- M의 AI(본인 계정 OAuth 토큰)
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated','client_id',cid)::text, true);
  select * into r from public.create_agent_event('vtest-c-0001','med', now()-interval '1 hour','Asia/Seoul','{"drug":"가상약","dose_mg":100}');
  log := log || format('1 client 바로기록: %s | ', r.status);

  -- M의 AI 전용 계정 G
  perform set_config('request.jwt.claims', json_build_object('sub',g,'role','authenticated')::text, true);
  select * into r from public.create_agent_event('vtest-g-0001','state', now()-interval '30 minutes','Asia/Seoul','{"state":"on"}');
  log := log || format('2 G 바로기록: %s | ', r.status);

  -- M: 바로 기록 끄기 → 다음 요청은 승인 대기
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated')::text, true);
  perform public.set_client_auto_write(cid, false);
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated','client_id',cid)::text, true);
  select * into r from public.create_agent_event('vtest-c-0002','state', now()-interval '20 minutes','Asia/Seoul','{"state":"off"}');
  log := log || format('3 바로기록 끈 뒤: %s/%s | ', r.status, coalesce(r.auto_reason,'-'));

  -- M: client 연결 끊기 → 그 토큰은 아무것도 못 함
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated')::text, true);
  perform public.revoke_client_link(cid);
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated','client_id',cid)::text, true);
  select count(*) into n from public.my_principal(); log := log || format('4 끊은 뒤 client principal=%s | ', n);
  select count(*) into n from public.diary_events; log := log || format('5 끊은 뒤 client 조회=%s | ', n);
  select count(*) into n from public.diary_pending_events; log := log || format('6 끊은 뒤 client 요청조회=%s | ', n);
  begin
    perform public.create_agent_event('vtest-c-0003','state', now()-interval '10 minutes','Asia/Seoul','{"state":"on"}');
    log := log || '7 끊은 뒤 client 기록: 통과(실패!) | ';
  exception when others then log := log || '7 끊은 뒤 client 기록: 거부 '||sqlstate||' | '; end;
  begin
    perform public.connect_client(cid, 'again');
    log := log || '8 끊긴 토큰이 스스로 재연결: 통과(실패!) | ';
  exception when others then log := log || '8 끊긴 토큰이 스스로 재연결: 거부 '||sqlstate||' | '; end;

  -- M: AI 전용 계정 연결 끊기
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated')::text, true);
  perform public.revoke_agent_link(g);
  perform set_config('request.jwt.claims', json_build_object('sub',g,'role','authenticated')::text, true);
  select count(*) into n from public.diary_events; log := log || format('9 끊은 뒤 G 조회=%s | ', n);
  begin
    perform public.create_agent_event('vtest-g-0002','state', now()-interval '5 minutes','Asia/Seoul','{"state":"on"}');
    log := log || '10 끊은 뒤 G 기록: 통과(실패!) | ';
  exception when others then log := log || '10 끊은 뒤 G 기록: 거부 '||sqlstate||' | '; end;

  -- M 직접 세션: 본인 기록·연결 상태
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated')::text, true);
  select count(*) into n from public.diary_events; log := log || format('11 M 본인 기록=%s | ', n);
  select count(*) into n from public.list_my_ai_links() where revoked_at is null; log := log || format('12 M 살아있는 연결=%s | ', n);

  execute 'reset role';
  -- 관리자 삭제(대시보드에서 사용자 삭제와 같은 동작)
  delete from auth.users where id = m;
  select count(*) into n from public.diary_events where user_id = m; log := log || format('13 삭제 후 기록=%s | ', n);
  select count(*) into n from public.diary_pending_events where owner_id = m; log := log || format('14 요청=%s | ', n);
  select count(*) into n from public.diary_client_links where owner_id = m; log := log || format('15 client연결=%s | ', n);
  select count(*) into n from public.diary_agent_links where owner_id = m; log := log || format('16 전용계정연결=%s | ', n);
  select count(*) into n from public.diary_import_requests where user_id = m; log := log || format('17 가져오기=%s | ', n);
  select count(*) into n from auth.sessions where user_id = m; log := log || format('18 세션=%s | ', n);
  select count(*) into n from public.diary_invite_uses where user_id = m; log := log || format('19 가입기록(이메일)=%s | ', n);
  select count(*) into n from auth.users where id = g; log := log || format('20 남은 AI 전용 계정=%s | ', n);
  select count(*) into n from public.diary_pending_events where agent_id = g; log := log || format('21 G 요청=%s | ', n);

  log := log || format('실제: 기록 %s→%s, 요청 %s→%s, 회원 %s→(가상 정리 전), 연결 %s',
    ev_before, (select count(*) from public.diary_events),
    pend_before, (select count(*) from public.diary_pending_events),
    users_before, links_before);
  raise exception 'VTEST_ROLLBACK %', log;
end $vt$;

-- (D) 마이그레이션 7 적용 뒤: 회원 본인 탈퇴 + 가입 동의 두 개 + 끊긴 AI 요청 조회 차단
do $vt$
declare
  m uuid := gen_random_uuid(); g uuid := gen_random_uuid(); o uuid := gen_random_uuid();
  tag text := substr(md5(random()::text),1,8);
  cid text;
  log text := '';
  r record; n int; j jsonb;
  ev_before int; pend_before int; users_before int; uses_before int;
begin
  cid := 'vtest-client-' || tag;
  select count(*) into ev_before from public.diary_events;
  select count(*) into pend_before from public.diary_pending_events;
  select count(*) into users_before from auth.users;
  select count(*) into uses_before from public.diary_invite_uses;

  insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  select '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated',
         'vtest-'||u.n||'-'||tag||'@example.invalid', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
    from (values (m,'m'),(g,'g'),(o,'o')) u(id,n);
  insert into public.diary_agent_links (agent_id, owner_id, expires_at, auto_write, label)
  values (g, m, now() + interval '30 days', true, 'vtest G');
  insert into public.diary_invite_uses (user_id, email, consent_version, via)
  values (m, 'vtest-m-'||tag||'@example.invalid', 'vtest', 'allowlist');

  -- 가입 훅: 동의 두 개 (가상 이메일, 허용 목록·초대 코드 없이 → 동의 검사가 먼저)
  j := public.diary_before_user_created(jsonb_build_object('user', jsonb_build_object('email','vtest-h-'||tag||'@example.invalid',
         'user_metadata', jsonb_build_object('invite_code','XXXX-XXXX-XXXX','consent_health','true'))));
  log := log || format('1 개인정보 동의 없이: %s | ', coalesce(j #>> '{error,http_code}','통과(실패!)'));
  j := public.diary_before_user_created(jsonb_build_object('user', jsonb_build_object('email','vtest-h-'||tag||'@example.invalid',
         'user_metadata', jsonb_build_object('invite_code','XXXX-XXXX-XXXX','consent_privacy','true'))));
  log := log || format('2 건강정보 동의 없이: %s | ', coalesce(j #>> '{error,http_code}','통과(실패!)'));
  j := public.diary_before_user_created(jsonb_build_object('user', jsonb_build_object('email','vtest-h-'||tag||'@example.invalid',
         'user_metadata', jsonb_build_object('invite_code','XXXX-XXXX-XXXX','consent_privacy','true','consent_health','true'))));
  log := log || format('3 동의 둘+틀린 코드: %s | ', coalesce(j #>> '{error,http_code}','통과(실패!)'));

  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated')::text, true);
  perform public.connect_client(cid, 'vtest AI');
  perform public.set_client_auto_write(cid, true);
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated','client_id',cid)::text, true);
  perform public.create_agent_event('vtest-d-0001','med', now()-interval '1 hour','Asia/Seoul','{"drug":"가상약","dose_mg":100}');
  perform set_config('request.jwt.claims', json_build_object('sub',g,'role','authenticated')::text, true);
  perform public.create_agent_event('vtest-d-0002','state', now()-interval '30 minutes','Asia/Seoul','{"state":"on"}');
  -- 다른 가상 회원 O의 기록(탈퇴가 남의 기록을 건드리지 않는지)
  perform set_config('request.jwt.claims', json_build_object('sub',o,'role','authenticated')::text, true);
  perform public.connect_client(cid, 'vtest AI O');
  perform set_config('request.jwt.claims', json_build_object('sub',o,'role','authenticated','client_id',cid)::text, true);
  perform public.create_agent_event('vtest-d-0101','state', now()-interval '30 minutes','Asia/Seoul','{"state":"off"}');

  -- 끊은 뒤 요청 목록 조회
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated')::text, true);
  perform public.revoke_client_link(cid);
  perform public.revoke_agent_link(g);
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated','client_id',cid)::text, true);
  select count(*) into n from public.diary_pending_events; log := log || format('4 끊은 client 요청조회=%s | ', n);
  perform set_config('request.jwt.claims', json_build_object('sub',g,'role','authenticated')::text, true);
  select count(*) into n from public.diary_pending_events; log := log || format('5 끊은 G 요청조회=%s | ', n);
  perform set_config('request.jwt.claims', json_build_object('sub',o,'role','authenticated','client_id',cid)::text, true);
  select count(*) into n from public.diary_pending_events; log := log || format('6 살아있는 O의 AI 요청조회=%s | ', n);

  -- 탈퇴: AI 토큰·AI 전용 계정·확인문구 없이 → 거부
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated','client_id',cid)::text, true);
  begin perform public.delete_my_account('탈퇴'); log := log || '7 AI 토큰으로 탈퇴: 통과(실패!) | ';
  exception when others then log := log || '7 AI 토큰으로 탈퇴: 거부 '||sqlstate||' | '; end;
  perform set_config('request.jwt.claims', json_build_object('sub',g,'role','authenticated')::text, true);
  begin perform public.delete_my_account('탈퇴'); log := log || '8 AI 전용 계정으로 탈퇴: 통과(실패!) | ';
  exception when others then log := log || '8 AI 전용 계정으로 탈퇴: 거부 '||sqlstate||' | '; end;
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated')::text, true);
  begin perform public.delete_my_account('yes'); log := log || '9 확인문구 틀림: 통과(실패!) | ';
  exception when others then log := log || '9 확인문구 틀림: 거부 '||sqlstate||' | '; end;
  execute 'reset role';
  begin
    execute 'set local role anon';
    perform public.delete_my_account('탈퇴'); log := log || '10 비로그인 탈퇴: 통과(실패!) | ';
  exception when others then log := log || '10 비로그인 탈퇴: 거부 '||sqlstate||' | '; end;
  execute 'reset role';

  -- 본인 탈퇴
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub',m,'role','authenticated')::text, true);
  j := public.delete_my_account('탈퇴');
  log := log || format('11 탈퇴 결과=%s | ', j::text);
  execute 'reset role';
  select count(*) into n from public.diary_events where user_id = m; log := log || format('12 남은 기록=%s | ', n);
  select count(*) into n from public.diary_pending_events where owner_id = m or agent_id in (m,g); log := log || format('13 요청=%s | ', n);
  select count(*) into n from public.diary_client_links where owner_id = m; log := log || format('14 client연결=%s | ', n);
  select count(*) into n from public.diary_agent_links where owner_id = m or agent_id = g; log := log || format('15 전용계정연결=%s | ', n);
  select count(*) into n from public.diary_invite_uses where user_id in (m,g); log := log || format('16 가입기록(이메일)=%s | ', n);
  select count(*) into n from auth.users where id in (m,g); log := log || format('17 로그인계정(M·G)=%s | ', n);
  select count(*) into n from public.diary_pending_events where owner_id = o; log := log || format('18 다른 회원 O 요청(1이어야)=%s | ', n);

  delete from auth.users where id = o;
  log := log || format('실제: 기록 %s→%s, 요청 %s→%s, 회원 %s→%s, 가입기록 %s→%s',
    ev_before, (select count(*) from public.diary_events),
    pend_before, (select count(*) from public.diary_pending_events),
    users_before, (select count(*) from auth.users),
    uses_before, (select count(*) from public.diary_invite_uses));
  raise exception 'VTEST_ROLLBACK %', log;
end $vt$;
