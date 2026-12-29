import Foundation
import CoreMotion

// 애플 Movement Disorder API(CMMovementDisorderManager) 경로.
// 애플이 엔타이틀먼트(com.apple.developer.health-movement-disorder)를 허가해 주기 전에는
// 빌드에서 빠져 있다. 켜는 방법은 ios/README-watch.md "떨림 API 켜기" 참고.
//
// 애플 문서 기준:
// - watchOS 5 이상, 시계 단독 API
// - monitorKinesias(forDuration:) 한 번에 최대 7일, 결과도 시계에 7일만 남는다
// - 실시간 계산이 아니라 시계가 틈틈이 처리한다 → lastProcessedDate() 까지만 읽는다
// - 안정 시 떨림(3~7Hz)과 무도병형 이상운동증만 본다. 근긴장이상은 안 본다.
// - 증상이 더 심한 쪽 팔에 차야 한다
#if YK_MOVEMENT_DISORDER
final class MovementDisorderSource: MotionSource {
    let kind = "mda"
    let title = "애플 떨림·이상운동증"

    private let manager = CMMovementDisorderManager()
    static let maxDuration: TimeInterval = 7 * 24 * 3600
    static let renewWhenLeft: TimeInterval = 2 * 24 * 3600

    var isAvailable: Bool {
        CMMovementDisorderManager.isAvailable() && CMMovementDisorderManager.authorizationStatus() != .denied
            && CMMovementDisorderManager.authorizationStatus() != .restricted
    }

    var recordingUntil: Date? { manager.monitorKinesiasExpirationDate() }

    func ensureRecording(force: Bool) {
        let now = Date()
        if !force, let until = recordingUntil, until.timeIntervalSince(now) > Self.renewWhenLeft { return }
        manager.monitorKinesias(forDuration: Self.maxDuration)
    }

    func latestReadable(now: Date) -> Date { (manager.lastProcessedDate() ?? now.addingTimeInterval(-3600)).minuteFloor }

    func earliestReadable(now: Date) -> Date { now.addingTimeInterval(-Self.maxDuration + 3600).minuteFloor }

    func minutes(from: Date, to: Date, deadline: Date) async -> (minutes: [WatchMinute], processedUntil: Date) {
        let end = min(to, latestReadable(now: Date()))
        guard from < end else { return ([], from) }
        async let tremor = queryTremor(from: from, to: end)
        async let dysk = queryDysk(from: from, to: end)
        let (tr, dk) = await (tremor, dysk)
        guard let tr, let dk else { return ([], from) }   // 오류면 커서를 움직이지 않는다

        var byMinute: [Int64: WatchMinute] = [:]
        for r in tr {
            let t = r.startDate.minuteFloor.epochMs
            var m = byMinute[t] ?? WatchMinute(t: t, src: kind)
            let known = pct(r.percentSlight) + pct(r.percentMild) + pct(r.percentModerate) + pct(r.percentStrong)
            m.trem = round1(min(100, known))
            m.unk = round1(pct(r.percentUnknown))
            byMinute[t] = m
        }
        for r in dk {
            let t = r.startDate.minuteFloor.epochMs
            var m = byMinute[t] ?? WatchMinute(t: t, src: kind)
            m.dysk = round1(pct(r.percentLikely))
            byMinute[t] = m
        }
        let out = byMinute.keys.sorted().compactMap { byMinute[$0] }
        return (out, end)
    }

    /// 애플 결과는 0~1 비율로 온다. 혹시 0~100으로 오면 그대로 쓴다.
    private func pct(_ v: Float) -> Double {
        let d = Double(v)
        return d > 1.0001 ? d : d * 100
    }

    private func queryTremor(from: Date, to: Date) async -> [CMTremorResult]? {
        await withCheckedContinuation { cont in
            manager.queryTremor(from: from, to: to) { results, error in
                cont.resume(returning: error == nil ? results : nil)
            }
        }
    }

    private func queryDysk(from: Date, to: Date) async -> [CMDyskineticSymptomResult]? {
        await withCheckedContinuation { cont in
            manager.queryDyskineticSymptom(from: from, to: to) { results, error in
                cont.resume(returning: error == nil ? results : nil)
            }
        }
    }
}
#endif
