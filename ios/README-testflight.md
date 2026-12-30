# 맥 없이 깃허브에서 빌드해 테스트플라이트로 까는 순서

2026-12-24. 형 혼자 쓰는 앱이라 **내부 테스트 전용**으로 올립니다(외부 테스터·앱스토어 심사 없음).
빌드는 깃허브 무료 맥 러너(`macos-26`, 공개 저장소라 무료)가 하고, 서명은 애플 API 키로 자동으로 합니다.
인증서·프로파일 파일은 만들 필요 없습니다.

- 워크플로: `.github/workflows/ios-testflight.yml`
- 준비 확인 스크립트: `ios/ci/asc_prepare.py` (번들 ID 등록, 팀 ID 확인, App Store Connect 앱 있는지 확인)
- 돌아가는 때: 브랜치 `claude/project-thread-82lx2w`에 `ios/`·`www/` 변경이 올라갈 때. 빌드 번호는 실행 번호.

## 형이 할 일 (한 번만)

키 파일(.p8)을 다뤄야 해서 **병원 노트북이나 집 PC 브라우저**가 편합니다. 비밀값은 채팅에 붙여 넣지 마세요.

1. **API 키 만들기** — appstoreconnect.apple.com → 사용자 및 액세스 → **통합** 탭 → App Store Connect API → **팀 키** → `+`
   - 처음이면 "액세스 요청" 버튼이 먼저 나옵니다. 약관이 뜨면 형이 읽고 정하세요.
   - 이름: `github` / 액세스: **관리자(Admin)** → 생성
2. **세 가지 챙기기** (같은 화면)
   - 위쪽 **Issuer ID** 복사
   - 키 줄의 **키 ID** 복사
   - **API 키 다운로드** → `AuthKey_키ID.p8` 파일. **한 번만** 받을 수 있으니 형 암호 금고 같은 곳에 보관.
3. **깃허브 Secrets 넣기** — github.com/luke777-cpu/parkinson → Settings → Secrets and variables → Actions → **New repository secret** 세 번
   | 이름 | 값 |
   |---|---|
   | `ASC_KEY_ID` | 키 ID |
   | `ASC_ISSUER_ID` | Issuer ID |
   | `ASC_KEY_P8` | .p8 파일을 메모장으로 열어 **전체**(`-----BEGIN` ~ `END-----`) 복사 |
4. 수빈이에게 "넣었어" → 수빈이가 다시 돌립니다. 이 첫 실행은 번들 ID 두 개를 형 계정에 등록하고,
   "App Store Connect에 아직 앱이 없어요"로 **1분 안에 멈추는 게 정상**입니다.
5. **앱 만들기** — appstoreconnect.apple.com → 앱 → `+` → 신규 앱
   - 플랫폼 iOS / 이름 `약효일지` (이미 쓰는 이름이라고 나오면 `약효일지 워치`)
   - 기본 언어 한국어 / 번들 ID: 목록에서 `kr.parkinson.medicationdiary` / SKU: `yakhyo-ilji` / 사용자 액세스: 전체 → 생성
6. 수빈이에게 "앱 만들었어" → 다시 돌림 → 20~40분 빌드·업로드 → 애플 처리 10~30분.
7. **나를 테스터로** — App Store Connect → 약효일지 → **TestFlight** 탭 → 내부 테스트 옆 `+` → 그룹 이름 `나` → 테스터에 형 계정 추가
8. **설치** — 아이폰 11에 App Store에서 **TestFlight** 앱 설치 → 약효일지 설치.
   시계: 아이폰 **Watch 앱 → 사용 가능한 앱**에서 약효일지 설치.

**Xcode 버전:** 첫 빌드(12-25, 빌드 2)는 Xcode 26.6 / iOS 26.5 SDK. 애플 경고 ITMS-90725: **2027년 4월부터 iOS 27 SDK(Xcode 27) 이상**으로 빌드해야 올라갑니다.
그 전에 워크플로의 `runs-on`을 Xcode 27이 든 러너(`macos-27-intel`·`macos-27` 또는 `xcode-27` 이미지)로 바꾸면 됩니다. Xcode는 워크플로가 가장 새 정식판을 알아서 고릅니다.

테스트플라이트 빌드는 **90일** 뒤 만료됩니다. 그 전에 새 빌드를 올리면 됩니다(코드 바뀌면 자동).

## 막히면

- 실행 화면: github.com/luke777-cpu/parkinson/actions → "iOS TestFlight"
- 빨간 ✗면 맨 위 빨간 글(한국어로 무엇을 할지 적혀 있음)이나 `xcode-logs` 첨부 파일을 사진으로 보내 주세요.
- 번들 ID를 쓸 수 없다고 나오면: Settings → Secrets and variables → Actions → **Variables** 탭 → `IOS_BUNDLE_ID` = `kr.parkinson.medicationdiary.yr`
  (프로젝트의 번들 ID는 `YK_BUNDLE_BASE` 한 곳에서 정해지고, 시계는 뒤에 `.watchkitapp`이 붙습니다.)
- **Swift 코드는 아직 한 번도 실제로 컴파일된 적이 없습니다.** 첫 빌드에서 오류가 나면 수빈이가 고쳐서 다시 올립니다.

## 떨림 API 허가가 나온 뒤

허가 신청 문구 초안은 저장소 밖(형 개인 자료)에 따로 두었습니다. 제출은 형이 합니다. 허가가 나오면 워크플로·프로젝트에
엔타이틀먼트와 `YK_MOVEMENT_DISORDER` 플래그를 켜는 건 수빈이가 합니다.

## 작업 브랜치에서 빌드만 / 서명 확인 (2026-12-31)
- 테스트플라이트에 올리는 건 `claude/project-thread-82lx2w` push뿐이다.
- 다른 작업 브랜치(워크플로 `branches`에 적힌 것) push는 늘 빌드(컴파일)만 한다.
- 커밋 메시지에 `[export-check]`가 있으면 서명한 ipa를 만들어 엔타이틀먼트(건강 앱 권한 등)만 확인하고 올리지 않는다.
  이때와 올릴 때는 번들 ID에 HealthKit 기능을 켠다(`ios/ci/asc_prepare.py`, 이미 켜져 있으면 그대로).
- 아카이브는 서명 없이 만들어 엔타이틀먼트가 빠지므로, "건강 앱 권한 넣기 (임시 서명)" 단계가 `ios/App/App/App.entitlements`를 넣어 둔다.
