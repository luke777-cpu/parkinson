# 약효일지 애플워치 앱(개인용) — 만들고 시계에 까는 순서

> 2026-12-24: 맥 없이 깃허브 빌드 → 테스트플라이트로 까는 길은 `ios/README-testflight.md`.

2026-12-22. 형 혼자 쓰는 시험판입니다. 앱스토어 제출, 개발자 등록, 애플 API 허가 신청은 하지 않았습니다.
`claude/ios-app` 브랜치에서 갈라 시계 앱을 더한 브랜치: `claude/project-thread-zdb3sa`

## 무엇을 하나

```
애플워치 (YakhyoWatch)                    아이폰 약효일지 (App)                       화면 (www)
가속도 50Hz 기록(CMSensorRecorder)  ─┐
   ↓ 1분마다 떨림·움직임 계산          ├→ WatchConnectivity → 앱 폴더 파일에 30일 보관 → 추이 → 출력 겹쳐보기
(허가 뒤) 애플 떨림·이상운동증 API ──┘     (WatchReceiver)        (YKWatch 플러그인)     그래프 아래 띠
```

- **시계:** 손목 가속도를 시스템이 대신 기록해 두고(앱이 꺼져 있어도), 시계 앱이 깨어날 때마다 밀린 부분을
  1분 요약(떨림 비율·움직임 양)으로 바꿔 아이폰에 보냅니다.
- **아이폰:** 받은 요약을 앱 폴더(`Library/NoCloud/yakhyo-watch-minutes.json`, iCloud 백업 제외)에 30일 남깁니다.
- **화면:** 추이 탭 → "출력 겹쳐보기"에서 그날 시계 자료가 있으면 그래프 맨 아래에 줄이 하나(애플 API면 둘) 생깁니다.
  - 주황 띠: 떨림(5분 칸, 진할수록 떨림 비율이 높음). 가속도 경로면 범례에 "(추정)"이 붙습니다.
  - 분홍 띠: 이상운동증(애플 API를 켠 뒤에만)
  - 회색 밑줄: 시계를 차고 있던 시간(빈칸과 "떨림 없음"을 구별)
  - 그래프를 누르면 그 30분의 떨림 %도 같이 보입니다.
- **안 하는 것:** 약효일지 기록(`yakhyo_log_v1`)과 백업 파일에 넣지 않습니다. 그래서 안드로이드·웹판과 기존 기록 형식은 그대로입니다.
- **서버 올리기(2026-12-25, 선택):** 설정 → "회원판 · 시계 자료" 칸에서 회원판 계정으로 로그인하고 [선택] 동의 후 켜면
  1분 요약만 회원판 서버 `diary_watch_minutes` 표에 올라갑니다(`www/watch-cloud.js`). 기본 꺼짐, 원자료는 안 올림.
  앱을 열 때·새 자료가 올 때·켜져 있는 동안 15분마다 올리고, "끄고 서버 자료 지우기"로 서버 쪽을 다 지울 수 있습니다.
  수빈이는 MCP `get_watch_summary`로 복약·상태 기록과 같이 읽습니다.

## 두 가지 측정 경로

| | 가속도 원자료 (지금 켜짐) | 애플 떨림 API (꺼 둠) |
|---|---|---|
| 애플 API | `CMSensorRecorder` | `CMMovementDisorderManager` |
| 필요한 것 | 없음(동작 및 피트니스 허락만) | 유료 개발자 등록 + 애플 엔타이틀먼트 허가 |
| 무료 계정 | 됨 | 안 됨 |
| 기록 길이 | 한 번에 최대 12시간, 원자료는 3일만 남음 | 한 번에 최대 7일, 결과는 7일만 남음 |
| 재는 것 | 3~7Hz가 주된 5초 창의 비율(우리 계산, **검증 안 됨**) | 안정 시 떨림 정도·이상운동증 가능성(애플 MM4PD 알고리즘) |
| 이상운동증 | 안 그림 | 그림 |

둘 다 같은 틀(`MotionSource`) 뒤에 있어서, 허가가 나오면 설정 두 줄만 바꾸면 애플 API 쪽으로 넘어갑니다.
애플 자료와 가속도 자료가 같은 분에 다 있으면 화면은 애플 자료를 씁니다.

애플 문서 근거:
[CMSensorRecorder](https://developer.apple.com/documentation/coremotion/cmsensorrecorder),
[recordAccelerometer(forDuration:)](https://developer.apple.com/documentation/coremotion/cmsensorrecorder/recordaccelerometer(forduration:)) — 최대 43,200초, 50Hz, 3일 보관,
[CMMovementDisorderManager](https://developer.apple.com/documentation/coremotion/cmmovementdisordermanager) — 엔타이틀먼트 필요,
[Getting movement disorder symptom data](https://developer.apple.com/documentation/coremotion/getting-movement-disorder-symptom-data) — 7일 보관, 처리가 늦게 됨, 안정 시 떨림만.

## 맥에서 빌드해 시계에 깔기

먼저 아이폰판 순서(`ios/README-iOS.md`)대로 Xcode 26, Node.js가 깔려 있어야 합니다. 시계는 형 아이폰 11과 이미 짝지어져 있어야 합니다.

1. 맥 터미널에서 이 브랜치로 받기(이미 parkinson 폴더가 있으면 그 안에서 2번부터)
   ```
   git clone -b claude/project-thread-zdb3sa https://github.com/luke777-cpu/parkinson.git
   cd parkinson
   ```
2. 준비
   ```
   git checkout claude/project-thread-zdb3sa
   git pull
   npm install
   npx cap sync ios
   npx cap open ios
   ```
3. Xcode 왼쪽 맨 위 **App** 프로젝트를 누르고, TARGETS 목록에서 **App**과 **YakhyoWatch** 각각
   **Signing & Capabilities → Team**을 형 애플 계정(무료면 "Personal Team")으로 고릅니다.
   - "Bundle identifier ... is not available" 이 뜨면: 프로젝트(App) Build Settings의 `YK_BUNDLE_BASE` 하나만
     `kr.parkinson.medicationdiary.yr` 처럼 바꿉니다. 시계 번들 ID와 `WKCompanionAppBundleIdentifier`는 따라 바뀝니다.
4. 아이폰 11을 케이블로 연결. 시계는 아이폰 옆에 두고 잠금 해제.
   - 아이폰: 설정 → 개인정보 보호 및 보안 → 개발자 모드 켜기(이미 했으면 넘어감)
   - 시계: Xcode가 시계를 처음 알아보면 시계 **설정 → 개인정보 보호 및 보안 → 개발자 모드**가 생깁니다. 켜고 재시동.
5. 먼저 아이폰 앱: Xcode 위쪽 실행 대상(스킴)을 **App**, 기기를 형 아이폰으로 고르고 ▶
6. 다음 시계 앱: 스킴을 **YakhyoWatch**, 기기를 형 애플워치로 고르고 ▶
   - 처음엔 시계 준비(기호 복사)로 10분 넘게 걸릴 수 있습니다. 시계 화면을 켜 두세요.
   - 안 보이면 아이폰 **Watch 앱 → 일반 → 하단 "사용 가능한 앱"**에서 약효일지 설치를 눌러도 됩니다.
7. 시계에서 약효일지를 열고 **기록 켜기·늘리기** → "동작 및 피트니스" 허락.
   시계는 **증상이 더 심한 쪽 팔**에 찹니다(애플 알고리즘도 같은 조건).

### 무료 계정(Personal Team) 한계

- 아이폰 앱과 시계 앱 모두 **7일마다** 위 5~6번으로 다시 깔아야 합니다(기록은 남습니다).
- 가속도 경로는 무료 계정으로 됩니다. 애플 떨림 API는 안 됩니다.

## 시계에서 확인할 것

- [ ] 시계 앱 첫 화면에 "기록 중 ~ HH:mm"(12시간 뒤 시각)
- [ ] 10분쯤 차고 있다가 시계 앱을 열면 "최근 1시간: 떨림 x분 / y분"이 나오는지
- [ ] "아이폰에 보냄 HH:mm"이 뜨는지, "보낼 것 n분"이 0으로 줄어드는지
- [ ] 아이폰 약효일지 → 추이 → 출력 겹쳐보기(오늘)에 회색 밑줄·주황 띠가 생기는지
- [ ] 일부러 손을 떨어 보거나 쉬는 손 떨림이 있을 때 주황 띠가 그 시각에 맞는지
- [ ] 하루 뒤 배터리가 평소보다 얼마나 더 닳는지(아직 모름, 꼭 봐 주세요)

## 12시간 끊김 고침 (2026-12-30)

- 기록은 한 번에 12시간까지라, 시계 앱이 그사이 한 번도 깨지 않으면 끊겼습니다(12/28~29 여행 중 실제로 끊김).
- 이제 시계 앱이 깰 때마다 남은 시간이 11시간 이하면 다시 12시간으로 늘립니다. "기록 켜기·늘리기" 버튼은 언제나 늘립니다.
- 끝나기 30분 전에 시계 알림("약효일지 기록이 곧 끝나요")이 옵니다. 누르면 이어집니다. 처음 한 번 알림 허락을 묻습니다.
- 아이폰 약효일지를 켜거나 다시 열면 시계 앱을 깨워 기록을 늘리고 밀린 분을 받아 옵니다.

## 시계 화면 컴플리케이션 (2027-01-01)

- 시계 화면(워치 페이스)에 약효일지 아이콘을 올려 두면, 시계가 약효일지 앱을 훨씬 자주 깨워서 12시간 기록이 밤에도 저절로 이어집니다.
- 누르면 시계 앱이 열리고 바로 기록을 늘립니다. 모양 4가지(동그라미·모서리·한 줄·네모).
- 올리는 법: 시계 화면을 길게 누르기 → 편집 → 옆으로 넘겨 컴플리케이션 칸 → 빈칸이나 바꿀 칸 누르기 → 약효일지 고르기 → 디지털 크라운 눌러 끝.
  아이폰 Watch 앱 → 나의 시계 화면 → 컴플리케이션에서 골라도 됩니다.
- 코드: `App/YakhyoWatchWidget/` (WidgetKit 확장, 시계 앱 안에 들어감, 번들 ID 끝 `.watchkitapp.widget`).

## 알아 둘 한계

- **추정치:** 가속도 경로의 떨림 %는 우리가 만든 계산이라 검증되지 않았습니다. 문턱값(3~7Hz 몫 50% 이상, 대역 RMS 5mg 이상)은
  처음 정한 값입니다. 형 기록(떨림 시작·끝 버튼)과 며칠 맞춰 보고 고치는 게 다음 일입니다.
  계산은 `YakhyoWatch/TremorMath.swift`, 같은 계산의 자바스크립트판은 `test/watch-math-ref.js`.
- **12시간 / 3일:** 기록은 앱이 깰 때마다 6시간 이하로 남으면 12시간 다시 늘립니다. 원자료는 3일만 남으니
  사흘 넘게 시계 앱이 한 번도 깨지 않으면 그 부분은 잃습니다.
- **백그라운드 새로 고침:** 시계가 알아서 정하는 간격(보통 30분~몇 시간)이라, 띠가 늦게 채워질 수 있습니다.
  하루 한두 번 시계 앱을 열면 바로 처리·전송합니다. 아이폰 약효일지를 열 때도 시계가 가까우면 "지금 보내 줘"를 부탁합니다.
- **시계로 잰 건 손목 하나뿐:** 다른 부위 떨림이 몸을 타고 와서 잡히거나, 활동·밴드 조임에 따라 틀릴 수 있습니다.
- **ON·OFF 시간 추정**은 아직 넣지 않았습니다(떨림 띠와 복약 시각을 겹쳐 보는 것까지).

## 떨림 API 켜기 (형이 정한 뒤)

1. 애플 개발자 프로그램 등록(연 99달러)
2. 허가 신청: [Movement Disorder Entitlement Request](https://developer.apple.com/contact/request/movement-disorder-api-entitlement/)
   - 애플 조건: 파킨슨 진단 확인, 의사 진단이나 본인이 말한 증상만 보고, 더 심한 팔에 차라고 안내
3. 허가가 나오면 Xcode에서 YakhyoWatch 타깃:
   - Signing Team을 유료 팀으로
   - Build Settings → **Code Signing Entitlements** = `YakhyoWatch/YakhyoWatch-MovementDisorder.entitlements`
     (키 `com.apple.developer.health-movement-disorder`, 애플 개발자 포럼에서 확인한 이름. 허가 메일에 다른 이름이 있으면 그걸로)
   - Build Settings → **Swift Active Compilation Conditions**에 `YK_MOVEMENT_DISORDER` 추가(Debug·Release 둘 다)
4. 다시 ▶. 시계 화면 맨 아래 출처가 "애플 떨림·이상운동증"으로 바뀌면 됩니다.

## 파일

- `App/YakhyoWatch/` — 시계 앱(SwiftUI, watchOS 10 이상, 번들 ID `kr.parkinson.medicationdiary.watchkitapp`)
  - `WatchStore.swift` 일 순서(기록 켜기 → 계산 → 보내기), `AccelerometerSource.swift`, `MovementDisorderSource.swift`(플래그로 꺼짐),
    `TremorMath.swift`, `PhoneLink.swift`, `ContentView.swift`, `Info.plist`(동작 사용 설명 문구, 애플 필수 영문 포함)
- `App/Shared/WatchMinute.swift` — 1분 요약 형식(시계·아이폰 공용)
- `App/App/WatchReceiver.swift`, `YKWatchPlugin.swift`, `MainViewController.swift` — 아이폰 수신·웹 연결
- `../www/watch-bridge.js` — 화면 띠 그리기(안드로이드·웹에선 아무것도 안 함)
- `test/watch-run.js` — 시험 35개

## 시험

```
cd www && python3 -m http.server 8765 &
cd ios/test && npm i jsdom@26
node watch-run.js ../../www   # 시계 연동 35개
node run.js ../../www         # 기존 iOS 28개
```

2026-12-22 결과: 35개, 28개 모두 통과. 떨림 계산(정지·5Hz 떨림·2Hz 팔 흔들기·9Hz·반쪽 떨림), 웹·안드로이드 그래프 크기 그대로,
iOS 자료 있을 때 줄 추가·범례·자세히 보기, 새 자료 이벤트, 기록 형식 불변.

**Swift 코드는 이 작업 환경에서 컴파일해 보지 못했습니다**(맥이 없음). 첫 빌드에서 빨간 오류가 나면 그 화면을 사진으로 보내 주세요.
