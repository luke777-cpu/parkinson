# 애플워치 1분 요약 → 회원판 서버 (2026-12-25)

형이 "2번 시작하자"로 시작한 작업. 시계가 만든 1분 요약을 회원판 Supabase에 올려,
수빈이가 MCP로 복약·상태 기록과 같이 읽어 분석한다.

## 무엇이 바뀌나

| 곳 | 내용 | 파일 |
|---|---|---|
| 서버(Supabase) | 새 표 `diary_watch_minutes`(사용자·분·출처마다 한 줄, 덮어쓰기), 켜기 동의 표 `diary_watch_consent`, 함수 5개 | `supabase/migrations/20261225090000_diary_watch_minutes.sql` |
| MCP Worker | 읽기 도구 `get_watch_summary`(날짜·며칠·칸 크기, 본인 것만) | `workers/mcp/src/tools.ts` |
| 아이폰 앱 | 설정 → Apple Watch 카드: 회원판 로그인, [선택] 동의 후 켜기(기본 꺼짐), 지금 올리기, 끄기, 끄고 서버 자료 지우기 | `ios-watch-cloud.patch` (브랜치 `claude/project-thread-82lx2w`에 붙일 것) |
| 회원판 처리방침 | 선택 항목 한 단락 + 끄기·지우기 한 줄 | `tools/prod/members-privacy.html` → `easteregg/members/privacy.html` |

`diary_events`에는 섞지 않는다. 50Hz 원자료는 올리지 않는다.

## 규칙(서버가 지킴)
- 쓰기(켜기·올리기·끄기·지우기)는 회원 **직접 로그인**만. AI 전용 계정·OAuth 토큰(AI)은 불가.
- 켜기(동의 행)가 없으면 올리기 거절(`WATCH_UPLOAD_OFF`).
- 읽기: 회원 본인, 그리고 회원이 연결해 둔 AI(read 범위). 끊긴 AI는 못 읽음. 다른 회원 것은 안 보임.
- 탈퇴(`delete_my_account`) 때 `auth.users` 연쇄 삭제로 같이 지워짐.
- SECURITY DEFINER 없음.

## 시험 결과 (2026-12-25)
- pgTAP `supabase/tests/diary_watch_minutes.test.sql` 35개 통과(로컬 PostgreSQL 16).
  기존 묶음은 `diary_bridge` 5번("SECURITY DEFINER 함수 없음") 1개만 실패 — 12/11 탈퇴 함수 때부터 있던 것, 이번 작업과 무관.
- Worker `npm test` 76개 통과(새 3개), `tsc` 통과.
- 아이폰 jsdom: 새 `watch-cloud-run.js` 25개 + 기존 `run.js` 28개 + `watch-run.js` 35개 통과.
- 시험 Worker(staging) 배포·실제 서버 시험은 아직: staging도 **운영 Supabase를 같이 쓰기** 때문에 표가 먼저 있어야 한다.

## 형이 좋다고 한 뒤 순서
1. **백업** — 형 PC `backup-free.sh`(평소대로).
2. **운영 DB 마이그레이션** — Supabase SQL 편집기 또는 MCP `apply_migration`(name `diary_watch_minutes`, 이 파일 그대로).
   적용 뒤 확인: `select public.watch_upload_status();`(직접 로그인 세션에서 enabled=false), 표 2개 RLS 켜짐.
3. **시험 Worker** — `workers/mcp`에서 `npx wrangler deploy --env staging` → `get_watch_summary`가 목록에 뜨고 빈 결과+안내 메모.
4. **아이폰 빌드** — `git am docs/watch-cloud/ios-watch-cloud.patch`를 `claude/project-thread-82lx2w`에 붙여 push
   → 테스트플라이트 자동 빌드 → 형 폰에 새 빌드. 설정 → Apple Watch → 로그인 → 동의 체크 → 켜기.
5. **정식 Worker** — `npm run deploy:prod`. 수빈이(피클 포함 모든 연결 AI)에게 새 도구가 보임.
6. **회원판 처리방침** — `tools/prod/build-members.mjs`로 `easteregg/members/privacy.html` 갱신 → main 반영. 개정일 줄을 게시하는 날로 맞출 것.

순서 주의: 2번 전에 4번을 하면 켜기 버튼이 "요청이 실패했어요"로 끝난다(해는 없음).

## 용량
1명이 하루 종일 차면 하루 1,440줄. 한 줄 약 100바이트(색인 포함) → 1년 약 50MB. Supabase Free 500MB 안.
회원들이 많이 켜면 보관 기간(예: 1년)을 정해 지우는 작업을 따로 넣을 것.
