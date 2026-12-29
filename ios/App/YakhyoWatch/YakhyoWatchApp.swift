import SwiftUI

@main
struct YakhyoWatchApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
        // 시계가 허락할 때마다(대략 30분~몇 시간 간격) 깨어나 밀린 분을 처리하고 보낸다.
        // 예약은 WatchStore.scheduleNextRefresh()가 userInfo에 같은 이름("yk-sync")을 넣어 한다.
        .backgroundTask(.appRefresh(WatchStore.refreshID)) {
            await WatchStore.backgroundCycle()
        }
        // 아이폰 약효일지가 열릴 때 보내는 "sync"(transferUserInfo)로 깨어났을 때도 기록을 늘리고 보낸다.
        .backgroundTask(.watchConnectivity) {
            await WatchStore.connectivityCycle()
        }
    }
}
