import Foundation
import Capacitor

/// 웹 화면(www/watch-bridge.js)에서 Capacitor.Plugins.YKWatch 로 부르는 앱 안 플러그인.
/// MainViewController.capacitorDidLoad()에서 등록한다.
@objc(YKWatchPlugin)
public class YKWatchPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "YKWatchPlugin"
    public let jsName = "YKWatch"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getMinutes", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestSync", returnType: CAPPluginReturnPromise)
    ]

    private var observer: NSObjectProtocol?

    override public func load() {
        observer = NotificationCenter.default.addObserver(forName: WatchReceiver.didReceive, object: nil, queue: .main) { [weak self] note in
            let n = (note.userInfo?["count"] as? Int) ?? 0
            self?.notifyListeners("minutes", data: ["count": n])
        }
    }

    deinit {
        if let o = observer { NotificationCenter.default.removeObserver(o) }
    }

    /// { since: ms, until?: ms } → { minutes: [...] }
    @objc func getMinutes(_ call: CAPPluginCall) {
        let since = Int64(call.getDouble("since") ?? 0)
        let until = Int64(call.getDouble("until") ?? 9.0e15)
        let list = WatchReceiver.shared.minutes(since: since, until: until).map { $0.jsObject }
        call.resolve(["minutes": list])
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        call.resolve(WatchReceiver.shared.status())
    }

    @objc func requestSync(_ call: CAPPluginCall) {
        call.resolve(["sent": WatchReceiver.shared.requestSync()])
    }
}
