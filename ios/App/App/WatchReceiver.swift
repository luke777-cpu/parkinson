import Foundation
import WatchConnectivity

/// 아이폰 쪽 시계 수신기. 앱이 시작될 때(AppDelegate) 켜진다.
/// 웹 화면이 안 떠 있어도 받은 분 요약을 앱 폴더 파일에 쌓아 두고,
/// 웹 화면은 YKWatchPlugin을 통해 꺼내 간다. 서버로는 아무것도 올리지 않는다.
///
/// 약효일지 기록(localStorage의 yakhyo_log_v1)과는 따로 둔다 → 기존 기록 형식·백업 파일은 그대로.
final class WatchReceiver: NSObject, WCSessionDelegate {
    static let shared = WatchReceiver()
    static let didReceive = Notification.Name("YKWatchDidReceive")
    /// 30일 지난 것은 지운다
    static let keepMs: Int64 = 30 * 24 * 3600 * 1000

    private let queue = DispatchQueue(label: "kr.parkinson.watch.store")
    private var cache: [WatchMinute]?
    private(set) var lastReceived: Date?

    private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }

    func activate() {
        guard let s = session else { return }
        s.delegate = self
        s.activate()
    }

    // MARK: 웹 화면에서 부르는 것
    func minutes(since: Int64, until: Int64) -> [WatchMinute] {
        queue.sync { load().filter { $0.t >= since && $0.t < until } }
    }

    func status() -> [String: Any] {
        var o: [String: Any] = ["supported": session != nil]
        if let s = session {
            o["paired"] = s.isPaired
            o["installed"] = s.isWatchAppInstalled
            o["reachable"] = s.isReachable
        }
        let all = queue.sync { load() }
        o["count"] = all.count
        if let last = all.last { o["lastMinute"] = Double(last.t) }
        if let r = lastReceived { o["lastReceived"] = r.timeIntervalSince1970 * 1000 }
        return o
    }

    /// "지금 처리해서 보내 줘". 시계가 닿으면 바로(sendMessage), 안 닿으면 transferUserInfo로 줄 세워
    /// 시계 앱을 백그라운드로 깨운다(깨면 기록도 12시간으로 늘린다). 줄이 쌓이지 않게 30분에 한 번만.
    @discardableResult
    func requestSync() -> Bool {
        guard let s = session, s.activationState == .activated else { return false }
        if s.isReachable {
            s.sendMessage(["cmd": "sync"], replyHandler: nil, errorHandler: nil)
            return true
        }
        guard s.isPaired, s.isWatchAppInstalled else { return false }
        let now = Date()
        if let last = lastQueuedSync, now.timeIntervalSince(last) < 30 * 60 { return false }
        let alreadyQueued = s.outstandingUserInfoTransfers.contains { ($0.userInfo["cmd"] as? String) == "sync" }
        if !alreadyQueued { s.transferUserInfo(["cmd": "sync"]) }
        lastQueuedSync = now
        return true
    }
    private var lastQueuedSync: Date?

    // MARK: 저장
    private static var fileURL: URL {
        let dir = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("NoCloud", isDirectory: true)
        return dir.appendingPathComponent("yakhyo-watch-minutes.json")
    }

    /// queue 안에서만 부른다
    private func load() -> [WatchMinute] {
        if let c = cache { return c }
        let list = (try? Data(contentsOf: Self.fileURL))
            .flatMap { try? JSONDecoder().decode([WatchMinute].self, from: $0) } ?? []
        cache = list
        return list
    }

    /// 같은 분·같은 출처는 새 값으로 덮고, 시간순 정렬, 30일 넘은 건 버린다. queue 안에서만.
    private func merge(_ incoming: [WatchMinute]) -> Int {
        var byKey: [String: WatchMinute] = [:]
        for m in load() { byKey["\(m.t)|\(m.src)"] = m }
        for m in incoming { byKey["\(m.t)|\(m.src)"] = m }
        let cutoff = Int64(Date().timeIntervalSince1970 * 1000) - Self.keepMs
        let list = byKey.values.filter { $0.t >= cutoff }.sorted { $0.t == $1.t ? $0.src < $1.src : $0.t < $1.t }
        cache = list
        var url = Self.fileURL
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let d = try? JSONEncoder().encode(list) {
            try? d.write(to: url, options: .atomic)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true      // ios-native.js 기록 복사본과 같은 원칙(iCloud 백업 제외)
            try? url.setResourceValues(rv)
        }
        return incoming.count
    }

    // MARK: WCSessionDelegate
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        // 앱을 새로 켤 때도 시계를 한 번 깨운다(돌아올 때는 watch-bridge.js가 부탁한다)
        if activationState == .activated { DispatchQueue.main.async { self.requestSync() } }
    }
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }   // 시계를 바꿨을 때

    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        guard let minutes = WatchMinute.decode(payload: userInfo), !minutes.isEmpty else { return }
        let n = queue.sync { merge(minutes) }
        lastReceived = Date()
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: Self.didReceive, object: nil, userInfo: ["count": n])
        }
    }
}
