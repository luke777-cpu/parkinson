-- pgTAP: 애플워치 1분 요약 표(diary_watch_minutes) — 켠 회원만 올림, 본인·연결된 AI만 읽음. 가상 계정만, 롤백.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(35);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-4000-8000-00000000040a', 'w-owner@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000040b', 'w-other@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000004aa', 'w-agentacct@example.test', 'authenticated', 'authenticated');
insert into public.diary_agent_links (agent_id, owner_id, expires_at) values
  ('00000000-0000-4000-8000-0000000004aa', '00000000-0000-4000-8000-00000000040a', now() + interval '1 day');
insert into public.diary_client_links (owner_id, client_id, label) values
  ('00000000-0000-4000-8000-00000000040a', 'client-claude', 'Claude');

create function pg_temp.act(p uuid, p_client text) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', (case when p_client is null
    then json_build_object('sub', p, 'role', 'authenticated')
    else json_build_object('sub', p, 'role', 'authenticated', 'client_id', p_client) end)::text, true);
end $$;
create function pg_temp.adm() returns void language plpgsql as $$
begin perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true); end $$;
-- 지금보다 h시간 전, 분 단위로 맞춘 ms
create function pg_temp.ms(h int, plus_min int default 0) returns numeric language sql as $$
  select (floor(extract(epoch from now() - make_interval(hours => h)) / 60) * 60 + plus_min * 60) * 1000 $$;

-- 구조
select has_table('public', 'diary_watch_minutes', '표 있음');
select ok((select bool_and(relrowsecurity) from pg_class where oid in
  ('public.diary_watch_minutes'::regclass, 'public.diary_watch_consent'::regclass)), 'RLS 켜짐');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prosecdef
              and p.proname in ('watch_upload_enable','watch_upload_disable','upload_watch_minutes','watch_upload_status','get_watch_buckets')),
  0, '새 함수에 SECURITY DEFINER 없음');
select ok(not has_function_privilege('anon', 'public.upload_watch_minutes(jsonb)', 'execute'), 'anon은 올리기 불가');

-- 켜기 전: 올리기 막힘(기본 꺼짐)
select pg_temp.act('00000000-0000-4000-8000-00000000040a', null);
select is((select (public.watch_upload_status() ->> 'enabled')::boolean), false, '처음엔 꺼짐');
select throws_ok(format($$ select public.upload_watch_minutes('[{"t":%s,"src":"acc","act":0.05,"trem":10}]') $$, pg_temp.ms(2)),
  '42501', 'WATCH_UPLOAD_OFF', '켜기 전 올리기 불가');
select throws_ok(format($$ insert into public.diary_watch_minutes(user_id, minute_at, src) values ('00000000-0000-4000-8000-00000000040a', to_timestamp(%s/1000), 'acc') $$, pg_temp.ms(2)),
  '42501', null, '켜기 전 표에 직접 넣기도 불가');

-- AI 전용 계정·OAuth 토큰은 켤 수 없음
select pg_temp.act('00000000-0000-4000-8000-0000000004aa', null);
select throws_ok($$ select public.watch_upload_enable('watch-2026-12-25') $$, '42501', null, 'AI 전용 계정은 켜기 불가');
select pg_temp.act('00000000-0000-4000-8000-00000000040a', 'client-claude');
select throws_ok($$ select public.watch_upload_enable('watch-2026-12-25') $$, '42501', null, 'OAuth 토큰은 켜기 불가');

-- 회원 직접 세션: 켜고 올림
select pg_temp.act('00000000-0000-4000-8000-00000000040a', null);
select is((public.watch_upload_enable('watch-2026-12-25') ->> 'enabled')::boolean, true, '켜기');
select is((public.watch_upload_status() ->> 'consent_version'), 'watch-2026-12-25', '동의 판 기록');
select is(public.upload_watch_minutes(format('[{"t":%s,"src":"acc","act":0.05,"trem":10,"tremAmp":0.01,"n":3000},
   {"t":%s,"src":"acc","act":0.02,"trem":40},
   {"t":%s,"src":"mda","trem":20,"dysk":5,"unk":0},
   {"t":%s,"src":"acc","trem":5},
   {"t":%s,"src":"bad"},
   {"t":%s,"src":"acc","trem":120},
   {"t":"x","src":"acc"}]', pg_temp.ms(2), pg_temp.ms(2, 1), pg_temp.ms(2), pg_temp.ms(2) + 1500, pg_temp.ms(2, 2), pg_temp.ms(2, 3))::jsonb),
  '{"received":7,"saved":3,"skipped":4}'::jsonb, '올리기: 정상 3, 분이 안 맞음·출처 틀림·범위 밖·시각 틀림은 건너뜀');
select is((select count(*)::int from public.diary_watch_minutes), 3, '본인 3줄');
-- 같은 분 다시 올리면 덮어씀(줄 수 그대로)
select is(public.upload_watch_minutes(format('[{"t":%s,"src":"acc","act":0.07,"trem":30}]', pg_temp.ms(2))::jsonb)->>'saved', '1', '다시 올림');
select is((select count(*)::int from public.diary_watch_minutes), 3, '덮어써서 여전히 3줄');
select is((select trem from public.diary_watch_minutes where src = 'acc' order by minute_at limit 1), 30::real, '새 값으로 바뀜');
select is((select trem_amp from public.diary_watch_minutes where src = 'acc' order by minute_at limit 1), null::real, '빠진 값은 비움(옛 값 남기지 않음)');
-- 미래 시각·너무 많은 항목
select is(public.upload_watch_minutes(format('[{"t":%s,"src":"acc","trem":1}]', pg_temp.ms(-2))::jsonb)->>'saved', '0', '2시간 뒤 시각은 건너뜀');
select throws_ok($$ select public.upload_watch_minutes((select jsonb_agg(jsonb_build_object('t', 1767225600000 + g * 60000, 'src', 'acc')) from generate_series(1, 1501) g)) $$,
  '22023', 'ITEMS_COUNT', '1500개 넘으면 거절');
select throws_ok(format($$ insert into public.diary_watch_minutes(user_id, minute_at, src) values ('00000000-0000-4000-8000-00000000040b', to_timestamp(%s/1000), 'acc') $$, pg_temp.ms(3)),
  '42501', null, '남의 이름으로 넣기 불가');

-- 다른 회원은 못 봄
select pg_temp.act('00000000-0000-4000-8000-00000000040b', null);
select is((select count(*)::int from public.diary_watch_minutes), 0, '다른 회원: 0줄');
select is((select count(*)::int from public.get_watch_buckets(now() - interval '1 day', now(), 5)), 0, '다른 회원: 묶음 읽기도 자기 것만(0)');

-- 연결된 AI(OAuth 토큰): 읽기만
select pg_temp.act('00000000-0000-4000-8000-00000000040a', 'client-claude');
select is((select count(*)::int from public.diary_watch_minutes), 3, 'AI(client): 3줄 읽음');
select is((select sum(minutes)::int from public.get_watch_buckets(now() - interval '1 day', now(), 5)), 3, 'AI: 5분 칸 묶음 합 3분');
select throws_ok(format($$ select public.upload_watch_minutes('[{"t":%s,"src":"acc"}]') $$, pg_temp.ms(4)), '42501', null, 'AI는 올리기 불가');
delete from public.diary_watch_minutes;
select pg_temp.adm();
select is((select count(*)::int from public.diary_watch_minutes), 3, 'AI가 지워도 0줄 지워짐(그대로 3줄)');
select pg_temp.act('00000000-0000-4000-8000-00000000040a', 'client-claude');
-- AI 전용 계정(예전 방식)
select pg_temp.act('00000000-0000-4000-8000-0000000004aa', null);
select is((select count(*)::int from public.diary_watch_minutes), 3, 'AI 전용 계정: 주인 것 읽음');
-- 연결 끊긴 AI
select pg_temp.adm();
update public.diary_client_links set revoked_at = now() where client_id = 'client-claude';
select pg_temp.act('00000000-0000-4000-8000-00000000040a', 'client-claude');
select is((select count(*)::int from public.diary_watch_minutes), 0, '끊긴 AI: 0줄');
select throws_ok($$ select * from public.get_watch_buckets(now() - interval '1 day', now(), 5) $$, '42501', null, '끊긴 AI: 묶음 읽기 불가');

-- 범위 검사
select pg_temp.act('00000000-0000-4000-8000-00000000040a', null);
select throws_ok($$ select * from public.get_watch_buckets(now() - interval '9 days', now(), 5) $$, '22023', 'RANGE_INVALID', '8일 넘는 범위 거절');
select throws_ok($$ select * from public.get_watch_buckets(now() - interval '2 days', now(), 1) $$, '22023', 'RANGE_TOO_LONG_FOR_1MIN', '1분 칸은 하루까지');

-- 끄기: 더 못 올림, 지우기 선택 시 모두 삭제
select is((public.watch_upload_disable(false) ->> 'deleted_minutes')::int, 0, '끄기(자료는 둠)');
select throws_ok(format($$ select public.upload_watch_minutes('[{"t":%s,"src":"acc"}]') $$, pg_temp.ms(5)), '42501', 'WATCH_UPLOAD_OFF', '끈 뒤 올리기 불가');
select is((public.watch_upload_disable(true) ->> 'deleted_minutes')::int, 3, '끄며 지우기: 3줄 삭제');

-- 탈퇴(계정 삭제) 시 연쇄 삭제
select pg_temp.adm();
insert into public.diary_watch_consent (user_id, consent_version) values ('00000000-0000-4000-8000-00000000040b', 'watch-2026-12-25');
insert into public.diary_watch_minutes (user_id, minute_at, src) values ('00000000-0000-4000-8000-00000000040b', date_trunc('minute', now()) - interval '1 hour', 'acc');
delete from auth.users where id = '00000000-0000-4000-8000-00000000040b';
select is((select count(*)::int from public.diary_watch_minutes where user_id = '00000000-0000-4000-8000-00000000040b'), 0, '계정 삭제 시 요약도 삭제');

select * from finish();
rollback;
