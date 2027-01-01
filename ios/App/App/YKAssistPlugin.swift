import Foundation
import UIKit
import Capacitor

/// 비서 명령(www/assist.js)이 부르는 앱 안 플러그인 — 2027-01-01.
/// 서버(회원판)에 쌓인 명령을 웹 화면이 가져오고, 기기에서만 할 수 있는 일만 여기서 한다.
///  - deviceInfo: 배터리·충전·기기 종류·앱 판(명령 device_status)
///  - setKeepAwake: 화면 자동 잠금 끄기/켜기(아이패드를 충전기에 꽂아 두고 바로 받는 모드). 앱이 화면에 있을 때만 효과.
///  - runShortcut: 단축어 앱의 x-callback-url로 회원이 허락한 단축어를 실행. 끝나면 단축어 앱이
///    yakhyoassist://shortcut?id=…&r=success|cancel|error(&result=…|&errorMessage=…) 로 이 앱을 다시 열고,
///    그 결과를 "shortcutResult" 이벤트로 웹 화면에 넘긴다. 어떤 단축어를 허락할지는 웹 화면(회원 설정)이 정한다.
/// 메시지 보내기·전화·결제 같은 일은 이 플러그인에 없다.
@objc(YKAssistPlugin)
public class YKAssistPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "YKAssistPlugin"
    public let jsName = "YKAssist"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "deviceInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setKeepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "runShortcut", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeResults", returnType: CAPPluginReturnPromise)
    ]

    static let scheme = "yakhyoassist"
    /// 웹 화면이 아직 못 받은 단축어 결과(웹 화면이 새로 읽힌 경우 대비). 최대 20개.
    private var pendingResults: [[String: Any]] = []

    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(handleOpenURL(_:)),
                                               name: Notification.Name.capacitorOpenURL, object: nil)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    /// → { kind: iphone|ipad|other, model, system, battery?(0~100), batteryState, lowPower, keepAwake, appVersion }
    @objc func deviceInfo(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let d = UIDevice.current
            d.isBatteryMonitoringEnabled = true
            // 아이폰 전용 앱을 아이패드에서 돌리면 idiom이 phone으로 나오므로 model로 가린다
            let kind: String = d.model.hasPrefix("iPad") ? "ipad" : (d.model.hasPrefix("iPhone") ? "iphone" : "other")
            let state: String
            switch d.batteryState {
            case .charging: state = "charging"
            case .full: state = "full"
            case .unplugged: state = "unplugged"
            default: state = "unknown"
            }
            let info = Bundle.main.infoDictionary
            let ver = (info?["CFBundleShortVersionString"] as? String) ?? "0"
            let build = (info?["CFBundleVersion"] as? String) ?? "0"
            var r: [String: Any] = [
                "kind": kind,
                "model": d.model,
                "system": "\(d.systemName) \(d.systemVersion)",
                "batteryState": state,
                "lowPower": ProcessInfo.processInfo.isLowPowerModeEnabled,
                "keepAwake": UIApplication.shared.isIdleTimerDisabled,
                "appVersion": "\(ver) (\(build))"
            ]
            if d.batteryLevel >= 0 { r["battery"] = Int((d.batteryLevel * 100).rounded()) }
            call.resolve(r)
        }
    }

    /// { on: Bool } → { on }
    @objc func setKeepAwake(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
            call.resolve(["on": on])
        }
    }

    /// { id: 명령 id, name: 단축어 이름, input?: 넘길 글 } → { opened }
    @objc func runShortcut(_ call: CAPPluginCall) {
        guard let id = call.getString("id"),
              id.range(of: "^[A-Za-z0-9-]{8,64}$", options: .regularExpression) != nil,
              let name = call.getString("name"), !name.isEmpty, name.count <= 60 else {
            call.reject("BAD_ARGS")
            return
        }
        var parts: [String] = ["name=" + Self.enc(name)]
        if let text = call.getString("input"), !text.isEmpty {
            parts.append("input=text")
            parts.append("text=" + Self.enc(String(text.prefix(500))))
        }
        let back = "\(Self.scheme)://shortcut?id=\(id)&r="
        parts.append("x-success=" + Self.enc(back + "success"))
        parts.append("x-cancel=" + Self.enc(back + "cancel"))
        parts.append("x-error=" + Self.enc(back + "error"))
        guard let url = URL(string: "shortcuts://x-callback-url/run-shortcut?" + parts.joined(separator: "&")) else {
            call.reject("BAD_URL")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { opened in
                call.resolve(["opened": opened])
            }
        }
    }

    /// 아직 웹 화면이 못 받은 결과를 모두 넘기고 비운다 → { results: [...] }
    @objc func takeResults(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let r = self.pendingResults
            self.pendingResults = []
            call.resolve(["results": r])
        }
    }

    @objc private func handleOpenURL(_ note: Notification) {
        var url: URL?
        if let o = note.object as? [String: Any] { url = o["url"] as? URL }
        if url == nil { url = note.userInfo?["url"] as? URL }
        guard let u = url, u.scheme?.lowercased() == Self.scheme, u.host == "shortcut",
              let comps = URLComponents(url: u, resolvingAgainstBaseURL: false) else { return }
        var q: [String: String] = [:]
        for item in comps.queryItems ?? [] where q[item.name] == nil {
            q[item.name] = item.value ?? ""
        }
        guard let id = q["id"], id.range(of: "^[A-Za-z0-9-]{8,64}$", options: .regularExpression) != nil else { return }
        var r: [String: Any] = ["id": id, "status": q["r"] ?? "unknown"]
        if let out = q["result"] { r["output"] = String(out.prefix(2000)) }
        if let err = q["errorMessage"] { r["error"] = String(err.prefix(200)) }
        DispatchQueue.main.async {
            self.pendingResults.append(r)
            if self.pendingResults.count > 20 { self.pendingResults.removeFirst(self.pendingResults.count - 20) }
            self.notifyListeners("shortcutResult", data: r)
        }
    }

    /// 쿼리 값 인코딩: 영숫자(ASCII)와 -._~ 만 그대로, 나머지는 모두 %XX
    private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
    private static func enc(_ s: String) -> String {
        return s.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }
}
