-- 1단계 시험 운행 마감용 시험 서버 점검 (2026-12-11)
-- 가상 회원·가상 AI 계정·가상 기록만 만들고, 마지막 RAISE로 트랜잭션 전체를 되돌린다(아무것도 남지 않음).
-- 결과는 오류 메시지 "VTEST_ROLLBACK ..." 한 줄로 나온다. 실제 기록 건수 전후를 함께 출력한다.
-- 실행: Supabase SQL 편집기 또는 커넥터 execute_sql. REAL_OWNER는 실제 기록 주인 uuid(읽기만 함).
-- (A)와 (B)는 각각 따로 실행한다(첫 블록의 RAISE가 나머지를 멈추게 하므로).
-- (A) AI 전용 계정 방식: 바로 기록·한도·중복·재전송·내용 변경 거부·회원 간 격리·24시간 취소·스위치 끄기·연결 폐기 후 차단·AI 직접 승인 거부
do $vt$
declare
  real_owner constant uuid := '00000000-0000-0000-0000-000000000000' /* REAL_OWNER */;
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
  g uuid := gen_random_uuid(); g2 uuid := gen_random_uuid();
  tag text := substr(md5(random()::text),1,8);
  log text := '';
  r record; ev_a uuid; ev_b uuid; n int; t text;
  real_before int; real_before_pending int; real_after int; real_after_pending int;
begin
  select count(*) into real_before from public.diary_events where user_id = real_owner;
  select count(*) into real_before_pending from public.diary_pending_events where owner_id = real_owner;

  insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  select '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated',
         'vtest-'||u.n||'-'||tag||'@example.invalid', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
    from (values (a,'a'),(b,'b'),(g,'g'),(g2,'g2')) u(id,n);
  insert into public.diary_agent_links (agent_id, owner_id, expires_at, auto_write, label)
  values (g, a, now() + interval '30 days', true, 'vtest G'), (g2, b, now() + interval '30 days', true, 'vtest G2');

  execute 'set local role authenticated';

  -- 에이전트 G (A의 AI)
  perform set_config('request.jwt.claims', json_build_object('sub',g,'role','authenticated')::text, true);
  select * into r from public.create_agent_event('vtest-req-0001','med', now()-interval '1 hour','Asia/Seoul','{"drug":"가상약","dose_mg":100}');
  ev_a := r.event_id;
  log := log || format('1 바로기록 100mg: status=%s auto=%s reason=%s | ', r.status, r.auto, coalesce(r.auto_reason,'-'));
  select * into r from public.create_agent_event('vtest-req-0002','med', now()-interval '3 hours','Asia/Seoul','{"drug":"가상약","dose_mg":1500}');
  log := log || format('2 한도초과 1500mg: status=%s reason=%s | ', r.status, coalesce(r.auto_reason,'-'));
  select * into r from public.create_agent_event('vtest-req-0003','med', now()-interval '1 hour','Asia/Seoul','{"drug":"가상약","dose_mg":100}');
  log := log || format('3 같은내용 다른요청: status=%s reason=%s | ', r.status, coalesce(r.auto_reason,'-'));
  select * into r from public.create_agent_event('vtest-req-0001','med', now()-interval '1 hour','Asia/Seoul','{"drug":"가상약","dose_mg":100}');
  log := log || format('4 같은요청 재전송: created=%s status=%s | ', r.created, r.status);
  begin
    perform public.create_agent_event('vtest-req-0001','med', now()-interval '1 hour','Asia/Seoul','{"drug":"가상약","dose_mg":200}');
    log := log || '5 같은요청 내용변경: 통과(실패!) | ';
  exception when others then log := log || '5 같은요청 내용변경: 거부 '||sqlerrm||' | '; end;
  select count(*) into n from public.diary_events; log := log || format('6 G가 보는 확정기록=%s | ', n);

  -- 에이전트 G2 (B의 AI)
  perform set_config('request.jwt.claims', json_build_object('sub',g2,'role','authenticated')::text, true);
  select * into r from public.create_agent_event('vtest-req-0101','med', now()-interval '2 hours','Asia/Seoul','{"drug":"가상약B","dose_mg":50}');
  ev_b := r.event_id;
  log := log || format('7 G2 바로기록: status=%s | ', r.status);
  select count(*) into n from public.diary_events where user_id in (a, real_owner); log := log || format('8 G2가 보는 A·실제기록=%s | ', n);

  -- 회원 A
  perform set_config('request.jwt.claims', json_build_object('sub',a,'role','authenticated')::text, true);
  select count(*) into n from public.diary_events; log := log || format('9 A 확정기록=%s | ', n);
  select count(*) into n from public.diary_events where user_id in (b, real_owner); log := log || format('10 A가 보는 B·실제기록=%s | ', n);
  select count(*) into n from public.diary_pending_events where owner_id <> a; log := log || format('11 A가 보는 남의 요청=%s | ', n);
  select count(*) into n from public.diary_agent_links where owner_id <> a and agent_id <> a; log := log || format('12 A가 보는 남의 연결=%s | ', n);
  begin perform public.undo_auto_event(ev_b); log := log || '13 A가 B기록 취소: 통과(실패!) | ';
  exception when others then log := log || '13 A가 B기록 취소: 거부 '||sqlerrm||' | '; end;
  begin perform public.revoke_agent_link(g2); log := log || '14 A가 B의 AI 폐기: 통과(실패!) | ';
  exception when others then log := log || '14 A가 B의 AI 폐기: 거부 '||sqlerrm||' | '; end;
  select count(*) into n from public.list_my_auto_events(); log := log || format('15 A 취소가능목록=%s | ', n);
  select public.undo_auto_event(ev_a) into t; select count(*) into n from public.diary_events;
  log := log || format('16 A 24시간 취소: %s, 남은 확정=%s | ', t, n);
  perform public.set_agent_auto_write(g, false); log := log || '17 A가 G 바로기록 끔 | ';

  perform set_config('request.jwt.claims', json_build_object('sub',g,'role','authenticated')::text, true);
  select * into r from public.create_agent_event('vtest-req-0004','med', now()-interval '30 minutes','Asia/Seoul','{"drug":"가상약C","dose_mg":100}');
  log := log || format('18 끈 뒤 G 기록: status=%s reason=%s | ', r.status, coalesce(r.auto_reason,'-'));

  perform set_config('request.jwt.claims', json_build_object('sub',a,'role','authenticated')::text, true);
  perform public.revoke_agent_link(g); log := log || '19 A가 G 연결 폐기 | ';

  perform set_config('request.jwt.claims', json_build_object('sub',g,'role','authenticated')::text, true);
  begin perform public.create_agent_event('vtest-req-0005','med', now()-interval '20 minutes','Asia/Seoul','{"drug":"가상약D","dose_mg":100}');
    log := log || '20 폐기 후 G 기록: 통과(실패!) | ';
  exception when others then log := log || '20 폐기 후 G 기록: 거부 '||sqlerrm||' | '; end;
  select count(*) into n from public.diary_events; log := log || format('21 폐기 후 G가 보는 기록=%s | ', n);
  begin perform public.approve_pending_event((select id from public.diary_pending_events limit 1));
    log := log || '22 AI가 직접 승인: 통과(실패!) | ';
  exception when others then log := log || '22 AI가 직접 승인: 거부 '||sqlerrm||' | '; end;

  execute 'reset role';
  select count(*) into real_after from public.diary_events where user_id = real_owner;
  select count(*) into real_after_pending from public.diary_pending_events where owner_id = real_owner;
  log := log || format('실제기록 전후=%s→%s, 실제요청 전후=%s→%s', real_before, real_after, real_before_pending, real_after_pending);
  raise exception 'VTEST_ROLLBACK %', log;
end $vt$;

-- (B) 회원 본인 계정 방식(OAuth client 연결): 연결·바로 기록·AI 토큰의 승인/취소/스위치 거부·연결 안 한 AI 차단·같은 AI 앱의 다른 회원 격리·폐기 후 차단
do $vt$
declare
  real_owner constant uuid := '00000000-0000-0000-0000-000000000000' /* REAL_OWNER */;
  c uuid := gen_random_uuid(); d uuid := gen_random_uuid();
  tag text := substr(md5(random()::text),1,8);
  log text := ''; r record; ev uuid; n int; t text; pid uuid;
  real_before int; real_after int;
begin
  select count(*) into real_before from public.diary_events where user_id = real_owner;
  insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  select '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated',
         'vtest-'||u.n||'-'||tag||'@example.invalid', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
    from (values (c,'c'),(d,'d')) u(id,n);
  execute 'set local role authenticated';

  perform set_config('request.jwt.claims', json_build_object('sub',c,'role','authenticated')::text, true);
  select * into r from public.connect_client('vtest-client-x','가상 AI');
  log := log || format('1 C 직접 로그인으로 AI 연결: 만료=%s일 | ', round(extract(epoch from r.expires_at-now())/86400));
  perform public.set_client_auto_write('vtest-client-x', true); log := log || '2 C 바로기록 켬 | ';

  perform set_config('request.jwt.claims', json_build_object('sub',c,'role','authenticated','client_id','vtest-client-x')::text, true);
  select count(*) into n from public.my_principal(); log := log || format('3 C의 AI 토큰 연결 확인=%s | ', n);
  select * into r from public.create_agent_event('vtest-req-c001','med', now()-interval '1 hour','Asia/Seoul','{"drug":"가상약","dose_mg":100}');
  ev := r.event_id; log := log || format('4 C의 AI 바로기록: status=%s | ', r.status);
  select * into r from public.create_agent_event('vtest-req-c002','med', now()-interval '2 hours','Asia/Seoul','{"drug":"가상약","dose_mg":1500}');
  pid := r.pending_id; log := log || format('5 한도초과: status=%s reason=%s | ', r.status, coalesce(r.auto_reason,'-'));
  begin perform public.approve_pending_event(pid); log := log || '6 AI 토큰이 승인: 통과(실패!) | ';
  exception when others then log := log || '6 AI 토큰이 승인: 거부 '||sqlerrm||' | '; end;
  begin perform public.undo_auto_event(ev); log := log || '7 AI 토큰이 취소: 통과(실패!) | ';
  exception when others then log := log || '7 AI 토큰이 취소: 거부 '||sqlerrm||' | '; end;
  begin perform public.set_client_auto_write('vtest-client-x', true); log := log || '8 AI 토큰이 스위치 변경: 통과(실패!) | ';
  exception when others then log := log || '8 AI 토큰이 스위치 변경: 거부 '||sqlerrm||' | '; end;
  select count(*) into n from public.diary_events where user_id = real_owner; log := log || format('9 C의 AI가 보는 실제기록=%s | ', n);

  perform set_config('request.jwt.claims', json_build_object('sub',c,'role','authenticated','client_id','vtest-client-y')::text, true);
  select count(*) into n from public.my_principal(); log := log || format('10 연결 안 한 AI 토큰 연결=%s | ', n);
  begin perform public.create_agent_event('vtest-req-c003','med', now()-interval '1 hour','Asia/Seoul','{"drug":"가상약Y","dose_mg":100}');
    log := log || '11 연결 안 한 AI 기록: 통과(실패!) | ';
  exception when others then log := log || '11 연결 안 한 AI 기록: 거부 '||sqlerrm||' | '; end;
  select count(*) into n from public.diary_events; log := log || format('12 연결 안 한 AI가 보는 기록=%s | ', n);

  perform set_config('request.jwt.claims', json_build_object('sub',d,'role','authenticated','client_id','vtest-client-x')::text, true);
  select count(*) into n from public.my_principal(); log := log || format('13 D가 같은 AI 앱 토큰 연결=%s | ', n);
  select count(*) into n from public.diary_events; log := log || format('14 D 토큰이 보는 기록=%s | ', n);
  perform set_config('request.jwt.claims', json_build_object('sub',d,'role','authenticated')::text, true);
  select count(*) into n from public.diary_events; log := log || format('15 D 직접 로그인이 보는 기록=%s | ', n);
  select count(*) into n from public.diary_client_links; log := log || format('16 D가 보는 AI 연결=%s | ', n);

  perform set_config('request.jwt.claims', json_build_object('sub',c,'role','authenticated')::text, true);
  select count(*) into n from public.diary_events; log := log || format('17 C 직접 로그인 기록=%s | ', n);
  select public.undo_auto_event(ev) into t; log := log || format('18 C 취소=%s | ', t);
  perform public.revoke_client_link('vtest-client-x'); log := log || '19 C가 AI 연결 폐기 | ';
  perform set_config('request.jwt.claims', json_build_object('sub',c,'role','authenticated','client_id','vtest-client-x')::text, true);
  begin perform public.create_agent_event('vtest-req-c004','med', now()-interval '1 hour','Asia/Seoul','{"drug":"가상약Z","dose_mg":100}');
    log := log || '20 폐기 후 AI 기록: 통과(실패!) | ';
  exception when others then log := log || '20 폐기 후 AI 기록: 거부 '||sqlerrm||' | '; end;
  select count(*) into n from public.diary_events; log := log || format('21 폐기 후 AI가 보는 기록=%s | ', n);

  execute 'reset role';
  select count(*) into real_after from public.diary_events where user_id = real_owner;
  log := log || format('실제기록 전후=%s→%s', real_before, real_after);
  raise exception 'VTEST_ROLLBACK %', log;
end $vt$;
