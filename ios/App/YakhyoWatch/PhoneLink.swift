import Foundation
import WatchConnectivity

/// 시계 → 아이폰 전달. transferUserInfo는 아이폰이 멀리 있거나 앱이 꺼져 있어도
/// 시스템이 줄 세워 두었다가 순서대로 넘겨 준다(앱이 지워지지 않는 한).
final class PhoneLink: NSObject, WCSessionDelegate {
    static let shared = PhoneLink()
    /// 아이폰이 "지금 보내 줘"라고 할 때
    static let syncRequested = Notification.Name("YKSyncRequested")
    static let batchSize = 240

    private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }

    func activate() {
        guard let s = session, s.activationState != .activated else { return }
        s.delegate = self
        s.activate()
    }

    var isReady: Bool { session?.activationState == .activated }

    /// 보냈으면 true. 세션이 아직 안 열렸으면 false(호출한 쪽이 다음에 다시 보낸다).
    @discardableResult
    func send(_ minutes: [WatchMinute]) -> Bool {
        guard let s = session, s.activationState == .activated else { activate(); return false }
        guard !minutes.isEmpty else { return true }
        var i = 0
        while i < minutes.count {
            let batch = Array(minutes[i..<min(i + Self.batchSize, minutes.count)])
            s.transferUserInfo(WatchMinute.payload(batch))
            i += Self.batchSize
        }
        return true
    }

    /// 아직 아이폰으로 넘어가지 않고 줄 서 있는 묶음 수
    var queuedTransfers: Int { session?.outstandingUserInfoTransfers.count ?? 0 }

    // MARK: WCSessionDelegate
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {}

    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        if (message["cmd"] as? String) == "sync" {
            NotificationCenter.default.post(name: Self.syncRequested, object: nil)
        }
    }

    /// 아이폰이 시계가 안 닿을 때 transferUserInfo로 보낸 "sync". 시계 앱을 백그라운드로 깨운다.
    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        if (userInfo["cmd"] as? String) == "sync" {
            NotificationCenter.default.post(name: Self.syncRequested, object: nil)
        }
    }
}
