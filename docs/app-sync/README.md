# 앱 기록 ↔ 회원판 일지 맞추기 (2027-01-01)

형 요청("만들어 줘"): 아이폰·아이패드 앱에서 직접 누른 약·상태·생활 기록도 회원판 서버에 올라가, 두 기기와 AI가 같은 기록을 보게.

## 무엇이 바뀌나

| 곳 | 내용 | 파일 |
|---|---|---|
| 앱 화면 | 설정 → "회원판 · 앱 기록 맞추기" 카드(로그인은 위 시계 자료 카드). 켤 때 "겹치면 하나만 두기"·"지난 기록도 올리기" 고름 → 지금 맞추기·끄기·끄고 올린 앱 기록 지우기 | `www/app-sync.js`, `www/index.html`(카드·script), `www/watch-cloud.js`(로그인 바뀌면 카드 다시 그림), `www/privacy.html` |
| 서버(Supabase) | diary_events 새 출처 `app_sync`(legacy_id = 앱 기록 id). 표 `diary_app_sync`(켜기·겹침 규칙)·`diary_app_sync_links`(겹쳐서 연결)·`diary_app_sync_tombstones`(지운 id). 함수 `app_sync_set`·`app_sync_status`·`app_sync_push`·`app_sync_pull` | `server-app-sync.patch` 안 `supabase/migrations/20270101120000_diary_app_sync.sql` |
| MCP Worker | `get_daily_log` 설명에 app_sync 한 문장(새로 더하기 전 겹침 확인) | 같은 패치 `workers/mcp/src/tools.ts` |
| 회원판 처리방침 | 수집 항목 한 구절 | 같은 패치 `tools/prod/members-privacy.html` |

`server-app-sync.patch`는 서버 저장소(vblu3m + 건강 앱 두 패치 + 비서 명령 패치 위, 운영 마이그레이션 11개와 같은 상태) 위에 붙이는 커밋 하나(`git am`).

## 동작
- **올리기**: 기록을 저장하면 20초 뒤, 앱을 열 때, 켜져 있는 동안 10분마다, "지금 맞추기". 앱 안 원장(id → 내용 해시)과 비교해 바뀐 것만 보낸다. 고치면 서버 줄을 바꾸고, 지우면 서버 줄을 지운다.
- **보내는 것**: 복약(약 이름·용량), 상태(상태·출력·추세·보행·이상운동증·증상), 생활(종류·단계·끼니·양·선택 항목·운동 종류·세기·시간·배변·몸 증상). 메모·직접 쓴 증상·운동 이름(기타)·임시 메모·약 목록·설정은 안 보낸다. 규칙은 회원판 cloud-bridge.js convertEvent와 같다.
- **겹침(기본 하나만)**: 서버에 같은 약(공백 무시)·같은 상태·같은 생활 종류/단계/끼니 기록이 10분 안에 먼저 있으면 앱 기록은 안 올리고 그 줄에 연결만. 한 서버 줄에는 앱 기록 하나만 연결(같은 약 두 번은 둘 다 남음). 연결된 AI 줄이 취소되면 앱 기록이 대신 올라간다. "둘 다 두기"면 겹쳐도 올린다.
- **내려받기**: 최근 90일. 다른 기기에서 누른 앱 기록은 같은 id로(고치면 다시 맞춰짐), AI·건강 앱 수면 기록은 `cloud-<서버 id>`로 넣는다. 서버에서 취소된 AI 기록은 기기에서도 빠진다. 기기에서 지운 AI 기록은 다시 안 내려받지만 서버엔 남는다(회원판 화면에서 취소).
- **다른 기기에서 지운 것**: 지운 id를 서버가 기억(180일) → 다른 기기가 같은 기록을 다시 올려도 되살아나지 않고, 그 기기에서도 지워진다.
- **켤 때 "새 기록만"**: 지금 기기에 있는 기록은 원장에 '지난 기록'으로 표시해 올리지 않는다.
- **막는 것**: 쓰기(켜기·올리기·지우기)는 회원 직접 로그인만. AI 전용 계정·OAuth 토큰은 불가. app_sync 줄은 함수 안에서만 넣고 지움. 다른 출처 줄은 안 건드림. 읽기는 회원 본인과 연결 AI(read). SECURITY DEFINER 없음. 탈퇴하면 연쇄 삭제.

## 시험 (2027-01-01)
- 서버: `supabase/tests/diary_app_sync.local-test.sql`(패치 안) — 로컬 PostgreSQL 16 + auth 스텁, 운영과 같은 마이그레이션 12개 위에서 57개 통과(꺼짐 막힘·AI/OAuth 막힘·올리기·같음·고치기·겹침·연결 풀기·지운 id·다른 회원 격리·keep_both·미래 시각·끄고 지우기·탈퇴 연쇄·definer 0·RLS).
- 앱 끝에서 끝까지: `ios/test/app-sync-run.js` — 아이폰·아이패드 두 기기 흉내 + 진짜 로컬 DB. 29개 통과(겹침 연결, 메모 안 감, 패드가 폰 기록·AI 기록 한 번씩 받음, 고치기·새 기록·지우기 양쪽 반영, AI 취소 반영, 지운 AI 기록 안 되살아남, 반복해도 줄 수 그대로, 끄고 지우기, 안드로이드 무동작).
- 기존 `health-sleep-layer-run.js` 41/41, `assist-run.js` 23/23 그대로. jsdom 시험은 이 환경에 jsdom이 없어 못 돌림.
- Swift 변경 없음(웹 파일만).

## 형이 "반영해" 한 뒤 순서
1. 백업 — 미니PC `backup-free.sh` → `yakhyo-YYYYMMDD-HHMM`, 체크섬.
2. 운영 DB — `apply_migration` name `diary_app_sync`, 파일 그대로. 확인: 새 표 3개 RLS, 정책, definer 0, anon 실행 불가, 가짜 계정 트랜잭션 시험 후 롤백, 기존 기록 수 그대로.
3. 미니PC 저장소에 `git am server-app-sync.patch` → `workers/mcp` `npm test` → staging → prod(설명 한 문장만 바뀜, 급하지 않음).
4. 아이폰 — 이 브랜치 커밋을 `claude/project-thread-82lx2w`에 붙여 push → 테스트플라이트.
5. 형: 아이폰·아이패드 업데이트 → 설정 → 회원판 · 시계 자료에서 로그인(아이패드도) → 회원판 · 앱 기록 맞추기 → 고르고 켜기.
6. 회원판 처리방침 — `build-members.mjs`로 `easteregg/members/privacy.html` 갱신 → main.
순서 주의: 2번 전에 4번이면 켜기가 실패로 끝난다(해는 없음).
