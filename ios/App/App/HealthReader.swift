import Foundation
import HealthKit

/// 아이폰 건강 앱(HealthKit) 자료를 읽어 회원판에 올릴 모양({k, s, e, v, l?, d?})으로 바꾼다. 읽기만 하고 쓰지 않는다.
///
/// - 종류마다 HKAnchoredObjectQuery 앵커(어디까지 읽었는지)를 둔다. 시계가 늦게 넘긴 자료(아침에 들어오는 수면 등)도
///   날짜와 상관없이 다음 읽기에 나온다.
/// - 앵커는 웹 화면(www/health-cloud.js)이 서버에 올린 뒤 commit 해야 앞으로 간다. 올리다 끊기면 같은 것을 다시 읽는다
///   (서버는 같은 (종류, 시작, 라벨)을 덮어쓰므로 줄이 늘지 않는다).
/// - 걸음 수는 아이폰·시계가 둘 다 세어 겹치므로 원자료 대신 건강 앱이 겹침을 정리한 1분 합계(HKStatisticsCollectionQuery)를 쓴다.
///   새 걸음 자료가 들어온 시간대만 다시 계산한다.
/// - 처음 켤 때는 30일 전부터 읽는다.
final class HealthReader {
    static let shared = HealthReader()

    private let store = HKHealthStore()
    private let defaults = UserDefaults.standard
    private let anchorPrefix = "yk.health.anchor."
    private let firstDays: TimeInterval = 30

    static var available: Bool { HKHealthStore.isHealthDataAvailable() }

    private struct QSpec {
        let kind: String
        let id: HKQuantityTypeIdentifier
        let unit: HKUnit
        let scale: Double
    }

    private let quantitySpecs: [QSpec] = [
        QSpec(kind: "hr", id: .heartRate, unit: HKUnit.count().unitDivided(by: .minute()), scale: 1),
        QSpec(kind: "hr_rest", id: .restingHeartRate, unit: HKUnit.count().unitDivided(by: .minute()), scale: 1),
        QSpec(kind: "hrv", id: .heartRateVariabilitySDNN, unit: HKUnit.secondUnit(with: .milli), scale: 1),
        QSpec(kind: "walk_speed", id: .walkingSpeed, unit: HKUnit.meter().unitDivided(by: .second()), scale: 1),
        QSpec(kind: "step_len", id: .walkingStepLength, unit: HKUnit.meterUnit(with: .centi), scale: 1),
        QSpec(kind: "walk_asym", id: .walkingAsymmetryPercentage, unit: HKUnit.percent(), scale: 100),
        QSpec(kind: "double_support", id: .walkingDoubleSupportPercentage, unit: HKUnit.percent(), scale: 100),
        QSpec(kind: "stand", id: .appleStandTime, unit: HKUnit.minute(), scale: 1)
    ]

    private var stepType: HKQuantityType? { HKObjectType.quantityType(forIdentifier: .stepCount) }
    private var sleepType: HKCategoryType? { HKObjectType.categoryType(forIdentifier: .sleepAnalysis) }

    /// 건강 앱에 읽기 허락을 묻는 종류 전부
    var readTypes: Set<HKObjectType> {
        var s = Set<HKObjectType>()
        for q in quantitySpecs {
            if let t = HKObjectType.quantityType(forIdentifier: q.id) { s.insert(t) }
        }
        if let t = stepType { s.insert(t) }
        if let t = sleepType { s.insert(t) }
        s.insert(HKObjectType.workoutType())
        return s
    }

    // MARK: - 허락

    func requestAuthorization(_ done: @escaping (Bool, String?) -> Void) {
        guard Self.available else { done(false, "UNAVAILABLE"); return }
        store.requestAuthorization(toShare: nil, read: readTypes) { ok, err in
            done(ok, err?.localizedDescription)
        }
    }

    /// asked: 이미 허락 창을 보여 준 적이 있는지(건강 앱은 무엇을 허락했는지는 알려 주지 않는다)
    func status(_ done: @escaping ([String: Any]) -> Void) {
        guard Self.available else { done(["available": false, "asked": false]); return }
        store.getRequestStatusForAuthorization(toShare: [], read: readTypes) { st, _ in
            done(["available": true, "asked": st == .unnecessary])
        }
    }

    // MARK: - 읽기

    /// 종류마다 최대 maxPerKind개씩 새 자료를 읽는다.
    /// 결과: items(올릴 것), anchors(올린 뒤 commit할 새 앵커, base64), more(아직 남은 종류가 있음)
    func fetch(maxPerKind: Int, _ done: @escaping ([String: Any]) -> Void) {
        guard Self.available else { done(["items": [], "anchors": [:], "more": false]); return }
        let since = Date().addingTimeInterval(-firstDays * 86400)
        let pred = HKQuery.predicateForSamples(withStart: since, end: nil, options: [])
        let acc = Accumulator()
        let group = DispatchGroup()

        // 1) 측정값(심박·안정 심박·HRV·걷기 질·서 있던 시간)
        for q in quantitySpecs {
            guard let type = HKObjectType.quantityType(forIdentifier: q.id) else { continue }
            group.enter()
            anchored(type, key: q.kind, pred: pred, limit: maxPerKind) { samples, anchor in
                let list: [[String: Any]] = samples.compactMap { s in
                    guard let qs = s as? HKQuantitySample, qs.quantity.is(compatibleWith: q.unit) else { return nil }
                    let v = qs.quantity.doubleValue(for: q.unit) * q.scale
                    guard v.isFinite, v >= 0 else { return nil }
                    return Self.item(q.kind, qs.startDate, qs.endDate, v, nil, Self.src(qs))
                }
                acc.collect(q.kind, list, anchor, samples.count >= maxPerKind)
                group.leave()
            }
        }

        // 2) 수면
        if let type = sleepType {
            group.enter()
            anchored(type, key: "sleep", pred: pred, limit: maxPerKind) { samples, anchor in
                let list: [[String: Any]] = samples.compactMap { s in
                    guard let c = s as? HKCategorySample, let label = Self.sleepLabel(c.value) else { return nil }
                    let minutes = c.endDate.timeIntervalSince(c.startDate) / 60
                    return Self.item("sleep", c.startDate, c.endDate, minutes, label, Self.src(c))
                }
                acc.collect("sleep", list, anchor, samples.count >= maxPerKind)
                group.leave()
            }
        }

        // 3) 운동 기록
        group.enter()
        anchored(HKObjectType.workoutType(), key: "workout", pred: pred, limit: maxPerKind) { samples, anchor in
            let list: [[String: Any]] = samples.compactMap { s in
                guard let w = s as? HKWorkout else { return nil }
                return Self.item("workout", w.startDate, w.endDate, w.duration / 60, Self.workoutName(w.workoutActivityType), Self.src(w))
            }
            acc.collect("workout", list, anchor, samples.count >= maxPerKind)
            group.leave()
        }

        // 4) 걸음 수: 새 걸음 자료가 들어온 시간대만 1분 합계로 다시 계산
        if let type = stepType {
            group.enter()
            anchored(type, key: "steps", pred: pred, limit: maxPerKind) { [weak self] samples, anchor in
                guard let self = self, !samples.isEmpty else {
                    acc.collect("steps", [], anchor, false)
                    group.leave()
                    return
                }
                let lo = max(samples.map { $0.startDate }.min()!, since)
                let hi = min(samples.map { $0.endDate }.max()!, Date())
                self.stepMinutes(type, from: lo, to: hi) { list in
                    acc.collect("steps", list, anchor, samples.count >= maxPerKind)
                    group.leave()
                }
            }
        }

        group.notify(queue: .main) {
            done(acc.result())
        }
    }

    /// 웹 화면이 서버에 올린 뒤 부른다: 받은 앵커를 저장해 다음 읽기를 거기서부터 한다.
    func commit(_ anchors: [String: String]) -> Int {
        var n = 0
        for (k, b64) in anchors where k.range(of: "^[a-z_]{1,20}$", options: .regularExpression) != nil {
            guard let data = Data(base64Encoded: b64), Self.decode(data) != nil else { continue }
            defaults.set(data, forKey: anchorPrefix + k)
            n += 1
        }
        return n
    }

    /// 앵커를 모두 잊는다(서버 자료를 지운 뒤 다시 켜면 30일 전부터 다시 올리도록).
    func reset() {
        for k in defaults.dictionaryRepresentation().keys where k.hasPrefix(anchorPrefix) {
            defaults.removeObject(forKey: k)
        }
    }

    // MARK: - 도우미

    /// 여러 질의 결과를 모으는 통(질의 완료 처리기는 서로 다른 스레드에서 불린다)
    private final class Accumulator: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [[String: Any]] = []
        private var anchors: [String: String] = [:]
        private var more = false

        func collect(_ key: String, _ newItems: [[String: Any]], _ anchor: HKQueryAnchor?, _ full: Bool) {
            lock.lock(); defer { lock.unlock() }
            items.append(contentsOf: newItems)
            if let a = anchor, let b64 = HealthReader.encode(a) { anchors[key] = b64 }
            if full { more = true }
        }

        func result() -> [String: Any] {
            lock.lock(); defer { lock.unlock() }
            return ["items": items, "anchors": anchors, "more": more]
        }
    }

    private func anchored(_ type: HKSampleType, key: String, pred: NSPredicate, limit: Int,
                          _ done: @escaping ([HKSample], HKQueryAnchor?) -> Void) {
        let old = defaults.data(forKey: anchorPrefix + key).flatMap { Self.decode($0) }
        let q = HKAnchoredObjectQuery(type: type, predicate: pred, anchor: old, limit: limit) { _, added, _, newAnchor, err in
            if err != nil { done([], nil); return }   // 허락 안 됨·잠김 등: 앵커를 그대로 둔다
            done(added ?? [], newAnchor)
        }
        store.execute(q)
    }

    private func stepMinutes(_ type: HKQuantityType, from: Date, to: Date, _ done: @escaping ([[String: Any]]) -> Void) {
        let cal = Calendar(identifier: .gregorian)
        let start = Date(timeIntervalSince1970: floor(from.timeIntervalSince1970 / 60) * 60)
        let end = Date(timeIntervalSince1970: ceil(to.timeIntervalSince1970 / 60) * 60 + 60)
        guard end > start else { done([]); return }
        var interval = DateComponents(); interval.minute = 1
        let pred = HKQuery.predicateForSamples(withStart: start, end: end, options: [])
        let q = HKStatisticsCollectionQuery(quantityType: type, quantitySamplePredicate: pred, options: .cumulativeSum,
                                            anchorDate: cal.startOfDay(for: start), intervalComponents: interval)
        q.initialResultsHandler = { _, results, _ in
            var list: [[String: Any]] = []
            results?.enumerateStatistics(from: start, to: end) { st, _ in
                guard let sum = st.sumQuantity() else { return }
                let v = sum.doubleValue(for: .count())
                if v >= 0.5 { list.append(Self.item("steps", st.startDate, st.endDate, v.rounded(), nil, "mix")) }
            }
            done(list)
        }
        store.execute(q)
    }

    private static func item(_ k: String, _ s: Date, _ e: Date, _ v: Double, _ l: String?, _ d: String?) -> [String: Any] {
        var o: [String: Any] = [
            "k": k,
            "s": (s.timeIntervalSince1970 * 1000).rounded(),
            "e": (max(e, s).timeIntervalSince1970 * 1000).rounded(),
            "v": (v * 1000).rounded() / 1000
        ]
        if let l = l { o["l"] = l }
        if let d = d { o["d"] = d }
        return o
    }

    /// 측정 기기 종류: 시계·아이폰·그 밖
    private static func src(_ s: HKSample) -> String {
        let pt = s.sourceRevision.productType ?? ""
        if pt.hasPrefix("Watch") { return "watch" }
        if pt.hasPrefix("iPhone") { return "phone" }
        let model = s.device?.model ?? ""
        if model.contains("Watch") { return "watch" }
        if model.contains("iPhone") { return "phone" }
        return "other"
    }

    /// HKCategoryValueSleepAnalysis 원래 값 → 서버 라벨 (iOS 16 이전 이름을 피하려고 숫자로 본다)
    private static func sleepLabel(_ raw: Int) -> String? {
        switch raw {
        case 0: return "in_bed"
        case 1: return "asleep"
        case 2: return "awake"
        case 3: return "core"
        case 4: return "deep"
        case 5: return "rem"
        default: return nil
        }
    }

    private static func workoutName(_ t: HKWorkoutActivityType) -> String {
        switch t {
        case .walking: return "walking"
        case .running: return "running"
        case .hiking: return "hiking"
        case .cycling: return "cycling"
        case .elliptical: return "elliptical"
        case .rowing: return "rowing"
        case .swimming: return "swimming"
        case .yoga: return "yoga"
        case .pilates: return "pilates"
        case .taiChi: return "tai_chi"
        case .mindAndBody: return "mind_and_body"
        case .flexibility: return "flexibility"
        case .cooldown: return "cooldown"
        case .socialDance: return "dance"
        case .cardioDance: return "cardio_dance"
        case .traditionalStrengthTraining: return "strength"
        case .functionalStrengthTraining: return "functional_strength"
        case .coreTraining: return "core_training"
        case .highIntensityIntervalTraining: return "hiit"
        case .mixedCardio: return "mixed_cardio"
        case .stairs, .stairClimbing: return "stairs"
        case .tableTennis: return "table_tennis"
        case .golf: return "golf"
        case .other: return "other"
        default: return "type_\(t.rawValue)"
        }
    }

    fileprivate static func encode(_ a: HKQueryAnchor) -> String? {
        (try? NSKeyedArchiver.archivedData(withRootObject: a, requiringSecureCoding: true))?.base64EncodedString()
    }

    private static func decode(_ d: Data) -> HKQueryAnchor? {
        try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: d)
    }
}
