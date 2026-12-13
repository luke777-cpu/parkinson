# 2단계 운영 서버 분리 — 절차서 (2026-12-11 준비)

시행계획서 2단계("운영 서버 분리")를 그대로 따라 할 수 있게 순서·담당·확인 방법을 적은 문서다.
**운영 Supabase는 아직 없다.** 돈이 드는 단계(조직·프로젝트 생성), 운영 Worker 배포, 회원판 게시, 실제 기록 이전은
각각 형 승인 뒤에만 한다. 시험 서버(yakhyo-mcp-staging)의 실제 기록은 읽기만 한다.

| 준비물 | 경로 | 시험 |
|---|---|---|
| 권한 보완 마이그레이션(6번째) | `supabase/migrations/20261211000000_diary_client_links_grants.sql` | 로컬 pgTAP 16건(`supabase/tests/diary_grants.test.sql`), 보완 전에는 5건 실패하는 것 확인 |
| 스키마·권한 지문 | `tools/prod/10-schema-fingerprint.sql` | 로컬(6개 적용)과 시험 서버 비교 — 아래 3절 |
| 기록 지문·내보내기·넣기 | `tools/prod/30-records-fingerprint.sql`, `31-export-staging.sql`, `32-import-prod.sql`, `fill.py` | 로컬 리허설 `test-migration-local.sh` 통과(아래 6절) |
| 운영 Worker 설정 | `workers/mcp/wrangler.toml` `[env.production]` + `tools/prod/check-worker-config.mjs` | 자리값 상태에서 점검이 멈추는 것, 가짜 운영값으로 `--dry-run` 빌드 성공 확인. Worker 시험 61건 통과 |
| 회원판 묶음 | `tools/prod/build-members.mjs` (+ `prod-guard.mjs`) | 시험 서버 값을 넣으면 멈춤. 결과물이 시험판(easteregg/cloud-test) 방식과 같은지 diff 확인 |

## 0. 형 결정(2026-12-11): 운영은 일단 무료로, 필요하면 그때 유료

무료 요금제 사실(공식 문서): 무료 프로젝트는 형이 소유자·관리자인 **모든 조직을 합쳐 2개**까지(멈춘 프로젝트는 안 셈).
지금 가족 사이트와 시험 서버로 2개가 다 차 있다 → 새 조직을 만들어도 무료 프로젝트를 하나 더 켤 수 없다.
또 무료는 **자동 백업을 쓸 수 없고**(직접 `db dump` 권장), **1주일 동안 활동이 적으면 멈출 수 있다**(1주 전 경고 메일, 90일 안에 대시보드에서 재개).

선택지:
- **(가) 시험 서버를 그대로 운영으로 쓰기 — 권함.** 2026-12-11 읽기 점검: 계정 5개 = 형 본인 1 + 형의 AI 전용 계정 4, 가상 계정 0, 형 외 기록 0, 초대 1, DB 13MB.
  기록 이전이 필요 없고 비용 0. 할 일: 6번째 마이그레이션 적용(데이터 안 건드림), 4절 Auth 설정 점검(유출 비밀번호 차단은 무료라 제외), 이름을 `yakhyo-prod`로 바꾸기(선택, 주소는 그대로).
  이후 새 기능 시험은 로컬 DB(`tools/local-stack`)에서만 하고 운영엔 통과한 마이그레이션만 적용. 피클 연결도 그대로라 끊김 없음.
  바꿀 것: `tools/prod/prod-guard.mjs`가 지금은 시험 서버 주소를 막도록 돼 있음 → (가)로 정하면 허용 목록으로 바꾼다.
- (나) 가족 사이트를 멈추고 그 자리에 운영 프로젝트를 새로 만들기 → 가족 사이트가 꺼지므로 권하지 않음.
- (다) 유료로 새 조직(1절, 월 약 25달러) — 형이 필요하다고 할 때.

**형 선택(2026-12-11 20:50 KST): (가) 시험 서버로 운영.** 실행 기록:
- 적용 전 지문(형 기록, 2026-12-11 11:52 UTC까지): 407건(바로 358·승인 48·앱 1), content_md5 `86bae1ab1e241fc063b4f56028f6ea33`, 살아 있는 AI 연결 4, 요청 이력 408, client 연결 0.
- 6번째 마이그레이션 `diary_client_links_grants` 적용(권한만, 데이터 무관). 되돌리기: `grant all on table public.diary_client_links to anon, authenticated;`
- 적용 뒤 스키마 지문이 3절 기대값과 전부 같음(마이그레이션 6), 형 기록 407건·content_md5 그대로, AI 연결 4 그대로. 보안 경고는 유출 비밀번호 차단 1건(무료라 해소 불가)뿐.
- `prod-guard.mjs`를 허용 목록(이 프로젝트만 운영)으로 바꿈, 운영 Worker 값 채움(배포는 안 함). 지금 피클이 쓰는 Worker(`yakhyo-mcp-staging`)는 그대로 둔다.
- 남은 형 일: ① 형 PC에서 첫 전체 백업(`backup-free.sh`) ② 대시보드에서 프로젝트 이름 `yakhyo-prod`로 바꾸기(선택) ③ 4절 Auth 설정 확인(특히 Before User Created 훅) — 회원 초대 전까지.
- 참고: AI 전용 계정 연결 4개는 2026-12-22에 만료 예정 — 그 전에 다시 연결할지 확인.

무료 운영 대비:
- **수동 백업(주 1회, 형 PC)**: `tools/prod/backup-free.sh`. 연결 문자열은 대시보드 Connect에서 복사해 형 PC 환경변수로만(채팅에 붙이지 않기). 결과는 저장소 밖에 4주치 보관.
  복원 연습(월 1회): 로컬 DB에 덤프를 넣고 `10-schema-fingerprint.sql`·`30-records-fingerprint.sql` 값이 운영과 같은지 대조.
- **멈춤 대비**: 피클이 매일 기록하면 활동은 충분하다. 매주 로그 점검 때 최근 7일 요청 수를 확인하고, Supabase의 멈춤 경고 메일이 오면 대시보드를 열거나 앱을 한 번 쓰면 됨. 멈췄다면 90일 안에 *Resume project*(데이터 그대로). 그동안 AI 기록은 실패하므로 앱에 직접 기록.
- 무료 한도: DB 500MB(지금 13MB), 월 이용자 5만, 전송량 5GB — 가족 몇 분 규모면 충분. 한도 근처면 그때 유료 검토.

## 1. 비용과 조직 — 유료로 바꿀 때는 새 조직을 권함

Supabase Pro는 **조직 단위** 요금제다. 지금 조직(luke777-cpu's Org)에는 가족 사이트 프로젝트와 시험 서버가 무료로 있다.
이 조직을 Pro로 올리면 두 프로젝트도 각각 컴퓨트 요금(Micro 약 월 10달러)이 붙어 **월 약 45달러**가 된다
(Pro 25 + 프로젝트 3개 × 10 − 컴퓨트 크레딧 10).

권하는 방법: **운영 전용 조직을 새로 만들어 그 조직만 Pro**로 둔다.
- 월 25달러(Pro) + 운영 프로젝트 Micro 컴퓨트 약 10달러 − 포함 크레딧 10달러 = **약 월 25달러**
- 시험 서버·가족 사이트는 지금 무료 조직에 그대로
- 지출 한도(Spend Cap)는 켜 둔다(기본값). 컴퓨트 시간은 지출 한도 대상이 아니므로 프로젝트를 더 만들지 않는다.
- 월 1회 복원 연습(5절)은 잠깐 생기는 복제 프로젝트 때문에 회당 몇 센트(시간당 약 0.0134달러, 1시간 단위 과금)가 더 든다.

## 2. 순서와 담당

| # | 할 일 | 담당 | 확인 |
|---|---|---|---|
| 2-1 | 새 조직 만들기(이름 예: `yakhyo-prod`), Pro 선택, 결제 카드 입력 | **형**(결제 화면) | 조직 결제 화면에 Pro |
| 2-2 | 그 조직에 프로젝트 만들기: 이름 `yakhyo-prod`, 지역 **Seoul (ap-northeast-2)**, 컴퓨트 Micro. DB 비밀번호는 형만 보관(채팅에 붙이지 않음) | **형** 또는 형 승인 뒤 Claude(커넥터) | 프로젝트 목록에 ACTIVE_HEALTHY |
| 2-3 | 마이그레이션 6개를 아래 순서로 적용 | Claude(커넥터 `apply_migration`) | 3절 지문이 기대값과 같음 |
| 2-4 | Auth 대시보드 설정(4절 표) | **형**(대시보드, 이 작업 환경은 supabase.co 접속이 막혀 있음) | 4절 표의 확인 방법 |
| 2-5 | 보안 점검 경고 0건(유출 비밀번호 차단 포함) | Claude(`get_advisors`) | security 0건 |
| 2-6 | 가상 회원 둘 격리 시험: `tools/staging/stage1-smoke.sql` (A)(B)를 운영 서버에서 실행(REAL_OWNER는 형 계정 uuid, 이전 전이면 0건) | Claude | 결과 줄에 "실패!" 없음, 실제기록 전후 같음, 실행 뒤 vtest 계정 0 |
| 2-7 | 백업: Pro 일일 백업 자동(7일 보관). 복원 연습 1회(5절) | 형(대시보드 클릭) + Claude(지문 대조) | 복제본 지문 = 원본 지문 |
| 2-8 | 운영 Worker: `wrangler.toml` `[env.production]` 두 값(URL·publishable key)을 운영 값으로 → `npm run deploy:prod:check` → `npm run deploy:prod:dry` → **형 승인 후** 형 PC에서 `npm run deploy:prod` | Claude(값·점검) / **형**(배포, Cloudflare는 여기서 접속 불가) | `https://yakhyo-mcp.luke777-cpu.workers.dev/healthz` → `{"ok":true}` |
| 2-9 | Supabase OAuth 서버: 켜기, 동적 등록 켜기, 인가 경로 `/oauth/consent`, Site URL = 운영 Worker 주소 | **형**(대시보드) | 동의 화면에서 가상 회원으로 연결 1회 |
| 2-10 | 회원판 앱: `node tools/prod/build-members.mjs --out /tmp/members --supabase-url … --publishable-key …` → **형 승인 후** main의 `easteregg/members/`로 게시 → GitHub API로 서버 파일 sha 대조 | Claude | 게시 파일 sha = 묶음 sha, 라이브 앱 파일 변화 0 |
| 2-11 | 로그 주 1회 점검 방법(7절) | Claude | — |

마이그레이션 적용 순서(이름은 커넥터에 그대로):
1. `diary_bridge` ← `20261122000000_diary_bridge.sql`
2. `diary_import_preview` ← `20261122000100_diary_import_preview.sql`
3. `diary_oauth_guard` ← `20261122000200_diary_oauth_guard.sql`
4. `diary_auto_write` ← `20261123000000_diary_auto_write.sql`
5. `diary_members` ← `20261130000000_diary_members.sql`
6. `diary_client_links_grants` ← `20261211000000_diary_client_links_grants.sql` (이번에 추가)

커넥터는 적용 시각을 버전으로 붙인다. 나중에 CLI `supabase db push`를 쓰면 먼저 `supabase migration repair`로 파일 버전에 맞춘다(시험 서버와 같은 사정).

## 3. 스키마·권한 지문 기대값

`tools/prod/10-schema-fingerprint.sql`(읽기 전용)을 운영 서버에서 실행해 아래와 같아야 한다.
기준: 로컬 PostgreSQL에 마이그레이션 6개 적용(2026-12-11). 시험 서버는 6번째가 없어서 `table_grants`의 client 연결 줄만 다르고 나머지는 같음을 확인함.

| 항목 | 기대값 |
|---|---|
| diary_tables / rls_on / rls_off_tables | 8 / 8 / (없음) |
| policies / policies_md5 | 26 / `0399bc94d005990c89aeb54a73c18079` |
| anon_table_grants / anon_function_grants | 0 / 0 |
| table_grants | `diary_agent_links:authenticated:SELECT ; diary_client_links:authenticated:SELECT ; diary_events:authenticated:DELETE,SELECT ; diary_import_requests:authenticated:SELECT ; diary_invite_uses:supabase_auth_admin:INSERT,SELECT ; diary_invites:supabase_auth_admin:SELECT,UPDATE ; diary_pending_events:authenticated:SELECT ; diary_signup_allow:supabase_auth_admin:SELECT` |
| column_grants_md5 | `1f5f5bb99c513d8ef0b3f40e3c061ecf` |
| functions / security_definer_functions / functions_md5 | 40 / 0 / `01b560064f7ea83025b793790987ac42` |
| function_grants_md5 | `ae92b4087132d2d0ace1755431193f09` |
| triggers / triggers_md5 | 5 / `3c7d449fb183e25601636eced994f8af` |
| diary_migrations | 6 |

이번에 찾은 것: 시험 서버 `diary_client_links`에 Supabase 기본 권한(anon·authenticated 모두 ALL)이 남아 있다.
RLS 정책이 authenticated에만 있고 가드 트리거가 주인·범위 변경을 막아 실제 노출은 없었지만, 열 단위 제한이 무의미했다.
6번째 마이그레이션이 다른 표와 같은 방식으로 바로잡는다. 시험 서버에 적용할지는 형 확인 뒤(데이터는 건드리지 않음, 피클 연결은 이 표를 쓰지 않음).

## 4. Auth 대시보드 설정(형)

| 설정 | 값 | 확인 |
|---|---|---|
| Sign In / Providers → Email | 켜기, 이메일 확인 켜기 | — |
| 익명 로그인 | 끄기 | 대시보드 |
| Auth Hooks → Before User Created | Postgres 함수 `public.diary_before_user_created` | 초대 코드 없이 가입 → 거부 |
| 유출 비밀번호 차단(Password security) | 켜기(Pro 전용) | `get_advisors` security 0건 |
| 비밀번호 최소 길이 | 8자 이상 | — |
| JWT 서명 키 | 비대칭(ECC P-256 또는 RSA) 사용 중인지 | Worker는 JWKS로만 검증 |
| URL Configuration → Site URL | 운영 Worker 주소(OAuth 동의 화면용) | — |
| Redirect URLs | `https://luke777-cpu.github.io/parkinson/easteregg/members/**` | 비밀번호 재설정 메일 링크가 회원판으로 돌아옴 |
| OAuth Server | 켜기, 동적 등록 켜기, 인가 경로 `/oauth/consent` | 2-9 |
| SMTP | 3·4단계 전에 결정: 사용자 SMTP(비밀번호는 형이 대시보드에만 입력) 또는 메일 확인 끄기. 기본 메일은 조직 팀원에게만 감 | 가족 계정으로 재설정 메일 수신 |

관리자 계정 만들기: 형 본인은 `diary_signup_allow`에 이메일을 넣은 뒤 가입(초대 코드 불필요). 초대는 `select public.diary_admin_create_invite('메모', 1, 14);`(코드는 한 번만 보임).

## 5. 백업과 복원 연습

- 매일 백업: Pro에서 자동, 최근 7일. 대시보드 Database → Backups.
- 복원 연습(월 1회, 통과 조건에 1회 필요):
  1. 운영 서버에서 `10-schema-fingerprint.sql`과 `30-records-fingerprint.sql`(형 uuid, 구간 전체)을 실행해 값을 적어 둔다(건수·지문만, 기록 내용은 안 봄).
  2. **형**: Database → Backups → *Restore to a New Project* → 가장 최근 백업 선택 → 비용 안내 확인 후 복원(새 프로젝트가 생김, 같은 서울 지역).
  3. 복제본에서 같은 두 스크립트를 실행 → 1과 비교. 백업 시각 이후 기록은 빠지므로 `UNTIL`을 백업 시각으로 맞춰 다시 비교.
  4. 복제본에 연결된 것은 없지만, 확인 뒤 **바로 삭제**(삭제는 형 확인). 시간 단위 과금이라 1시간 안에 끝내면 몇 센트.
- 제자리 복원(Restore in place)은 연습에 쓰지 않는다(서비스가 멈추고 현재 기록을 덮음). 실제 사고 때만, 형 결정으로.

## 6. 실제 기록 이전(승인 지점 3 — 계획서 4단계 1번, 절차만 준비)

대상: 시험 서버 형 계정의 확정 기록(2026-12-11 기준 407건: 바로 기록 358, 승인 기록 48, 앱 업로드 1, 약 176 KB).
옮기지 않는 것: 요청 이력·가져오기 추적·AI 전용 계정 연결(운영에서는 형 본인 계정으로 AI를 새로 연결).

1. 시험 서버에 남은 승인 대기 1건을 형이 앱에서 처리.
2. 운영 서버에 형 계정 만들기(4절) → 운영 uuid 확인.
3. **1차 이전**: 마감 시각 C1(UTC)을 정함 → `fill.py 31-export-staging.sql --owner <시험 uuid> --until=C1` 실행(읽기 전용) → 결과 `data`를 `fill.py 32-import-prod.sql --owner <운영 uuid> --expected N --data-file …`로 운영에 넣기. 하나라도 어긋나면 전부 되돌아감.
4. **AI 전환**: 형이 피클 등 AI를 운영 Worker 주소로 다시 연결(본인 계정 승인). 시험 서버 연결은 바로 끊지 않음.
5. **차이분 이전**: `--after=C1`로 다시 내보내 넣기(같은 id는 건너뜀 — 두 번 실행해도 중복 없음).
6. **대조**: `30-records-fingerprint.sql`을 양쪽(각자 uuid, 구간 전체)에서 실행 → 11개 값 모두 같아야 함. 결과를 WORKLOG에 기록.
7. 1~2주 사용 뒤 시험 서버 사본 삭제는 별도 형 승인(계획서 위험표).

주의: 트리거가 `created_at`을 지금으로 바꾸므로 넣은 뒤 원본 값으로 되돌린다(스크립트가 함). 이전 직전 24시간 안의 바로 기록은 운영에서 24시간 취소가 안 될 수 있다 — 취소할 것은 이전 전에 시험 쪽에서.
리허설(로컬, 가상 기록 301건 + 남의 기록 1건): 1차 251건 → 재실행 0건 추가 → 차이분 50건 → 지문 11개 값 일치, 남의 기록 제외, 해시가 다른 데이터는 전부 되돌림 확인. 이전 뒤 격리 시험(A·B)도 통과.

## 7. 주 1회 로그 점검

- Supabase: `get_advisors`(security·performance), Auth 로그의 로그인 실패 급증, API 4xx/5xx 건수(`query_logs`). 기록 내용은 보지 않는다.
- Cloudflare: Worker 관측 로그는 개인정보 때문에 꺼 둠. 대시보드 Workers → yakhyo-mcp → Metrics의 요청·오류 수만 본다. 문제 추적이 필요할 때만 형 PC에서 `npx wrangler tail --env production`을 잠깐.

## 8. 통과 조건(계획서 2단계)

- [ ] 운영 서버 지문 = 3절 기대값
- [ ] 가상 회원 둘 격리 시험(A·B) 전부 기대대로, 실행 뒤 가상 계정 0
- [ ] 보안 점검 경고 0건(유출 비밀번호 차단 켜짐)
- [ ] 초대 코드 없는 가입 거부
- [ ] 복원 연습 1회 성공(지문 일치)
- [ ] 운영 Worker `/healthz` 정상, 동의 화면에서 가상 회원 연결 1회
- [ ] 배포 완료는 GitHub API로 서버 파일 sha를 대조한 뒤에만 말함

## 9. 되돌리기

- 마이그레이션: 표 삭제 대신 후속 마이그레이션. 빈 운영 서버면 프로젝트를 지우고 다시 만들어도 됨(형 확인).
- Worker: `npx wrangler deployments list --env production` → `npx wrangler rollback <VERSION_ID> --env production`.
- 기록 이전: 이전 전 운영 서버에 형 기록이 없으므로, 실패하면 트랜잭션이 통째로 되돌아감. 끝난 뒤 문제가 보이면 운영의 형 기록만 지우고(형 확인) 다시 넣음 — 시험 서버 원본은 그대로.

## 10. 3단계 동의와 안전장치 적용 (형 승인 후, 2026-12-11 준비)

준비물: `supabase/migrations/20261211134818_diary_withdraw.sql`(탈퇴 `delete_my_account('탈퇴')`, 가입 동의 두 개, 끊긴 AI 요청 조회 차단), `tools/staging/stage3-smoke.sql`(C·D 블록, 가상 계정만, RAISE로 전부 되돌림), 앱 `cloud-bridge.js`(동의 두 개·만 14세·의료 고지, ⑦ 내려받기·탈퇴), Worker `oauth.ts`(AI 회사 전달·해외 서버 고지).

1. 적용 전: `tools/prod/30-records-fingerprint.sql`로 형 기록 지문(407건) 기록, `backup-free.sh`로 수동 백업.
2. 마이그레이션 7 적용(커넥터 apply_migration 이름 `diary_withdraw` 또는 SQL 편집기). 표·열은 바꾸지 않고 정책 1개 추가, 함수 1개 추가, 가입 훅 함수 교체만.
3. 적용 뒤: 기록 지문이 적용 전과 같음, `stage3-smoke.sql`의 (D) 블록 실행 → 결과 줄에서 1·2=400, 3=403, 4·5=0, 6=1, 7~10 거부, 12~17=0, 18=1, 실제 건수 전후 같음.
4. 가입 훅은 함수만 바뀌므로 대시보드 훅 설정(Before User Created → public.diary_before_user_created)은 그대로 둔다.
5. 앱 화면과 Worker는 새 동의 판(2026-12-12)을 보내야 가입이 통과하므로, 마이그레이션 적용과 앱 배포를 같은 날 한다. 앱 배포 전에는 새 가입이 "개인정보 동의 필요"로 거절된다(지금 가입하는 사람이 없으니 영향 없음).
6. 이후 대시보드 'Add user'는 동의 정보가 없어 거절된다. 회원은 앱에서 초대 코드로만 가입.
7. 되돌리기: 정책 삭제(`drop policy diary_pending_agent_live_cap on public.diary_pending_events`), `drop function public.delete_my_account(text)`, 훅 함수는 `20261130000000_diary_members.sql`의 이전 본문으로 다시 만든다.

점검 결과(2026-12-11, 운영 서버 C 블록, 되돌림): 끊긴 AI의 기록 조회·추가·재연결 모두 막힘, 바로 기록 끄면 승인 대기, 관리자 삭제 시 기록·요청·연결·세션 0. 빈틈: 끊긴 AI가 자기 요청 2건을 볼 수 있음, 삭제 뒤 가입 기록(이메일)과 AI 전용 계정이 남음 → 마이그레이션 7로 보완(로컬 PostgreSQL 16에서 C·D 통과).

### 10-1. 적용 기록 (2026-12-11 22:48 KST, 형 승인)
- 커넥터 apply_migration `diary_withdraw` → 버전 20261211134818, 마이그레이션 7개.
- 적용 전후 형 기록 지문 같음: 기록 407건 md5 ba97d34b…, 요청 408건 md5 698dd79a…, AI 연결 지문 같음, 회원 5명.
- 확인: delete_my_account 있음(anon 실행 불가, authenticated 가능), 정책 diary_pending_agent_live_cap 있음, 가입 훅 supabase_auth_admin 실행 권한 유지.
- (D) 점검 전부 통과(1·2=400, 3=403, 4·5=0, 6=1, 7·8·10=42501, 9=22023, 12~17=0, 18=1), 실제 건수 407→407·408→408·5→5. 점검 뒤 vtest 계정 0.
- 남은 것: 앱 화면(cloud-bridge.js 동의 두 개)이 배포되기 전까지 새 가입은 "개인정보 동의 필요"로 거절됨. 앱·Worker 배포는 별도 승인.

### 10-2. 시험판 화면 배포 (2026-12-11 22:5x KST, 형 승인)
- main `easteregg/cloud-test/cloud-bridge.js`만 교체(커밋 202cbc0). 라이브 main 루트·PR #5는 그대로. 저장소 blob sha와 로컬 일치, 게시된 파일에 새 동의 판(2026-12-12)·동의 두 개 문구 확인, jsdom으로 가입 화면에 체크박스 두 개·만 14세·의료 고지 표시 확인. 브리지 시험 121개 통과.
- 주의: 시험판 상단 띠가 아직 "시험 서버(가상 기록 전용)"라고 쓰여 있는데, 이 서버는 2단계부터 실제 기록이 있는 운영 서버다. 환자 초대 전 문구 정리 필요.

### 10-3. Worker 동의 화면 배포 (형 PC, 형이 할 일)
지금 AI들이 쓰는 Worker는 `yakhyo-mcp-staging`(운영 서버에 연결). 운영 이름 `yakhyo-mcp`는 아직 안 올림.
1. 저장소 폴더에서 `git fetch origin && git checkout claude/project-thread-dg8ru2 && git pull`
2. `cd workers/mcp && npm ci`
3. `npx wrangler deploy --env staging` (로그인이 필요하면 예전처럼 "Edit Cloudflare Workers" API 토큰을 숨김 입력)
4. 확인: 브라우저에서 `https://yakhyo-mcp-staging.luke777-cpu.workers.dev/healthz` → `{"ok":true}`. AI를 새로 연결할 때 동의 화면에 "해외에 있을 수 있습니다" 문장이 보이면 끝.
5. 되돌리기: `npx wrangler deployments list --env staging` → `npx wrangler rollback <VERSION_ID> --env staging`.

## 11. 4단계 회원판 공개와 첫 초대 (2026-12-12 준비, 브랜치 claude/project-thread-q6k4fw)

준비한 것(되돌릴 수 있음, 아직 게시·배포 안 함):
- `cloud-bridge.js` 로그인 유지: 로그인 화면에 '이 기기에서 로그인 유지'(기본 켬). 켜면 세션을 localStorage(회원판은 `members:` 접두사)에, 끄면 예전처럼 sessionStorage(이 탭)에. 로그아웃·탈퇴·끄기는 두 곳 모두 지움. 다른 탭이 먼저 토큰을 갱신했으면 그 세션을 쓰고, 갱신 중 네트워크가 끊기면 세션을 지우지 않음(4xx일 때만 지움). 단위 시험 H 묶음 추가, 83개 통과. 통합 시험 기대값도 바꿈(로컬 스택에서만 돌아감).
  참고: luke777-cpu.github.io는 형의 다른 GitHub Pages 사이트와 같은 출처라, 그 사이트 코드도 이 저장소를 읽을 수 있다(형 코드뿐).
- 회원판 문구: `cloud-bridge.js`의 켜기 확인·업로드 확인 문구를 stage=prod면 '시험' 없이. `build-members.mjs`가 index.html의 '클라우드 연동(시험)'·'시험 서버(Supabase)'를 회원판 문구로 바꾸고, 남으면 멈춤.
- 회원판 처리방침: `tools/prod/members-privacy.html`(동의서 문서 rev 23, 근거 문단 뺌) → 묶음의 privacy.html.
- 운영 Worker: `check-worker-config.mjs` 통과, `npm run deploy:prod:dry` 빌드 성공, Worker 시험 61개 통과.

형 승인 뒤 순서:
1. 회원판 게시: `node tools/prod/build-members.mjs --out /tmp/members --supabase-url https://hvfqujnazjlofjcxbeft.supabase.co --publishable-key sb_publishable_giZSWsc7mnrtfb745S2S-w_TyzkzhYA` → main `easteregg/members/`에 게시(Contents API 쓰기가 막혀 git push로 커밋 a53bad9) → 서버 blob sha = 로컬 sha 대조, Pages 빌드 built 확인. 라이브 루트·sw.js는 건드리지 않음.
2. 운영 Worker 배포(형 PC): `git fetch origin && git checkout claude/project-thread-q6k4fw && git pull` → `cd workers/mcp && npm ci` → `npm run deploy:prod` → `https://yakhyo-mcp.luke777-cpu.workers.dev/healthz`가 `{"ok":true}`.
3. 대시보드(형): Authentication → URL Configuration → Site URL을 `https://yakhyo-mcp.luke777-cpu.workers.dev`로, Redirect URLs에 `https://luke777-cpu.github.io/parkinson/easteregg/members/**` 추가. 동의 화면이 운영 Worker에서 열리게 됨. 이미 연결된 AI(피클 등)는 staging Worker로 계속 쓰고, 토큰 갱신은 동의 화면을 거치지 않음.
4. 확인: 형이 AI 하나를 `https://yakhyo-mcp.luke777-cpu.workers.dev/mcp`로 연결 → 동의 화면 이름이 '약효일지'(시험 표시 없음)인지.
5. 초대 코드: 한 사람당 `select public.diary_admin_create_invite('별칭', 1, 14);` (코드는 한 번만 보임, 별칭에 이름·건강정보 넣지 않기). 코드는 메모·저장소·기억에 남기지 않는다.
6. 안내 메일: 형 Gmail에서 형이 확인하고 보냄.
7. 되돌리기: 회원판은 main `easteregg/members/` 폴더 삭제 커밋, Worker는 `npx wrangler rollback <VERSION_ID> --env production`, Site URL은 staging Worker 주소로.

### 11-1. 게시 위치를 easteregg/members/로 바꾼 이유 (2026-12-12)
- 라이브 `sw.js`(scope `/parkinson/`)가 `/parkinson/members/` 요청을 가로채 탐색 응답을 `./index.html`로 캐시함. 제외 목록은 `/challenge/` `/easteregg/` `/p1-lab/`뿐.
- 그래서 회원판은 `https://luke777-cpu.github.io/parkinson/easteregg/members/`에 둠. 라이브 앱 파일·sw.js 변화 0.
- 게시 커밋 a53bad9(main, 21파일). 서버 sha = 묶음 sha 확인, 브라우저로 화면과 cloud-config(stage prod) 열림 확인.

## 12. 질문 일정 도구 배포 (2026-12-14 준비, 브랜치 claude/project-thread-2ivrda) — 형 승인 뒤
읽기 전용 도구 `get_checkin_schedule` 하나 추가. DB 변경 없음(기존 `diary_events` 본인 읽기 권한만 씀). Worker만 다시 올리면 됨.
1. 형 PC: `git fetch origin && git checkout claude/project-thread-2ivrda && git pull`
2. `cd workers/mcp && npm ci && npm test` (시험 통과 확인)
3. 시험 Worker: `npx wrangler deploy --env staging`
4. 정식 Worker(`yakhyo-mcp`, 피클이 2026-12-13 기준 연결된 곳): `npm run deploy:prod`. 출력에 RESOURCE_NAME "약효일지"와 "Uploaded yakhyo-mcp"가 보여야 함. 그냥 `npx wrangler deploy`(--env 없음)는 값 없는 Worker로 덮어쓰므로 쓰지 않는다.
5. 확인: `https://yakhyo-mcp-staging.luke777-cpu.workers.dev/healthz` → `{"ok":true}`. 피클에 "약효일지 도구 목록 다시 읽고 오늘 물어볼 시각 알려 줘"라고 해서 `get_checkin_schedule`이 보이는지.
6. 되돌리기: `npx wrangler deployments list --env staging` → `npx wrangler rollback <VERSION_ID> --env staging`.

- 2026-12-13 실행: staging 16b81c40, 정식 0e767fab(브랜치 claude/project-thread-2ivrda). 그 전 06:13 정식에 예전 코드(q6k4fw)가 한 번 올라감. 형 PC(윈도) `npm test`의 headers-helper 파일 권한 시험 1개는 윈도에서 늘 실패(무관).
