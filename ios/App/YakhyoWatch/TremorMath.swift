import Foundation

/// 가속도 원자료 → 1분 지표 계산. 애플 허가 없이 쓰는 임시 경로라 검증된 값이 아니다.
///
/// 같은 계산을 자바스크립트로 옮긴 것이 ios/test/watch-math-ref.js 이고,
/// 합성 신호(5Hz 떨림, 2Hz 팔 흔들기, 정지)로 시험한다. 여기를 고치면 그쪽도 같이 고친다.
///
/// 방법
/// 1. 1분 표본의 가속도 크기 |a|(g)에서 평균을 빼서 중력 성분을 없앤다.
/// 2. 움직임 양(act) = 그 값의 RMS.
/// 3. 5초(250표본, 50Hz) 창마다 Hann 창을 씌우고 Goertzel로 1~12Hz를 0.2Hz 간격으로 본다.
/// 4. 가장 센 주파수가 3~7Hz이고, 3~7Hz 몫이 절반 이상이고, 대역 RMS가 최소값 이상이면 "떨림 창".
///    (애플 MM4PD도 안정 시 떨림을 3~7Hz로 본다. 문턱값은 처음 정한 값이라 형 기록과 맞춰 고칠 것.)
/// 5. 떨림 비율(trem) = 떨림 창 수 / 전체 창 수 × 100.
enum TremorMath {
    static let sampleRate = 50.0
    static let windowSize = 250            // 5초
    static let binHz = 0.2                 // sampleRate / windowSize
    static let kLow = 5, kHigh = 60        // 1.0 ~ 12.0 Hz
    static let bandLow = 15, bandHigh = 35 // 3.0 ~ 7.0 Hz
    static let minBandRatio = 0.5
    static let minBandRms = 0.005          // g (5 mg)
    static let minWindowsPerMinute = 6     // 30초 이상 표본이 있어야 계산

    struct Features: Equatable {
        var act: Double
        var trem: Double
        var tremAmp: Double
        var windows: Int
        var n: Int
    }

    /// 한 분 동안의 가속도 크기(g), 시간 순서.
    static func features(magnitudes m: [Double]) -> Features? {
        let n = m.count
        let windows = n / windowSize
        guard windows >= minWindowsPerMinute else { return nil }

        let mean = m.reduce(0, +) / Double(n)
        var sq = 0.0
        for v in m { let d = v - mean; sq += d * d }
        let act = (sq / Double(n)).squareRoot()

        let hann = hannWindow
        var positive = 0
        var amps: [Double] = []
        for w in 0..<windows {
            let start = w * windowSize
            var seg = Array(m[start..<(start + windowSize)])
            let segMean = seg.reduce(0, +) / Double(windowSize)
            var variance = 0.0
            for i in 0..<windowSize { seg[i] -= segMean; variance += seg[i] * seg[i] }
            variance /= Double(windowSize)

            var energyW = 0.0
            for i in 0..<windowSize { seg[i] *= hann[i]; energyW += seg[i] * seg[i] }
            guard energyW > 0 else { continue }

            var total = 0.0, band = 0.0, peakP = 0.0, peakK = 0
            for k in kLow...kHigh {
                let p = goertzelPower(seg, k: k)
                total += p
                if k >= bandLow && k <= bandHigh { band += p }
                if p > peakP { peakP = p; peakK = k }
            }
            guard total > 0 else { continue }
            let ratio = band / total
            // 파세발: 창 씌운 에너지에서 대역이 차지하는 몫을 원래 분산에 곱해 대역 RMS를 어림한다.
            let fraction = min(1.0, 2.0 * band / (Double(windowSize) * energyW))
            let bandRms = (fraction * variance).squareRoot()
            if peakK >= bandLow && peakK <= bandHigh && ratio >= minBandRatio && bandRms >= minBandRms {
                positive += 1
                amps.append(bandRms)
            }
        }
        let trem = Double(positive) / Double(windows) * 100.0
        return Features(act: act, trem: trem, tremAmp: median(amps), windows: windows, n: n)
    }

    static func goertzelPower(_ x: [Double], k: Int) -> Double {
        let n = Double(x.count)
        let coeff = 2.0 * cos(2.0 * Double.pi * Double(k) / n)
        var s1 = 0.0, s2 = 0.0
        for v in x {
            let s0 = v + coeff * s1 - s2
            s2 = s1
            s1 = s0
        }
        return s1 * s1 + s2 * s2 - coeff * s1 * s2
    }

    static let hannWindow: [Double] = (0..<TremorMath.windowSize).map {
        0.5 - 0.5 * cos(2.0 * Double.pi * Double($0) / Double(TremorMath.windowSize - 1))
    }

    static func median(_ a: [Double]) -> Double {
        guard !a.isEmpty else { return 0 }
        let s = a.sorted()
        let mid = s.count / 2
        return s.count % 2 == 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2.0
    }
}
