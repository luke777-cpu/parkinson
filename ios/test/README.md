iOS 보조 모듈(www/ios-native.js) 동작 시험 — jsdom으로 Capacitor 플러그인을 흉내 내서 돌린다.

    cd www && python3 -m http.server 8765 &
    cd ios/test && npm i jsdom@26 && node run.js ../../www

2026-12-21 결과: 28개 전부 통과(iOS 저장 이중화·되살리기·초기화·매일 알림·공유 시트·탭 숨김, 안드로이드·웹 영향 없음).

애플워치 연동 시험(www/watch-bridge.js, 떨림 계산 기준 구현):

    cd ios/test && node watch-run.js ../../www

2026-12-22 결과: 35개 전부 통과. 기존 run.js 28개도 그대로 통과.

애플워치 요약 서버 올리기(www/watch-cloud.js, 설정 카드·로그인·동의·올리기·끄기, 가짜 서버):

    cd ios/test && node watch-cloud-run.js ../../www

2026-12-25 결과: 28개 전부 통과(빌드 4: 동의 체크박스 크기·스위치 안내·칸 제목 고침). 기존 run.js 28개, watch-run.js 35개도 그대로 통과.

건강 앱 자료 서버 올리기(www/health-cloud.js, 설정 카드·동의·허락 창·올리기·앵커·끄기, 가짜 서버·가짜 YKHealth):

    cd ios/test && node health-cloud-run.js ../../www

2026-12-31 결과: 35개 전부 통과. 기존 watch-cloud-run.js 28개, run.js 28개, watch-run.js 35개도 그대로 통과.

수면 → 일지 토글·동기화(www/health-cloud.js)와 곡선 아래 건강 앱 층(www/health-layer.js), 패키지 없이:

    cd ios/test && TZ=Asia/Seoul node health-sleep-layer-run.js ../../www

2026-12-31 결과: 30개 전부 통과. GitHub 빌드에서도 돈다.
2026-12-31 반영: 형 "반영해" → 테스트플라이트 빌드(수면을 일지에 자동 기록·곡선 아래 건강 앱 층).
2026-12-31 고침 반영: 형 "올려" → 테스트플라이트 빌드(수면 토글 두 번 눌림 고침).
2026-12-31 기록 탭 '건강 앱 자동' 수면 줄: 형 "보이게 해" → 테스트플라이트. 시험 41개.
