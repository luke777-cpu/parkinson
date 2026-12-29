import Foundation
import SwiftUI
import WatchKit
import UserNotifications
import WatchConnectivity

/// 시계 앱의 일 순서: 기록 켜 두기 → 밀린 원자료를 1분 지표로 바꾸기 → 아이폰에 보내기.
/// 앱을 열 때, 백그라운드 새로 고침 때, 아이폰이 부탁할 때 같은 runCycle을 돈다.
@MainActor
final class WatchStore: ObservableObject {
    static let shared = WatchStore()
    static let refreshID = "yk-sync"

    @Published private(set) var sourceTitle = ""
    @Published private(set) var recordingUntil: Date?
    @Published private(set) var processedUntil: Date?
    @Published private(set) var lastSent: Date?
    @Published private(set) var pendingCount = 0
    @Published private(set) var lastHourTremorMinutes: Int?
    @Published private(set) var lastHourMinutes = 0
    @Published private(set) var busy = false
    @Published private(set) var message: String?

    private let source: MotionSource
    private let defaults = UserDefaults.standard
    private let cursorKey = "yk.cursor"
    private let sentKey = "yk.lastSent"
    private var pending: [WatchMinute] = []
    private var recent: [WatchMinute] = []   // 화면에 보일 최근 1시간
    private var running = false

    private init() {
        source = SourcePicker.make()
        sourceTitle = source.title
        pending = Self.loadPending()
        pendingCount = pending.count
        let c = defaults.double(forKey: cursorKey)
        processedUntil = c > 0 ? Date(timeIntervalSince1970: c) : nil
        let s = defaults.double(forKey: sentKey)
        lastSent = s > 0 ? Date(timeIntervalSince1970: s) : nil
        recordingUntil = source.recordingUntil
        PhoneLink.shared.activate()
        NotificationCenter.default.addObserver(forName: PhoneLink.syncRequested, object: nil, queue: .main) { _ in
            Task { @MainActor in await WatchStore.shared.runCycle(budget: 20) }
        }
    }

    var isAvailable: Bool { source.isAvailable }

    /// 기록 켜기/늘리기. 버튼은 force(언제나 지금부터 12시간), 자동은 남은 시간이 11시간 이하일 때만.
    func startRecording(force: Bool = false) {
        source.ensureRecording(force: force)
        recordingUntil = source.recordingUntil
        RecordingReminder.schedule(until: recordingUntil)
        if processedUntil == nil {
            // 처음이면 지금부터 읽는다(그 앞에는 원자료가 없다)
            let now = Date().minuteFloor
            processedUntil = now
            defaults.set(now.timeIntervalSince1970, forKey: cursorKey)
        }
    }

    /// budget 초 안에서 할 수 있는 만큼 처리하고 보낸다.
    func runCycle(budget: TimeInterval) async {
        guard !running else { return }
        running = true; busy = true
        defer { running = false; busy = false }

        guard source.isAvailable else { message = "이 시계에서는 기록을 쓸 수 없어요"; return }
        startRecording()

        let now = Date()
        let from = max(processedUntil ?? now, source.earliestReadable(now: now))
        let to = source.latestReadable(now: now)
        if from < to {
            let result = await source.minutes(from: from, to: to, deadline: Date().addingTimeInterval(budget))
            pending.append(contentsOf: result.minutes)
            recent = (recent + result.minutes).filter { $0.t >= now.addingTimeInterval(-3600).epochMs }
            processedUntil = result.processedUntil
            defaults.set(result.processedUntil.timeIntervalSince1970, forKey: cursorKey)
            updateSummary()
        }

        if PhoneLink.shared.send(pending) {
            if !pending.isEmpty {
                lastSent = Date()
                defaults.set(lastSent!.timeIntervalSince1970, forKey: sentKey)
            }
            pending.removeAll()
            message = nil
        } else if !pending.isEmpty {
            message = "아이폰 연결을 기다리는 중"
        }
        pendingCount = pending.count
        Self.savePending(pending)
    }

    /// 시계 화면이 켜질 때
    static func foregroundCycle() async {
        await shared.runCycle(budget: 20)
        shared.scheduleNextRefresh()
    }

    /// 백그라운드 새로 고침 때(시계가 주는 시간이 짧다)
    static func backgroundCycle() async {
        await shared.runCycle(budget: 8)
        shared.scheduleNextRefresh()
    }

    /// 아이폰이 transferUserInfo로 "sync"를 보내 시계 앱을 깨웠을 때.
    /// 시스템이 받을 것을 다 넘겨줄 때까지(최대 몇 초) 기다렸다가 끝낸다.
    static func connectivityCycle() async {
        PhoneLink.shared.activate()
        await shared.runCycle(budget: 8)
        shared.scheduleNextRefresh()
        var waited = 0
        while WCSession.isSupported(), WCSession.default.hasContentPending, waited < 10 {
            try? await Task.sleep(nanoseconds: 500_000_000)
            waited += 1
        }
    }

    /// 다음 백그라운드 새로 고침 예약(시계가 정하는 대로 대략 30분 뒤)
    func scheduleNextRefresh() {
        WKApplication.shared().scheduleBackgroundRefresh(
            withPreferredDate: Date(timeIntervalSinceNow: 30 * 60),
            userInfo: Self.refreshID as NSString
        ) { _ in }
    }

    private func updateSummary() {
        lastHourMinutes = recent.count
        lastHourTremorMinutes = recent.isEmpty ? nil : recent.filter { ($0.trem ?? 0) >= 50 }.count
    }

    // MARK: 아직 못 보낸 분 저장(앱이 꺼져도 남게)
    private static var pendingURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("yk-pending.json")
    }

    private static func loadPending() -> [WatchMinute] {
        guard let d = try? Data(contentsOf: pendingURL) else { return [] }
        return (try? JSONDecoder().decode([WatchMinute].self, from: d)) ?? []
    }

    private static func savePending(_ p: [WatchMinute]) {
        let url = pendingURL
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        // 3일보다 오래된 건 버린다(아이폰이 그동안 한 번도 안 붙은 경우)
        let cutoff = Date().addingTimeInterval(-3 * 24 * 3600).epochMs
        let keep = p.filter { $0.t >= cutoff }
        if let d = try? JSONEncoder().encode(keep) { try? d.write(to: url, options: .atomic) }
    }
}

/// 기록이 끝나기 30분 전에 시계 알림을 띄운다. 누르면 앱이 열리고 → 기록이 다시 12시간으로 늘어난다.
/// 앱이 깰 때마다 새 끝 시각으로 다시 잡으므로, 계속 이어지고 있으면 알림은 울리지 않는다.
/// (12-29 끊김: CMSensorRecorder는 한 번에 12시간까지만 기록하고, 늘리는 건 앱이 돌 때뿐이다.)
enum RecordingReminder {
    static let id = "yk.recording.ending"
    static let lead: TimeInterval = 30 * 60
    private static let askedKey = "yk.notif.asked"

    /// 알림 시각. 끝이 없거나 이미 30분 안쪽이면 nil(지금 막 늘렸으면 생기지 않는다)
    static func fireDate(until: Date?, now: Date = Date()) -> Date? {
        guard let until else { return nil }
        let at = until.addingTimeInterval(-lead)
        return at > now.addingTimeInterval(60) ? at : nil
    }

    static func schedule(until: Date?) {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [id])
        guard let at = fireDate(until: until) else { return }
        let add = {
            let content = UNMutableNotificationContent()
            content.title = "약효일지 기록이 곧 끝나요"
            content.body = "눌러서 열면 12시간 더 이어서 기록해요."
            content.sound = .default
            let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: at)
            let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
            center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
        }
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                add()
            case .notDetermined:
                // 처음 한 번만 묻는다
                guard !UserDefaults.standard.bool(forKey: askedKey) else { return }
                UserDefaults.standard.set(true, forKey: askedKey)
                center.requestAuthorization(options: [.alert, .sound]) { ok, _ in if ok { add() } }
            default:
                break
            }
        }
    }
}
