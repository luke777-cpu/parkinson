-- pgTAP: 표 권한 회귀 시험 (2026-12-11). Supabase 기본 권한(anon·authenticated에 ALL)을 마이그레이션이 회수했는지.
-- 로컬 bootstrap.sql이 같은 기본 권한을 재현하므로 여기서 잡힌다. 데이터 없음, 롤백.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(16);

-- 로그인 안 한 요청(anon)은 어떤 diary_ 표에도 권한 없음
select table_privs_are('public', t, 'anon', array[]::text[], 'anon: '||t||' 권한 없음')
  from unnest(array['diary_events','diary_pending_events','diary_agent_links','diary_import_requests',
                    'diary_client_links','diary_invites','diary_invite_uses','diary_signup_allow']) t;

-- 로그인 사용자: 필요한 것만
select table_privs_are('public', 'diary_client_links', 'authenticated', array['SELECT'], 'authenticated: client 연결 표는 조회만(나머지는 열 단위)');
select column_privs_are('public', 'diary_client_links', 'owner_id', 'authenticated', array['INSERT','SELECT'], 'client 연결: owner_id는 생성 때만');
select column_privs_are('public', 'diary_client_links', 'scopes', 'authenticated', array['SELECT'], 'client 연결: 범위는 바꿀 수 없음');
select column_privs_are('public', 'diary_client_links', 'auto_write', 'authenticated', array['SELECT','UPDATE'], 'client 연결: 바로 기록 스위치만 변경');
select table_privs_are('public', 'diary_events', 'authenticated', array['DELETE','SELECT'], 'authenticated: 확정 기록은 조회·삭제(RLS)만');
select table_privs_are('public', 'diary_invites', 'authenticated', array[]::text[], 'authenticated: 초대 표 권한 없음');
select table_privs_are('public', 'diary_invite_uses', 'authenticated', array[]::text[], 'authenticated: 초대 사용 표 권한 없음');
select table_privs_are('public', 'diary_signup_allow', 'authenticated', array[]::text[], 'authenticated: 가입 허용 표 권한 없음');

select * from finish();
rollback;
