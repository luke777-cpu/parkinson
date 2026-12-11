-- 2단계: 스키마·권한 지문 (읽기 전용 — 아무것도 바꾸지 않음)
-- 시험 서버와 운영 서버에서 각각 실행해 결과를 비교한다. 모든 *_md5 값과 숫자가 같아야 통과.
-- 기대값(시험 서버 yakhyo-mcp-staging, 2026-12-11 측정)은 RUNBOOK.md 2-3절에 적어 둠.
-- 실제 기록은 건수만 세고 내용은 읽지 않는다.
with
t as (
  select c.oid, c.relname, c.relrowsecurity rls, c.relforcerowsecurity force_rls
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'diary\_%'
),
pol as (
  select p.tablename, p.policyname, p.permissive, p.roles::text roles, p.cmd,
         coalesce(p.qual,'') qual, coalesce(p.with_check,'') wc
    from pg_policies p where p.schemaname = 'public' and p.tablename like 'diary\_%'
),
tg as (
  select c.relname tbl, a.grantee, a.privilege_type
    from t c, lateral aclexplode(coalesce((select relacl from pg_class where oid = c.oid), acldefault('r', (select relowner from pg_class where oid = c.oid)))) a0
    cross join lateral (select case a0.grantee when 0 then 'PUBLIC' else a0.grantee::regrole::text end grantee, a0.privilege_type) a
   where a.grantee in ('PUBLIC','anon','authenticated','service_role','supabase_auth_admin')
),
cg as (
  select c.relname tbl, a.attname col, x.grantee::regrole::text grantee, x.privilege_type
    from t c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attacl is not null
    cross join lateral aclexplode(a.attacl) x
   where x.grantee::regrole::text in ('anon','authenticated')
),
fn as (
  select p.oid, p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosecdef secdef,
         coalesce(array_to_string(p.proconfig, ','), '') cfg, md5(regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '\s', '', 'g')) src  -- 주석·공백 무시(커넥터 적용 시 주석이 빠짐)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
),
fg as (
  select f.proname, f.args, case x.grantee when 0 then 'PUBLIC' else x.grantee::regrole::text end grantee
    from fn f join pg_proc p on p.oid = f.oid
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
),
trg as (
  select c.relname tbl, g.tgname, pg_get_triggerdef(g.oid) def
    from t c join pg_trigger g on g.tgrelid = c.oid where not g.tgisinternal
)
select
  (select count(*) from t)                                   as diary_tables,
  (select count(*) from t where rls)                         as rls_on,
  (select string_agg(relname, ',' order by relname) from t where not rls) as rls_off_tables,
  (select count(*) from pol)                                 as policies,
  (select md5(string_agg(concat_ws('|',tablename,policyname,permissive,roles,cmd,qual,wc), E'\n' order by tablename,policyname)) from pol) as policies_md5,
  (select count(*) from tg where grantee in ('PUBLIC','anon'))  as anon_table_grants,
  (select string_agg(tbl||':'||grantee||':'||privs, ' ; ' order by tbl, grantee) from
     (select tbl, grantee, string_agg(privilege_type, ',' order by privilege_type) privs from tg
       where grantee in ('authenticated','supabase_auth_admin') group by 1,2) z) as table_grants,
  (select md5(coalesce(string_agg(concat_ws('|',tbl,col,grantee,privilege_type), E'\n' order by tbl,col,grantee,privilege_type),'')) from cg) as column_grants_md5,
  (select count(*) from fn)                                  as functions,
  (select count(*) from fn where secdef)                     as security_definer_functions,
  (select md5(string_agg(concat_ws('|',proname,args,secdef,cfg,src), E'\n' order by proname,args)) from fn) as functions_md5,
  (select count(*) from fg where grantee in ('PUBLIC','anon')) as anon_function_grants,
  (select md5(string_agg(concat_ws('|',proname,args,grantee), E'\n' order by proname,args,grantee)) from fg) as function_grants_md5,
  (select count(*) from trg)                                 as triggers,
  (select md5(string_agg(concat_ws('|',tbl,tgname,def), E'\n' order by tbl,tgname)) from trg) as triggers_md5,
  (select count(*) from supabase_migrations.schema_migrations where name like 'diary\_%') as diary_migrations;
