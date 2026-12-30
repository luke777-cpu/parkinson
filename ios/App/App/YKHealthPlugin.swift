import Foundation
import Capacitor

/// 웹 화면(www/health-cloud.js)에서 Capacitor.Plugins.YKHealth 로 부르는 앱 안 플러그인(건강 앱 읽기 전용).
/// MainViewController.capacitorDidLoad()에서 등록한다.
@objc(YKHealthPlugin)
public class YKHealthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "YKHealthPlugin"
    public let jsName = "YKHealth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "commit", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reset", returnType: CAPPluginReturnPromise)
    ]

    /// → { available, asked }
    @objc func getStatus(_ call: CAPPluginCall) {
        HealthReader.shared.status { st in call.resolve(st) }
    }

    /// 건강 앱 읽기 허락 창(처음 한 번만 뜬다. 바꾸려면 설정 → 건강 → 데이터 접근 및 기기)
    @objc func requestAuthorization(_ call: CAPPluginCall) {
        HealthReader.shared.requestAuthorization { ok, err in
            var r: [String: Any] = ["ok": ok]
            if let e = err { r["error"] = e }
            call.resolve(r)
        }
    }

    /// { max?: 종류마다 최대 개수(기본 2000) } → { items, anchors, more }
    @objc func fetch(_ call: CAPPluginCall) {
        let maxPerKind = min(max(call.getInt("max") ?? 2000, 100), 5000)
        HealthReader.shared.fetch(maxPerKind: maxPerKind) { r in call.resolve(r) }
    }

    /// { anchors: { kind: base64 } } → { saved }
    @objc func commit(_ call: CAPPluginCall) {
        var anchors: [String: String] = [:]
        for (k, v) in call.getObject("anchors") ?? [:] {
            if let s = v as? String { anchors[k] = s }
        }
        call.resolve(["saved": HealthReader.shared.commit(anchors)])
    }

    @objc func reset(_ call: CAPPluginCall) {
        HealthReader.shared.reset()
        call.resolve(["ok": true])
    }
}
