import Foundation

/// 시계가 1분마다 만드는 요약 한 줄. 시계(YakhyoWatch)와 아이폰(App) 두 타깃이 같이 쓴다.
/// 아이폰에서는 그대로 JSON으로 웹 화면(www/watch-bridge.js)에 넘긴다.
///
/// src
/// - "acc": CMSensorRecorder 가속도 원자료로 우리가 계산한 값(검증 안 된 추정치)
/// - "mda": 애플 CMMovementDisorderManager 결과(애플 허가 뒤에만 켜짐)
struct WatchMinute: Codable, Equatable {
    /// 그 분의 시작 시각, 1970년부터 밀리초
    var t: Int64
    var src: String
    /// 움직임 양: 가속도 크기의 1분 RMS(g). acc에서만.
    var act: Double?
    /// 떨림이 있었던 비율(0~100%). acc는 5초 창 중 3~7Hz가 주된 창의 비율, mda는 slight~strong 합.
    var trem: Double?
    /// 떨림 창의 대역 RMS 중앙값(g). acc에서만.
    var tremAmp: Double?
    /// 이상운동증 가능성 높음 비율(0~100%). mda에서만.
    var dysk: Double?
    /// 판단 불가 비율(0~100%). mda에서만.
    var unk: Double?
    /// 이 분에 들어간 표본 수(acc)
    var n: Int?

    static let payloadKind = "yk-watch-minutes"
    static let payloadVersion = 1

    /// WCSession.transferUserInfo로 보낼 사전. 값은 JSON Data 하나라 속성 목록 규칙에 맞는다.
    static func payload(_ minutes: [WatchMinute]) -> [String: Any] {
        let data = (try? JSONEncoder().encode(minutes)) ?? Data("[]".utf8)
        return ["kind": payloadKind, "v": payloadVersion, "minutes": data]
    }

    static func decode(payload: [String: Any]) -> [WatchMinute]? {
        guard (payload["kind"] as? String) == payloadKind,
              let data = payload["minutes"] as? Data else { return nil }
        return try? JSONDecoder().decode([WatchMinute].self, from: data)
    }

    /// 웹 화면으로 넘길 사전(nil 값은 뺀다)
    var jsObject: [String: Any] {
        var o: [String: Any] = ["t": Double(t), "src": src]
        if let act { o["act"] = act }
        if let trem { o["trem"] = trem }
        if let tremAmp { o["tremAmp"] = tremAmp }
        if let dysk { o["dysk"] = dysk }
        if let unk { o["unk"] = unk }
        if let n { o["n"] = n }
        return o
    }
}
