# 건강 앱(HealthKit) 자료 → 회원판 서버 (2026-12-31)

형이 "다 넣어줘"로 시작한 작업. 애플워치가 건강 앱에 쌓는 수면·심박·걸음·움직임 자료를
아이폰 약효일지가 읽어 회원판 Supabase에 올리고, 수빈이가 MCP로 복약·상태 기록·시계 떨림 요약과 같이 읽는다.

## 무엇이 바뀌나

| 곳 | 내용 | 파일 |
|---|---|---|
| 아이폰 앱 | 건강 앱 읽기 전용 코드(앵커로 이어 읽기, 걸음은 1분 합계), 플러그인 YKHealth, HealthKit 권한·안내 문구 | `ios/App/App/HealthReader.swift`, `YKHealthPlugin.swift`, `App.entitlements`, `Info.plist`, `MainViewController.swift` |
| 아이폰 화면 | 설정 → "회원판 · 건강 앱 자료" 카드: [선택] 동의 → 켜기(건강 앱 허락 창) → 지금 올리기·끄기·끄고 서버 자료 지우기. 로그인은 위 시계 자료 카드와 같이 씀 | `www/health-cloud.js`, `www/index.html`, `www/watch-cloud.js`(로그인 함수 내보내기), `www/privacy.html` |
| 빌드 | 작업 브랜치는 빌드만, `[export-check]`면 서명한 ipa로 권한 확인(올리지 않음). 아카이브에 HealthKit 권한을 임시 서명으로 넣음. 올리기·확인 때 번들 ID에 HealthKit 기능 켬 | `.github/workflows/ios-testflight.yml`, `ios/ci/asc_prepare.py` |
| 서버(Supabase) | 새 표 `diary_health_samples`(종류·시작·라벨마다 한 줄, 덮어쓰기), 동의 표 `diary_health_consent`, 함수 5개 + 검사 함수 | `server-health.patch` 안 `supabase/migrations/20261231000000_diary_health_samples.sql` |
| MCP Worker | 읽기 도구 `get_health_summary`(날짜·며칠·칸 크기·종류) | `server-health.patch` 안 `workers/mcp/src/health.ts`, `tools.ts` |
| 회원판 처리방침 | 선택 항목 한 단락 + 끄기·지우기 한 줄 | `server-health.patch` 안 `tools/prod/members-privacy.html` |

`server-health.patch`는 서버 브랜치 `claude/project-thread-vblu3m` 위에 붙이는 커밋 하나(`git am`).
이 작업 브랜치(`claude/project-thread-uxmime`)는 아이폰 브랜치 `claude/project-thread-82lx2w` 위에 있다.

## 올리는 종류

| kind | 내용 | 값 |
|---|---|---|
| sleep | 수면 구간, label = in_bed·asleep·awake·core·deep·rem | 분 |
| hr / hr_rest / hrv | 심박 / 안정 시 심박 / 심박변이 SDNN | bpm / bpm / ms |
| steps | 걸음 수 1분 합(아이폰·시계 겹침은 건강 앱이 정리) | 걸음 |
| walk_speed / step_len / walk_asym / double_support | 걷는 속도 / 보폭 / 비대칭 / 두 발 지지 | m/s / cm / % / % |
| stand | 서 있던 시간 | 분 |
| workout | 운동 기록, label = walking·dance … | 분 |

각 줄에 시작·끝 시각과 측정 기기 종류(watch·phone·other·mix). 건강 앱의 다른 자료(체중·혈압·약 등)는 읽지 않는다.

## 규칙(서버가 지킴) — 시계 요약과 같은 방식
- 쓰기는 회원 **직접 로그인**만. AI 전용 계정·OAuth 토큰은 불가. 동의 행이 없으면 `HEALTH_UPLOAD_OFF`.
- 시계 요약 동의와 **따로**. 하나 켰다고 다른 것이 올라가지 않음.
- 읽기: 회원 본인과 회원이 연결한 AI(read). 끊긴 AI는 못 읽음. 탈퇴하면 연쇄 삭제. SECURITY DEFINER 없음.
- 한 번에 2000개까지, 범위·라벨이 틀린 항목은 건너뜀, 10분 넘는 미래 시각 거절.

## 시험 결과 (2026-12-31)
- pgTAP 새 `diary_health_samples.test.sql` 39개 통과(로컬 PostgreSQL 16 + auth 스텁). 기존 묶음은 예전과 같음(`diary_bridge` 5번 1개만 실패, 12/11부터 있던 것).
- MCP 요약 함수(`health.ts`): tsc 통과, 표본 자료로 밤·날짜 요약 확인. Worker 전체 `npm test`·`tsc`는 이 환경에 패키지를 안 깔아서 못 돌림 → 미니PC에서 배포 전에 돌릴 것(새 시험 2개 들어 있음).
- 아이폰 jsdom: 새 `health-cloud-run.js` 35개 + 기존 28·28·35개 통과.
- Swift는 여기서 컴파일 못 함 → GitHub Actions 빌드(업로드 없음)로 확인: run 52858200595 ARCHIVE SUCCEEDED, 아카이브 앱에 `com.apple.developer.healthkit` 들어감.

## 형이 "반영해" 한 뒤 순서
1. **백업** — 미니PC `backup-free.sh`(평소대로).
2. **운영 DB 마이그레이션** — MCP `apply_migration`(name `diary_health_samples`, 파일 그대로). 확인: 표 2개 RLS, 함수 definer 없음, 가짜 계정 트랜잭션 시험 후 롤백.
3. **시험 Worker** — 미니PC 저장소(vblu3m)에 `git am server-health.patch` → `workers/mcp`에서 `npm test` → `npx wrangler deploy --env staging` → 도구 목록에 `get_health_summary`.
4. **아이폰 빌드** — 이 브랜치 커밋을 `claude/project-thread-82lx2w`에 붙여 push → 테스트플라이트 자동 빌드(처음 올릴 때 번들 ID에 HealthKit 기능이 켜짐).
   형: 아이폰 업데이트 → 설정 → 회원판 · 건강 앱 자료 → 동의 체크 → 켜기 → 건강 앱 허락 창에서 "모두 켜기" → 허용.
5. **정식 Worker** — `npm run deploy:prod`.
6. **회원판 처리방침** — `build-members.mjs`로 `easteregg/members/privacy.html` 갱신 → main. 개정일을 게시하는 날로.

순서 주의: 2번 전에 4번을 하면 켜기 버튼이 실패로 끝난다(해는 없음).

## 용량
심박 하루 약 200~1,500줄(운동 중 촘촘), 걸음 1분 칸 하루 수백 줄, 수면 하루 수십 줄. 한 줄 약 120바이트 → 1명 1년 약 50~80MB.
시계 요약(약 50MB/년)과 합쳐 Free 500MB 안이지만, 회원이 늘면 보관 기간을 정해 지우는 작업을 따로 넣을 것.

## 알아 둘 것
- 건강 앱은 앱이 **켜져 있을 때**만 읽는다(백그라운드 전달은 안 씀). 며칠 안 열어도 다음에 열면 밀린 것부터 이어서 올라감.
- 건강 앱은 무엇을 허락했는지 앱에 알려 주지 않는다. 허락 안 한 종류는 그냥 비어서 올라감.
- 아이폰이 잠겨 있으면 건강 앱 자료를 못 읽는다(앱을 연 상태라 보통 문제없음).

## 반영 기록 (2026-12-31, 형 "반영해")
- 백업: 미니PC `yakhyo-20261231-0840`, 체크섬 OK.
- 운영 DB: `apply_migration diary_health_samples` 성공. RLS 2표, 정책 12, definer 0, anon 실행 불가. 가짜 계정 시험(켜기 전 막힘·올리기 3/4·읽기·상태·끄고 지우기) 후 롤백, 흔적 0. 기존 기록 그대로.
- 아이폰: 이 브랜치를 `claude/project-thread-82lx2w`에 붙여 push → 테스트플라이트 빌드.

---

# 수면 → 일지 · 곡선 아래 건강 앱 층 (2026-12-31, 형 "셋 다 해")

## 1. 수면을 일지에 자동 기록 (서버가 씀)
- **누가·언제**: 아이폰 앱이 건강 앱 자료를 올린 직후(앱 열 때·켜져 있는 동안 15분마다·"지금 올리기") 회원 본인 직접 로그인 세션으로 `health_sleep_to_diary(p_days=3, p_tz)`를 부른다. 판단은 모두 서버가 한다.
- **무엇을**: 깬 날짜마다 밤잠 하나(3시간 넘게 비면 다른 밤, 시계 단계가 있으면 시계 것만, 잔 시간 3시간 이상, 15시 전에 깬 가장 긴 것, 깬 지 30분 지난 것).
  잠든 시각 → `life {kind:sleep, phase:start}`, 깬 시각 → `life {kind:sleep, phase:end, duration_min: 잔 시간}`. 출처 `health_auto`.
- **중복 방지**: `legacy_id = hk-sleep-YYYYMMDD-start|end`(회원마다 하나뿐). 다시 불러도 그대로, 늦게 올라온 구간으로 시각이 바뀌면 지우고 새로 씀.
- **형 기록이 먼저**: 같은 밤(잠든 기록은 잠든 시각 4시간 전~깬 시각, 깬 기록은 잠든 시각~깬 시각 4시간 뒤)에 형이나 형의 AI가 적은 잠든·깬 기록이 있으면 그쪽은 안 쓰고, 써 둔 자동 기록은 지운다. 낮잠(nap)은 건드리지 않는다.
- **켜기·취소**: 설정 → 회원판 · 건강 앱 자료 → "수면을 일지에 자동 기록" 토글(기본 꺼짐). 켜면 지난 2주(14일)를 한 번 맞춘다. 끌 때 자동 기록을 지울지 고른다. "끄고 서버 자료 지우기"도 자동 수면 기록을 같이 지운다. 탈퇴하면 연쇄 삭제.
- **막는 것**: AI 전용 계정·OAuth 토큰은 켜기·쓰기·지우기 불가. 표에 health_auto를 직접 넣거나 지울 수 없고(함수 안에서만), SECURITY DEFINER 없음.
- 운영 자료로 미리 돌려 본 결과(읽기만): 12/25~12/31 밤 7개 모두 잡힘. 12/31은 형이 적은 07:03 깸 기록이 있어 잠든 00:17만 들어감.

## 2. 곡선 아래 건강 앱 층 (`www/health-layer.js`)
곡선 탭 약효 곡선 바로 밑에 같은 시간축(05시~다음 날 02시)으로 걸음 15분 막대·운동 기록 띠·잠 띠, 위에 한 줄 요약(그날 걸음, 지난밤 잠든~깬 시각·잔 시간, 운동). 서버 `get_health_samples`를 읽기만(5분 캐시, 지난 날짜 30분). 로그인 안 했으면·안드로이드·웹이면 안 보임. 빈 칸은 0이 아니라 자료 없음.
곡선 날짜 목록은 아이폰 앱 안 기록이 있는 날짜만 나온다(예전 그대로).

## 시험
- 서버 pgTAP `diary_health_sleep_diary.test.sql` 34개 통과(로컬 PostgreSQL 16 + auth 스텁). 기존 묶음 그대로(`diary_bridge` 5번 1개만 실패, 예전부터).
- 앱 `ios/test/health-sleep-layer-run.js` 30개 통과(패키지 없는 작은 가짜 DOM). GitHub 빌드에도 이 시험 단계를 넣음.
- 기존 jsdom 시험(health-cloud-run.js 등)은 이 환경에 jsdom이 없어 못 돌림 → 미니PC에서.

## 형이 "반영해" 한 뒤 순서
1. 백업(미니PC `backup-free.sh`).
2. 운영 DB: `apply_migration` name `diary_health_sleep_diary`, 파일 `server-sleep-diary.patch` 안 `supabase/migrations/20261231120000_diary_health_sleep_diary.sql`. 확인: 제약 3개·정책 1개·definer 0·가짜 계정 시험 롤백.
3. 미니PC 저장소(ea1d567 위)에 `git am server-sleep-diary.patch` → `workers/mcp` `npm test` → staging → prod(설명 한 문장만 바뀜, 급하지 않음).
4. 아이폰: 이 브랜치 커밋을 `claude/project-thread-82lx2w`에 붙여 push → 테스트플라이트.
5. 형: 아이폰 업데이트 → 설정 → 회원판 · 건강 앱 자료 → "수면을 일지에 자동 기록" 켜기.
6. 밤 보고서: 프로젝트 파일 `yakhyo-report/next/README.md` 순서.
순서 주의: 2번 전에 4번이면 토글 켜기가 실패로 끝남(해는 없음, 올리기는 그대로).
