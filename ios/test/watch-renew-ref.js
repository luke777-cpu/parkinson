/* 시계 기록 늘리기·알림 규칙의 자바스크립트판(Swift: AccelerometerSource.shouldRenew, RecordingReminder.fireDate).
   node ios/test/watch-renew-ref.js 로 돌린다. */
const H = 3600e3, M = 60e3;
const RENEW_WHEN_LEFT = 11 * H, LEAD = 30 * M, MAX = 12 * H;
const shouldRenew = (until, now) => until == null || (until - now) <= RENEW_WHEN_LEFT;
const fireDate = (until, now) => { if (until == null) return null; const at = until - LEAD; return at > now + M ? at : null; };
let fail = 0; const eq = (name, a, b) => { if (a !== b) { fail++; console.log("FAIL", name, a, b); } else console.log("ok  ", name); };
const t0 = Date.UTC(2026, 11, 29, 0, 0);
eq("처음엔 늘림", shouldRenew(null, t0), true);
eq("막 늘렸으면 안 늘림", shouldRenew(t0 + MAX, t0), false);
eq("1시간 지나면 늘림", shouldRenew(t0 + MAX, t0 + H), true);
eq("이미 끝났으면 늘림", shouldRenew(t0, t0 + H), true);
eq("알림은 끝 30분 전", fireDate(t0 + MAX, t0), t0 + MAX - LEAD);
eq("끝이 없으면 알림 없음", fireDate(null, t0), null);
eq("30분 안쪽이면 알림 없음", fireDate(t0 + 20 * M, t0), null);
/* 시나리오: 앱이 2시간마다 깨면 기록이 끊기지 않는다 */
let until = null, gap = false;
for (let t = t0; t < t0 + 72 * H; t += 2 * H) { if (until != null && t > until) gap = true; if (shouldRenew(until, t)) until = t + MAX; }
eq("2시간마다 깨면 3일 내내 이어짐", gap, false);
/* 12-28 같은 경우: 앱이 0시, 5시, 13시에 깸 */
const wakes = [0, 5, 13, 20].map(h => t0 + h * H);
const run = rule => { let u = null, g = false; for (const t of wakes) { if (u != null && t > u) g = true; if (rule(u, t)) u = t + MAX; } return g; };
eq("예전 규칙(6시간)이면 13시에 끊김", run((u, t) => u == null || u - t <= 6 * H), true);
eq("새 규칙이면 이어짐", run(shouldRenew), false);
/* 앱이 12시간 넘게 한 번도 안 깨면 어떤 규칙도 못 막음 → 30분 전 알림이 필요한 까닭 */
eq("13시간 안 깨면 끊김(알림 몫)", (() => { let u = null, g = false; for (const t of [t0, t0 + 13 * H]) { if (u != null && t > u) g = true; if (shouldRenew(u, t)) u = t + MAX; } return g; })(), true);
process.exit(fail ? 1 : 0);
