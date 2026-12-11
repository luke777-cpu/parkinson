-- diary_client_links 표 권한 바로잡기 (2026-12-11, 2단계 준비 중 발견)
-- 20261130000000_diary_members.sql은 이 표에 열 단위 권한만 주고, Supabase가 새 public 표에 붙이는
-- 기본 권한(anon·authenticated에 ALL)을 회수하지 않았다. 그 결과:
--   · anon(로그인 안 한 요청)도 표 권한(SELECT·INSERT·UPDATE·DELETE·TRUNCATE 등)을 가짐
--   · authenticated의 열 단위 제한(insert: owner_id·client_id·label / update: label·auto_write·expires_at·revoked_at)이 무의미
-- 실제 노출은 없었다: RLS 정책이 authenticated에만 있고(anon은 0행), 가드 트리거가 주인·client·범위 변경을 막는다.
-- 다른 diary_ 표와 같은 방식(전부 회수 후 필요한 것만)으로 맞춘다. 데이터는 건드리지 않는다. 다시 실행해도 같다.

revoke all on table public.diary_client_links from public, anon, authenticated;
grant select on table public.diary_client_links to authenticated;
grant insert (owner_id, client_id, label) on table public.diary_client_links to authenticated;
grant update (label, auto_write, expires_at, revoked_at) on table public.diary_client_links to authenticated;
