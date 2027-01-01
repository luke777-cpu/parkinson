import WidgetKit
import SwiftUI

/// 시계 화면(워치 페이스)에 올리는 약효일지 컴플리케이션.
/// 화면에 올라가 있으면 watchOS가 약효일지 시계 앱에 백그라운드 새로 고침을 훨씬 자주 준다
/// → 앱이 깰 때마다 가속도 기록을 12시간으로 다시 늘린다(밤에도 안 끊기게).
/// 누르면 시계 앱이 열리고, 열리면 바로 기록을 늘리고 밀린 분을 보낸다.
/// 표시는 고정(아이콘·이름)이라 앱과 자료를 나눌 필요가 없다.
struct YKEntry: TimelineEntry {
    let date: Date
}

struct YKProvider: TimelineProvider {
    func placeholder(in context: Context) -> YKEntry { YKEntry(date: Date()) }

    func getSnapshot(in context: Context, completion: @escaping (YKEntry) -> Void) {
        completion(YKEntry(date: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<YKEntry>) -> Void) {
        completion(Timeline(entries: [YKEntry(date: Date())], policy: .never))
    }
}

struct YKComplicationView: View {
    @Environment(\.widgetFamily) private var family
    let entry: YKEntry

    var body: some View {
        switch family {
        case .accessoryInline:
            Label("약효일지", systemImage: "waveform.path.ecg")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Label("약효일지", systemImage: "waveform.path.ecg")
                    .font(.headline)
                Text("눌러서 기록 잇기")
                    .font(.caption)
            }
        case .accessoryCorner:
            Image(systemName: "waveform.path.ecg")
                .font(.title3)
                .widgetLabel("약효일지")
        default:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "waveform.path.ecg")
                    .font(.title3)
            }
        }
    }
}

@main
struct YakhyoComplication: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "YakhyoComplication", provider: YKProvider()) { entry in
            YKComplicationView(entry: entry)
                .containerBackground(for: .widget) { Color.clear }
        }
        .configurationDisplayName("약효일지")
        .description("시계 기록을 이어 가요. 누르면 약효일지가 열려요.")
        .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryInline, .accessoryRectangular])
    }
}
