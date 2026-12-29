import Foundation
import CoreMotion

/// CMSensorRecorder로 50Hz 가속도를 몰래(앱이 꺼져 있어도) 기록하고, 나중에 읽어 1분 지표로 바꾼다.
/// 애플 허가가 필요 없다. 애플 문서 기준 제약:
/// - recordAccelerometer(forDuration:) 한 번에 최대 12시간(43,200초)
/// - 기록된 원자료는 최대 3일 동안만 읽을 수 있다
/// - Info.plist에 NSMotionUsageDescription이 없으면 앱이 죽는다
final class AccelerometerSource: MotionSource {
    let kind = "acc"
    let title = "가속도 원자료(추정)"

    private let recorder = CMSensorRecorder()
    private let defaults = UserDefaults.standard
    private let untilKey = "yk.acc.recordingUntil"
    static let maxDuration: TimeInterval = 12 * 3600
    static let keepDays: TimeInterval = 3 * 24 * 3600
    /// 남은 시간이 이보다 적으면 새로 늘린다.
    /// 12-29: 예전 6시간이면 앱이 깨어도 대부분 늘리지 않아, 앱이 12시간 넘게 안 깨면 기록이 끊겼다.
    /// 이제 마지막으로 늘린 지 1시간만 지나도 앱이 깰 때마다 다시 12시간으로 늘린다.
    static let renewWhenLeft: TimeInterval = 11 * 3600
    /// 원자료가 막 들어온 앞부분은 아직 못 읽을 수 있어 비워 둔다
    static let settleDelay: TimeInterval = 3 * 60
    /// 한 번에 읽는 길이(너무 길면 느리다)
    static let chunk: TimeInterval = 10 * 60

    var isAvailable: Bool { CMSensorRecorder.isAccelerometerRecordingAvailable() }

    var recordingUntil: Date? {
        let t = defaults.double(forKey: untilKey)
        return t > 0 ? Date(timeIntervalSince1970: t) : nil
    }

    func ensureRecording(force: Bool) {
        guard isAvailable else { return }
        let now = Date()
        if !force, !Self.shouldRenew(until: recordingUntil, now: now) { return }
        recorder.recordAccelerometer(forDuration: Self.maxDuration)
        defaults.set(now.addingTimeInterval(Self.maxDuration).timeIntervalSince1970, forKey: untilKey)
    }

    /// 늘릴 때인가(기록이 없거나, 끝났거나, 남은 시간이 renewWhenLeft보다 적을 때)
    static func shouldRenew(until: Date?, now: Date) -> Bool {
        guard let until else { return true }
        return until.timeIntervalSince(now) <= renewWhenLeft
    }

    func latestReadable(now: Date) -> Date { now.addingTimeInterval(-Self.settleDelay).minuteFloor }

    func earliestReadable(now: Date) -> Date {
        // 3일 끝자락은 지워지는 중일 수 있어 10분 여유를 둔다
        now.addingTimeInterval(-Self.keepDays + 10 * 60).minuteFloor
    }

    func minutes(from: Date, to: Date, deadline: Date) async -> (minutes: [WatchMinute], processedUntil: Date) {
        let recorder = self.recorder
        return await withCheckedContinuation { cont in
            DispatchQueue.global(qos: .utility).async {
                var out: [WatchMinute] = []
                var cursor = from.minuteFloor
                let end = to.minuteFloor
                while cursor < end && Date() < deadline {
                    let chunkEnd = min(end, cursor.addingTimeInterval(Self.chunk))
                    out.append(contentsOf: Self.readChunk(recorder, from: cursor, to: chunkEnd))
                    cursor = chunkEnd
                }
                cont.resume(returning: (out, cursor))
            }
        }
    }

    /// [from, to) 를 읽어 분마다 가속도 크기를 모은 뒤 TremorMath로 지표를 만든다.
    private static func readChunk(_ recorder: CMSensorRecorder, from: Date, to: Date) -> [WatchMinute] {
        guard let list = recorder.accelerometerData(from: from, to: to) else { return [] }
        var buckets: [Int64: [Double]] = [:]
        for item in list {
            guard let d = item as? CMRecordedAccelerometerData else { continue }
            let a = d.acceleration
            let mag = (a.x * a.x + a.y * a.y + a.z * a.z).squareRoot()
            let minute = Int64((d.startDate.timeIntervalSince1970 / 60).rounded(.down))
            buckets[minute, default: []].append(mag)
        }
        return buckets.keys.sorted().compactMap { minute in
            guard let f = TremorMath.features(magnitudes: buckets[minute] ?? []) else { return nil }
            return WatchMinute(t: minute * 60_000, src: "acc", act: round4(f.act), trem: round1(f.trem),
                               tremAmp: round4(f.tremAmp), dysk: nil, unk: nil, n: f.n)
        }
    }
}

/// CMSensorDataList를 for-in으로 돌 수 있게 한다(애플 예제와 같은 방법).
extension CMSensorDataList: @retroactive Sequence {
    public func makeIterator() -> NSFastEnumerationIterator { NSFastEnumerationIterator(self) }
}

func round1(_ v: Double) -> Double { (v * 10).rounded() / 10 }
func round4(_ v: Double) -> Double { (v * 10_000).rounded() / 10_000 }
