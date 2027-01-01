# 비서 명령(시험): 클라우드 MCP → 아이폰·아이패드 앱 (2027-01-01)

형이 "그것부터 만들어보자"로 시작한 작업. AI(수빈이·피클 등 형이 연결한 AI)가 약효일지 MCP에 명령을 적어 두면,
형 아이폰·아이패드의 약효일지 앱이 열려 있을 때 가져가 실행하고 결과를 적는다. 서버가 기기를 직접 움직이지 않는다.

## 명령 종류 (이 넷뿐, 서버 표 제약으로 막음)

| kind | 하는 일 | 인자 | 결과 |
|---|---|---|---|
| `notify` | 알림 띄우기 | `body`(300자, 줄바꿈 가능), `title`(60자, 선택) | `{shown:true}` |
| `run_shortcut` | 형이 허락 목록에 적은 단축어 실행(단축어 앱으로 잠깐 넘어갔다 돌아옴) | `name`(허락 목록과 글자까지 같게), `input`(500자, 선택) | `{ran:true, output?}` 단축어가 돌려준 글 |
| `health_refresh` | 건강 앱 자료 지금 회원판에 올리기 | 없음 | `{sent, saved}` |
| `device_status` | 배터리·충전·저전력·앱 판·건강/시계 올리기 켜짐 | 없음 | `{battery, battery_state, …}` |

메시지 보내기·전화·결제·임의 코드 실행은 없다. 단축어가 실제로 하는 일은 형이 단축어 앱에서 만든 그대로이므로,
**메시지 보내기·전화·결제 단축어는 허락 목록에 넣지 않는다**(카드에 안내 문구).

## 언제 실행되나 (애플 제한)

- 앱이 화면에 있을 때: 30초마다 확인. 카드의 **"화면 켜 두고 바로 받기"**를 켜면 화면 자동 잠금을 끄고 8초마다 확인
  → 아이패드를 충전기에 꽂아 두고 앱을 켜 두면 거의 바로 받는다.
- 앱을 열 때 바로 한 번.
- 앱이 닫혀 있으면 못 받는다. 명령은 기한(기본 60분, 최대 24시간) 동안 기다렸다가 다음에 열 때 실행, 지나면 만료.
- 나중 단계(아직 안 함): 푸시 알림(APNs)으로 "명령 왔어요" 알림을 띄우면 앱을 안 열어 둬도 형이 눌러서 바로 실행할 수 있다.
  필요한 것: 애플 개발자 사이트에서 APNs 키(.p8) 만들기, 번들 ID에 Push Notifications 기능, Worker에 비밀값(APNs 키) 넣기.
  지금 Worker는 비밀값이 없는 구조라 따로 정해야 한다.

## 규칙 (서버가 지킴)

- 기본 꺼짐. 형이 앱 설정 → "비서 명령 (시험)"에서 [선택] 동의 후 켜야 명령을 만들 수 있다(`ASSIST_OFF`).
- 명령 만들기: 회원이 연결한 AI(`request_write` 범위, 살아 있는 연결) 또는 회원 본인(앱의 "시험 알림").
- AI는 자기가 만든 **대기 중** 명령만 취소할 수 있다. 결과를 바꾸거나, 가져가기·결과 적기는 못 한다.
- 가져가기·결과 적기·설정·기기 등록: 회원 **직접 로그인** 세션(앱)만. OAuth 토큰·AI 전용 계정 불가.
- 읽기: 회원 본인과 회원이 연결한 AI. 다른 회원은 아무것도 못 본다. 끊긴 AI는 못 읽는다.
- 허락 목록에서 뺀 단축어·종류의 대기 명령은 저장할 때 바로 취소.
- 한도: 대기 20개, 최근 1시간 60개. 가져간 뒤 15분 결과가 없으면 `NO_RESULT`로 실패. 끝난 명령은 30일 뒤 삭제.
- 모든 검사는 트리거 — Data API로 표에 바로 넣어도 같은 규칙. SECURITY DEFINER 없음. 탈퇴 때 연쇄 삭제.

## MCP 도구 (Worker)

| 도구 | 범위 | 내용 |
|---|---|---|
| `get_device_assist_status` | read | 켜짐, 허락 종류, 단축어 이름, 기기(이름·종류·화면 켜 둠·최근 2분 안 접속=online) |
| `send_device_command` | request_write | 명령 넣기(`request_id`로 재시도 안전), 켜진 기기 있으면 `reach: soon` |
| `get_device_commands` | read | 명령 상태·결과(한 개 또는 최근 20개까지) |
| `cancel_device_command` | request_write | 이 AI가 보낸 대기 중 명령 취소 |

## 바뀌는 곳

| 곳 | 파일 |
|---|---|
| 서버(Supabase) | `server-assist.patch` 안 `supabase/migrations/20270101000000_diary_assist_commands.sql`(표 3개·트리거·함수 7개), `supabase/tests/diary_assist_commands.test.sql`(pgTAP 60) |
| MCP Worker | `server-assist.patch` 안 `workers/mcp/src/assist.ts`(새 도구 4개), `tools.ts`(등록·안내 한 줄), `supabase.ts`(DB 오류 코드 전달), `test/worker.test.ts`(시험 8개 + 도구 목록) |
| 아이폰 앱(네이티브) | `ios/App/App/YKAssistPlugin.swift`(기기 정보·화면 켜 두기·단축어 실행·돌아온 결과), `MainViewController.swift`(등록), `Info.plist`(주소 `yakhyoassist://`), `project.pbxproj` |
| 아이폰 앱(화면) | `www/assist.js`(설정 카드·가져오기·실행·결과 적기), `www/index.html`(카드 자리·스크립트), `ios/test/assist-run.js`(시험 23) |
| 빌드 | `.github/workflows/ios-testflight.yml`에 이 브랜치(빌드만) 추가 |

`server-assist.patch`는 서버 브랜치 `claude/project-thread-vblu3m` + `docs/health-cloud/server-health.patch` + `server-sleep-diary.patch`
위에 붙이는 커밋 하나(`git am`). 미니PC 저장소는 이미 그 두 패치가 붙어 있다(0fd48a7).

아이패드: 지금 앱은 아이폰 전용(TARGETED_DEVICE_FAMILY=1)이라 아이패드에서는 아이폰 화면 크기로 돈다. 테스트플라이트로 아이패드에도 깔 수 있다.

## 시험 결과 (2027-01-01, 이 환경)

- pgTAP 새 `diary_assist_commands.test.sql` 60개 통과(로컬 PostgreSQL 16 + auth 스텁). 기존 묶음은 예전과 같음(`diary_bridge` 5번 1개만 실패, 12/11부터).
- Worker `assist.ts`: tsc 통과(SDK 타입만 작은 대역으로), 순수 함수 시험 통과. Worker 전체 `npm test`는 패키지를 안 깔아서 못 돌림 → 미니PC에서.
- 아이폰 화면 `assist-run.js` 23개 통과(패키지 없이).
- Swift: GitHub Actions 빌드만 run 53085705529(실행 22) ARCHIVE SUCCEEDED, 업로드 없음. 첫 시도는 애플 API 읽기 시간 초과(러너 문제) → 실패 잡 다시 실행으로 통과.

## 형이 "반영해" 한 뒤 순서

1. **백업** — 미니PC `backup-free.sh`.
2. **운영 DB 마이그레이션** — MCP `apply_migration`(name `diary_assist_commands`, 파일 그대로). 확인: 표 3개 RLS, definer 0, anon 불가, 가짜 계정 트랜잭션 시험 후 롤백.
3. **시험 Worker** — 미니PC 저장소에 `git am server-assist.patch` → `workers/mcp`에서 `npm test` → `npx wrangler deploy --env staging` → 도구 목록에 새 도구 4개.
4. **아이폰 빌드** — 이 브랜치 커밋을 `claude/project-thread-82lx2w`에 붙여 push(커밋 메시지에 `[build-only]` 없이) → 테스트플라이트.
5. **정식 Worker** — `npm run deploy:prod`.
6. **형** (반영 01-01: 백업 yakhyo-20270101-1310, 시험 Worker 10805a99, 정식 5cfb021a, 이전 e616494c, TestFlight 빌드 23) — 아이폰·아이패드 업데이트 → 설정 → 회원판 로그인(시계 자료 칸) → "비서 명령 (시험)" → 허락 종류·단축어 적기 → 동의 → 켜기 → "시험 알림 보내기".
   아이패드는 "화면 켜 두고 바로 받기" 켜고 충전기에.
7. 회원판 처리방침에 한 단락(선택 항목)은 게시 전 형 결정.

순서 주의: 2번 전에 4번을 하면 켜기 버튼이 실패로 끝난다(해는 없음).
