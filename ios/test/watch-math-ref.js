// ios/App/YakhyoWatch/TremorMath.swift 를 그대로 옮긴 기준 구현. 두 파일은 같이 고친다.
"use strict";
const sampleRate = 50, windowSize = 250, kLow = 5, kHigh = 60, bandLow = 15, bandHigh = 35;
const minBandRatio = 0.5, minBandRms = 0.005, minWindowsPerMinute = 6;
const hann = Array.from({length: windowSize}, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (windowSize - 1)));

function goertzelPower(x, k){
  const coeff = 2 * Math.cos(2 * Math.PI * k / x.length);
  let s1 = 0, s2 = 0;
  for(const v of x){ const s0 = v + coeff * s1 - s2; s2 = s1; s1 = s0; }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}
function median(a){ if(!a.length) return 0; const s = [...a].sort((p, q) => p - q); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

function features(m){
  const n = m.length, windows = Math.floor(n / windowSize);
  if(windows < minWindowsPerMinute) return null;
  const mean = m.reduce((a, b) => a + b, 0) / n;
  let sq = 0; for(const v of m){ const d = v - mean; sq += d * d; }
  const act = Math.sqrt(sq / n);
  let positive = 0; const amps = [];
  for(let w = 0; w < windows; w++){
    const seg = m.slice(w * windowSize, (w + 1) * windowSize);
    const segMean = seg.reduce((a, b) => a + b, 0) / windowSize;
    let variance = 0;
    for(let i = 0; i < windowSize; i++){ seg[i] -= segMean; variance += seg[i] * seg[i]; }
    variance /= windowSize;
    let energyW = 0;
    for(let i = 0; i < windowSize; i++){ seg[i] *= hann[i]; energyW += seg[i] * seg[i]; }
    if(!(energyW > 0)) continue;
    let total = 0, band = 0, peakP = 0, peakK = 0;
    for(let k = kLow; k <= kHigh; k++){
      const p = goertzelPower(seg, k);
      total += p; if(k >= bandLow && k <= bandHigh) band += p;
      if(p > peakP){ peakP = p; peakK = k; }
    }
    if(!(total > 0)) continue;
    const ratio = band / total;
    const fraction = Math.min(1, 2 * band / (windowSize * energyW));
    const bandRms = Math.sqrt(fraction * variance);
    if(peakK >= bandLow && peakK <= bandHigh && ratio >= minBandRatio && bandRms >= minBandRms){ positive++; amps.push(bandRms); }
  }
  return { act, trem: positive / windows * 100, tremAmp: median(amps), windows, n };
}
module.exports = { features, sampleRate };
