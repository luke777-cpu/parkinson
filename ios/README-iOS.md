# 약효일지 아이폰판 — 맥에서 빌드하는 순서

이 브랜치(`claude/ios-app`)는 `android-app`에서 갈라 iOS 프로젝트를 더한 것입니다.
main(웹)과 android-app 브랜치는 건드리지 않았습니다.

## 이 브랜치에 들어간 것

- `ios/` — Capacitor 8.4.1 iOS 프로젝트(Swift Package Manager 방식, CocoaPods 필요 없음)
  - 앱 ID `kr.parkinson.medicationdiary`(안드로이드와 같음), 표시 이름 약효일지, 버전 2.17.0 (빌드 1)
  - 아이폰 전용, 세로 화면만, 한국어 기본 + 영어
  - 앱 아이콘 1024px(웹 아이콘을 같은 모양으로 다시 그림), 시작 화면(흰 바탕에 아이콘)
  - `ITSAppUsesNonExemptEncryption = false`(암호화 수출 질문 생략용, 서버 통신 없음)
- `www/ios-native.js` — iOS에서만 켜지는 보조 모듈(안드로이드·웹에서는 아무 일도 안 함)
  1. **기록 이중 저장**: iOS는 공간이 모자라면 웹뷰 localStorage를 지울 수 있어서,
     저장할 때마다 같은 내용을 앱 폴더(`LIBRARY_NO_CLOUD/yakhyo-db.json`, iCloud 백업 제외)에도 씁니다.
     시작할 때 localStorage가 비어 있고 파일에 기록이 있으면 되살립니다. 초기화 버튼은 파일도 지웁니다.
  2. **백업·PDF 내보내기**: 공유 시트로 넘깁니다(파일 앱에 저장, 카톡, 메일 등).
  3. **약 알림**: 복용 시각마다 매일 반복 알림을 미리 예약해서 앱이 닫혀 있어도 울립니다
     (안드로이드판은 앱이 켜져 있을 때만). 알림을 끄면 예약도 지웁니다.
  4. **앱스토어 1차판 정리**: 시뮬 탭·분석 탭과 PHS 보고서의 후보안 비교를 숨깁니다
     (가이드라인 1.4.2 "약 용량 계산기"). 코드는 그대로 있고 화면에서만 막습니다.
- `package.json` — `@capacitor/ios`, `@capacitor/filesystem`, `@capacitor/share` 추가

## 맥에서 처음 한 번

1. App Store에서 **Xcode 26 이상** 설치 → 한 번 실행해 추가 구성요소 설치
2. 터미널: `xcode-select --install`
3. Node.js LTS 설치(nodejs.org)
4. 저장소 받기
   ```
   git clone https://github.com/luke777-cpu/parkinson.git
   cd parkinson
   git checkout claude/ios-app
   npm install
   npx cap sync ios
   npx cap open ios
   ```
5. Xcode가 열리면 왼쪽 **App** → **Signing & Capabilities** → Team에서 형 Apple 계정 선택
   - 개발자 등록 전이면 "Personal Team"(무료)으로 형 아이폰에 설치해 볼 수 있습니다. 7일마다 다시 설치해야 합니다.
6. 아이폰 11을 맥에 케이블로 연결 → 아이폰 **설정 → 개인정보 보호 및 보안 → 개발자 모드** 켜기
7. Xcode 위쪽에서 기기로 형 아이폰 고르고 ▶ 실행

## 아이폰에서 확인할 것

- [ ] 첫 화면 위쪽이 노치에 가리지 않는지
- [ ] 약 복용·상태 기록 → 앱 완전히 닫았다 다시 열어도 남아 있는지
- [ ] 설정 → 앱 알림 켜기 → 권한 허용 → 약 예약 시각에 앱을 닫아 둔 채 알림이 오는지
- [ ] 알림을 누르면 복용 확인 화면이 열리는지
- [ ] 설정 → 백업 내보내기 → 공유 시트가 뜨고 "파일에 저장"이 되는지
- [ ] 백업 불러오기(파일 앱에서 고르기)
- [ ] PHS 보고서 PDF 저장 → 공유 시트
- [ ] 아래 메뉴에 시뮬·분석 탭이 안 보이는지

## 코드 고친 뒤

`www/` 안을 고쳤으면 `npx cap copy ios`(플러그인을 바꿨으면 `npx cap sync ios`) 후 Xcode에서 다시 실행.

## 안드로이드 쪽 주의

`@capacitor/filesystem`, `@capacitor/share`가 package.json에 들어가서, 이 브랜치에서
`npx cap sync android`를 하면 안드로이드 앱에도 두 플러그인이 포함됩니다(안드로이드에서는 쓰지 않음, 동작 변화 없음).
안드로이드 출시는 지금처럼 android-app 브랜치에서 하면 됩니다.

## 앱스토어로 내기 (개발자 등록 뒤, 형이 정할 일)

1. Xcode Signing Team을 개발자 계정 팀으로 바꾸기
2. Product → Archive → Distribute App → App Store Connect
3. App Store Connect에서 앱 정보·개인정보 라벨·스크린샷·심사자 노트 입력 후 TestFlight → 심사 제출

## 다음 버전: 애플워치

같은 Xcode 프로젝트에 File → New → Target → watchOS → App → "Watch App for Existing iOS App"을 더해
같은 앱의 업데이트로 냅니다. 워치 화면은 SwiftUI, 떨림·이상운동증은 CMMovementDisorderManager.
