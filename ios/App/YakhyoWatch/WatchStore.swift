import Foundation
import SwiftUI
import WatchKit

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

    /// 기록 켜기/늘리기(버튼)
    func startRecording() {
        source.ensureRecording()
        recordingUntil = source.recordingUntil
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
