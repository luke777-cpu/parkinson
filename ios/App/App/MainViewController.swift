import UIKit
import Capacitor

/// Main.storyboard가 쓰는 화면. Capacitor 기본 화면에 앱 안 플러그인(YKWatch, YKHealth, YKAssist)만 더 등록한다.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(YKWatchPlugin())
        bridge?.registerPluginInstance(YKHealthPlugin())
        bridge?.registerPluginInstance(YKAssistPlugin())
    }
}
