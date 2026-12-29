import SwiftUI

struct ContentView: View {
    @ObservedObject private var store = WatchStore.shared
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text("약효일지").font(.headline)

                if let until = store.recordingUntil, until > Date() {
                    Label("기록 중 ~ \(hm(until))", systemImage: "waveform.path.ecg")
                        .font(.footnote).foregroundStyle(.green)
                } else {
                    Label("기록 꺼짐", systemImage: "pause.circle")
                        .font(.footnote).foregroundStyle(.orange)
                }

                if let tm = store.lastHourTremorMinutes {
                    Text("최근 1시간: 떨림 \(tm)분 / \(store.lastHourMinutes)분")
                        .font(.footnote)
                } else {
                    Text("아직 계산된 분이 없어요").font(.footnote).foregroundStyle(.secondary)
                }

                if let sent = store.lastSent {
                    Text("아이폰에 보냄 \(hm(sent))").font(.caption2).foregroundStyle(.secondary)
                }
                if store.pendingCount > 0 {
                    Text("보낼 것 \(store.pendingCount)분").font(.caption2).foregroundStyle(.secondary)
                }
                if let msg = store.message {
                    Text(msg).font(.caption2).foregroundStyle(.orange)
                }

                Button("기록 켜기·늘리기") { store.startRecording(force: true) }
                    .disabled(!store.isAvailable)
                Button {
                    Task { await store.runCycle(budget: 25) }
                } label: {
                    Text(store.busy ? "처리 중…" : "지금 보내기")
                }
                .disabled(store.busy)

                Text("\(store.sourceTitle) · 증상이 더 심한 쪽 팔에 차 주세요")
                    .font(.caption2).foregroundStyle(.secondary)
            }
        }
        .task { await WatchStore.foregroundCycle() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await WatchStore.foregroundCycle() } }
        }
    }

    private func hm(_ d: Date) -> String {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f.string(from: d)
    }
}
