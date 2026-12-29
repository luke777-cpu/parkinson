import Foundation

/// 1분 지표를 내주는 곳. 가속도 원자료(AccelerometerSource)와 애플 떨림 API(MovementDisorderSource)가
/// 같은 모양으로 붙는다. WatchStore는 이 틀만 보고 일한다.
protocol MotionSource: AnyObject {
    /// WatchMinute.src 에 들어갈 값 ("acc" / "mda")
    var kind: String { get }
    /// 화면에 보일 이름
    var title: String { get }
    /// 이 기기에서 쓸 수 있는가
    var isAvailable: Bool { get }
    /// 기록(감시)이 언제까지 켜져 있는가. 모르면 nil
    var recordingUntil: Date? { get }
    /// 기록을 켜거나 늘린다. 처음 부르면 "동작 및 피트니스" 허락 창이 뜬다.
    /// force면 남은 시간과 상관없이 지금부터 최대 길이로 다시 늘린다(버튼).
    func ensureRecording(force: Bool)
    /// from ~ to 사이를 1분 단위로 읽는다. deadline이 지나면 멈추고 어디까지 했는지 돌려준다.
    func minutes(from: Date, to: Date, deadline: Date) async -> (minutes: [WatchMinute], processedUntil: Date)
    /// 지금 읽을 수 있는 가장 늦은 시각(원자료가 아직 처리 안 된 앞부분은 뺀다)
    func latestReadable(now: Date) -> Date
    /// 이 경로에서 거슬러 읽을 수 있는 가장 이른 시각
    func earliestReadable(now: Date) -> Date
}

enum SourcePicker {
    /// 애플 허가를 받아 YK_MOVEMENT_DISORDER 플래그를 켜고, 이 시계에서 실제로 쓸 수 있을 때만 mda.
    /// 그 밖에는 언제나 가속도 원자료.
    static func make() -> MotionSource {
        #if YK_MOVEMENT_DISORDER
        let mda = MovementDisorderSource()
        if mda.isAvailable { return mda }
        #endif
        return AccelerometerSource()
    }
}

extension Date {
    var epochMs: Int64 { Int64((timeIntervalSince1970 * 1000).rounded()) }
    /// 그 분의 시작으로 내림
    var minuteFloor: Date { Date(timeIntervalSince1970: (timeIntervalSince1970 / 60).rounded(.down) * 60) }
}
