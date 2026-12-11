-- 운영 서버로 형 기록 넣기 — 형 승인 후에만 실행. 한 트랜잭션: 하나라도 어긋나면 전부 되돌림(RAISE).
-- 바꿀 곳: NEW_OWNER(운영 서버의 형 uuid), EXPECTED(31번 결과의 records), DATA(31번 결과의 data JSON).
-- 같은 id는 건너뛰므로(on conflict do nothing) 다시 실행해도 두 번 들어가지 않는다.
-- 확정 기록 트리거는 created_at을 지금으로, input_hash를 다시 계산한다 → 해시는 원본과 같은지 검사하고,
-- created_at은 넣은 뒤 원본 값으로 되돌린다(24시간 취소 창이 이전 시각 때문에 다시 열리지 않게).
-- 요청 이력(diary_pending_events)·가져오기 추적·AI 연결은 옮기지 않는다(운영에서는 회원 본인 계정으로 새로 연결).
do $imp$
declare
  new_owner constant uuid := '00000000-0000-0000-0000-000000000000';   -- NEW_OWNER
  expected  constant int  := -1;                                       -- EXPECTED
  data      constant jsonb := $json$[]$json$::jsonb;                   -- DATA (JSON 배열을 $json$ 사이에)
  n_in int; n_new int; n_hash_bad int; n_time_bad int; n_total int;
begin
  if new_owner = '00000000-0000-0000-0000-000000000000' or expected < 0 then
    raise exception 'IMPORT_NOT_CONFIGURED: NEW_OWNER·EXPECTED·DATA를 채우세요';
  end if;
  if not exists (select 1 from auth.users where id = new_owner) then
    raise exception 'IMPORT_OWNER_MISSING: 운영 서버에 그 계정이 없음';
  end if;
  if exists (select 1 from public.diary_agent_links where agent_id = new_owner) then
    raise exception 'IMPORT_OWNER_IS_AGENT: AI 전용 계정에는 넣을 수 없음';
  end if;
  n_in := jsonb_array_length(data);
  if n_in <> expected then
    raise exception 'IMPORT_COUNT_MISMATCH: 데이터 % 건, 기대 % 건', n_in, expected;
  end if;

  create temp table imp on commit drop as
    select * from jsonb_to_recordset(data) as x(id uuid, kind text, occurred_at timestamptz, source_tz text,
      payload jsonb, source text, legacy_id text, input_hash text, created_at timestamptz);
  if exists (select 1 from imp i join public.diary_events d on d.id = i.id where d.user_id <> new_owner) then
    raise exception 'IMPORT_ID_TAKEN: 같은 id가 다른 회원 기록에 있음';
  end if;

  perform set_config('diary.decision', 'on', true);   -- agent_request 출처 허용(이 트랜잭션 안에서만)
  perform set_config('diary.auto', 'on', true);       -- agent_auto 출처 허용(이 트랜잭션 안에서만)
  insert into public.diary_events (id, user_id, kind, occurred_at, source_tz, payload, source, legacy_id)
  select i.id, new_owner, i.kind, i.occurred_at, i.source_tz, i.payload, i.source, i.legacy_id
    from imp i order by i.created_at, i.id
  on conflict (id) do nothing;
  get diagnostics n_new = row_count;
  perform set_config('diary.decision', 'off', true);
  perform set_config('diary.auto', 'off', true);

  update public.diary_events d set created_at = i.created_at
    from imp i where d.id = i.id and d.user_id = new_owner and d.created_at <> i.created_at;

  select count(*) filter (where d.input_hash <> i.input_hash),
         count(*) filter (where d.created_at <> i.created_at
                             or d.occurred_at <> i.occurred_at or d.payload <> i.payload or d.kind <> i.kind
                             or d.source <> i.source or d.source_tz <> i.source_tz
                             or d.legacy_id is distinct from i.legacy_id),
         count(d.id)
    into n_hash_bad, n_time_bad, n_total
    from imp i left join public.diary_events d on d.id = i.id and d.user_id = new_owner;
  if n_total <> n_in or n_hash_bad <> 0 or n_time_bad <> 0 then
    raise exception 'IMPORT_VERIFY_FAILED: 있음 %/%, 해시 다름 %, 내용 다름 % — 전부 되돌림', n_total, n_in, n_hash_bad, n_time_bad;
  end if;
  raise notice 'IMPORT_OK: 새로 넣음 %, 이미 있음 %, 대조 % 건 일치', n_new, n_in - n_new, n_total;
end
$imp$;
