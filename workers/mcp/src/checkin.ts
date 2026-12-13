// 질문 일정(예측이 먼저 묻는 기록) — 연구 보고서 "방안 1"의 첫 실험 규칙.
//
// 레보도파처럼 곡선을 직접 만드는 약(direct_curve)을 먹으면, 앱과 같은 SIMDRUG 복합곡선(0~100)을 계산해
// 그 복용 뒤 곡선이 바뀌는 세 순간에 상태를 묻는다.
//   * signal   : 복용 뒤 오르는 폭의 25%에 닿는 시각(반응이 시작될 무렵)
//   * full_on  : 오르는 폭의 90%에 닿는 시각(가장 높아질 무렵)
//   * before_trough : 꼭대기 뒤 오른 폭의 절반까지 내려오는 시각(예상 골)의 30분 전.
//                     다음 레보도파 복용이 그보다 먼저 있으면 만들지 않는다(이어달리기).
// 규칙: 하루 최대 6번, 22시 이후·06시 이전은 묻지 않음, 질문 사이 최소 30분, 30분 안에 함께 먹은 레보도파류는 한 번의 복용.
// 6개가 넘으면 full_on → signal → before_trough 순으로 고른다(보고서 첫 목표가 복약→ON 표본이라서).
//
// 절대 하지 않는 것: 예측값(곡선 점수)을 내보내지 않는다(대답이 예측 쪽으로 끌려가고,
// 예측을 보여 주면 치료 반응 예측이 된다). 약·용량 변경을 말하지 않는다. 기록을 만들지 않는다.
// 오늘 아직 기록되지 않은 복용은 전날 같은 약의 복용 시각을 "예정"으로 본다(매일 같은 시각 복용 가정).

import { classifyName, SIMDRUG, type CompositeDose } from "./simdrug.js";

export const MAX_QUESTIONS = 6;
export const QUIET_START_MIN = 22 * 60; // 이 시각부터 묻지 않음
export const QUIET_END_MIN = 6 * 60; // 이 시각 전엔 묻지 않음
export const MIN_SPACING_MIN = 30;
export const GROUP_MIN = 30; // 이 안에 함께 먹은 레보도파류는 한 번의 복용
export const STEP_MIN = 10; // Workers Free CPU(10 ms) 안에 두려고 10분 격자. 질문 창(±15~20분)보다 촘촘하다
const RECORDED_BEFORE_MIN = 20;
const RECORDED_AFTER_MIN = 30;
const EXPECTED_MATCH_MIN = 120; // 어제 복용과 같은 약이 오늘 이 안에 기록돼 있으면 이미 먹은 것으로 본다
const EXPECTED_LATE_MIN = 60; // 지난 지 이보다 오래된 예정 복용은 건너뛴 것으로 본다
const MIN_RISE = 4; // 0~100 곡선에서 이보다 작게 오르면 물을 만한 변화가 아님

export type Purpose = "signal" | "full_on" | "before_trough";
const PRIORITY: Record<Purpose, number> = { full_on: 0, signal: 1, before_trough: 2 };

export const QUESTION_TEXT = "지금 몸 상태를 0점부터 100점 사이로 말하면 몇 점이세요? 지금 ON인지, 올라오는 중인지, 내려가는 중인지, OFF인지도 알려 주세요.";
export const QUESTION_FOLLOW_UP = "몸이 저절로 움직이는 이상운동이 있으면 언제부터였는지도 알려 주세요.";

export interface PlanMed { drug: string; dose_mg: number | null; min: number; dayOffset: number }
export interface PlanState { min: number; state: string }

export interface PlannedQuestion {
  at_min: number; window_start_min: number; window_end_min: number;
  purpose: Purpose; status: "upcoming" | "recorded" | "passed";
  dose: { at_min: number; basis: "recorded" | "expected"; drugs: { drug: string; dose_mg: number | null }[] };
}
export interface Plan {
  questions: PlannedQuestion[];
  expectedDoses: PlanMed[];
  unrecognized: string[];
  skipped: { quiet: number; spacing: number; over_limit: number; small_change: number };
  modifiers: string[];
}

const hhmm = (min: number) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/**
 * @param meds 계획일 자정 기준 분(min). dayOffset 0=계획일, -1=전날(min은 전날 자정 기준).
 * @param states 계획일 상태 기록(계획일 자정 기준 분).
 * @param nowMin 지금(계획일 자정 기준 분, 과거 날짜면 1440 이상, 내일이면 음수).
 */
export function planQuestions(meds: PlanMed[], states: PlanState[], nowMin: number): Plan {
  const today = meds.filter((m) => m.dayOffset === 0);
  const yesterday = meds.filter((m) => m.dayOffset === -1);
  const memo = new Map<string, ReturnType<typeof classifyName>>();
  const recognize = (d: string) => { let r = memo.get(d); if (!r) { r = classifyName(d); memo.set(d, r); } return r; };

  // 오늘 아직 기록되지 않은 복용 = 전날 같은 약 같은 시각(예정)
  const expected: PlanMed[] = [];
  for (const y of yesterday) {
    const name = recognize(y.drug).canonical;
    const taken = today.some((t) => recognize(t.drug).canonical === name && Math.abs(t.min - y.min) <= EXPECTED_MATCH_MIN);
    if (taken || y.min < nowMin - EXPECTED_LATE_MIN) continue;
    expected.push({ drug: y.drug, dose_mg: y.dose_mg, min: y.min, dayOffset: 0 });
  }

  const all = [...today.map((m) => ({ ...m, basis: "recorded" as const })), ...expected.map((m) => ({ ...m, basis: "expected" as const }))];
  const doses: CompositeDose[] = [
    ...yesterday.map((m) => ({ name: recognize(m.drug).canonical, dose: m.dose_mg, time: hhmm(m.min), dayOffset: -1 })),
    ...all.map((m) => ({ name: recognize(m.drug).canonical, dose: m.dose_mg, time: hhmm(m.min), dayOffset: 0 })),
  ];
  const unrecognized = [...new Set(meds.filter((m) => !recognize(m.drug).model).map((m) => m.drug))];
  const triggers = all
    .map((m) => ({ ...m, model: recognize(m.drug).model }))
    .filter((m) => m.model && m.model.role === "direct_curve" && m.min >= 0 && m.min < 1440)
    .sort((a, b) => a.min - b.min);

  // 곡선은 첫 레보도파류 복용 시각부터만 계산한다(그 전 값은 쓰지 않음)
  const t0 = triggers.length ? Math.floor(triggers[0].min / STEP_MIN) * STEP_MIN : 1440;
  const curve = triggers.length ? SIMDRUG.compositeCurve(doses, t0, 1440, STEP_MIN) : { points: [], modifiersApplied: [] };
  const val = curve.points.map((p) => p.val);
  const at = (min: number) => val[Math.max(0, Math.min(val.length - 1, Math.round((min - t0) / STEP_MIN)))];

  // 30분 안에 함께 먹은 레보도파류는 한 번의 복용으로 묶는다(아침 CR + 즉방형 앞벽 같은 경우)
  const episodes: { min: number; basis: "recorded" | "expected"; peak: number; drugs: { drug: string; dose_mg: number | null }[] }[] = [];
  for (const t of triggers) {
    const last = episodes[episodes.length - 1];
    if (last && t.min - last.min <= GROUP_MIN) {
      last.drugs.push({ drug: t.drug, dose_mg: t.dose_mg });
      last.peak = Math.max(last.peak, t.min - last.min + (t.model!.peakMin ?? 60));
      if (t.basis === "recorded") last.basis = "recorded";
    } else episodes.push({ min: t.min, basis: t.basis, peak: t.model!.peakMin ?? 60, drugs: [{ drug: t.drug, dose_mg: t.dose_mg }] });
  }

  const skipped = { quiet: 0, spacing: 0, over_limit: 0, small_change: 0 };
  const cands: PlannedQuestion[] = [];
  episodes.forEach((d, i) => {
    const next = episodes[i + 1]?.min ?? Infinity;
    const topEnd = Math.min(next, d.min + d.peak + 90, 1440);
    let tTop = d.min, top = at(d.min);
    for (let t = d.min; t <= topEnd; t += STEP_MIN) { if (at(t) > top) { top = at(t); tTop = t; } }
    const base = at(d.min);
    const rise = top - base;
    if (rise < MIN_RISE) { skipped.small_change++; return; }
    const firstAt = (from: number, to: number, ok: (v: number) => boolean) => {
      for (let t = from; t <= to; t += STEP_MIN) if (ok(at(t))) return t;
      return null;
    };
    const sig = firstAt(d.min + STEP_MIN, tTop, (v) => v >= base + 0.25 * rise);
    const on = firstAt(d.min + STEP_MIN, tTop, (v) => v >= base + 0.9 * rise);
    const trough = firstAt(tTop + STEP_MIN, Math.min(next - STEP_MIN, 1440), (v) => v <= base + 0.5 * rise);
    const dose = { at_min: d.min, basis: d.basis, drugs: d.drugs };
    const push = (purpose: Purpose, t: number | null) => {
      if (t === null) return;
      cands.push({ at_min: t, window_start_min: t - 15, window_end_min: t + 20, purpose, status: "upcoming", dose });
    };
    push("signal", sig);
    push("full_on", on);
    if (trough !== null) push("before_trough", Math.max(trough - 30, (on ?? tTop) + MIN_SPACING_MIN));
  });

  const allowed = cands.filter((c) => {
    const quiet = c.at_min >= QUIET_START_MIN || c.at_min < QUIET_END_MIN;
    if (quiet) skipped.quiet++;
    return !quiet;
  });
  allowed.sort((a, b) => PRIORITY[a.purpose] - PRIORITY[b.purpose] || a.at_min - b.at_min);
  const chosen: PlannedQuestion[] = [];
  for (const c of allowed) {
    if (chosen.some((x) => Math.abs(x.at_min - c.at_min) < MIN_SPACING_MIN)) { skipped.spacing++; continue; }
    if (chosen.length >= MAX_QUESTIONS) { skipped.over_limit++; continue; }
    chosen.push(c);
  }
  chosen.sort((a, b) => a.at_min - b.at_min);
  for (const q of chosen) {
    const answered = states.some((s) => s.min >= q.at_min - RECORDED_BEFORE_MIN && s.min <= q.at_min + RECORDED_AFTER_MIN);
    q.status = answered ? "recorded" : q.window_end_min < nowMin ? "passed" : "upcoming";
  }
  return {
    questions: chosen, expectedDoses: expected, unrecognized, skipped,
    modifiers: curve.modifiersApplied.map((m) => m.name),
  };
}
