iOS 보조 모듈(www/ios-native.js) 동작 시험 — jsdom으로 Capacitor 플러그인을 흉내 내서 돌린다.

    cd www && python3 -m http.server 8765 &
    cd ios/test && npm i jsdom@26 && node run.js ../../www

2026-12-21 결과: 28개 전부 통과(iOS 저장 이중화·되살리기·초기화·매일 알림·공유 시트·탭 숨김, 안드로이드·웹 영향 없음).
