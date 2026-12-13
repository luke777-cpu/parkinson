// 질문 일정 계산 시험 — 가상 기록만 쓴다.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { MAX_QUESTIONS, QUIET_START_MIN, planQuestions, type PlanMed } from "../src/checkin.js";
import { classifyName } from "../src/simdrug.js";

const h = (s: string) => { const [a, b] = s.split(":").map(Number); return a * 60 + b; };
const med = (t: string, drug: string, dose: number | null, dayOffset = 0): PlanMed => ({ drug, dose_mg: dose, min: h(t), dayOffset });
// 가상 하루: 서방 레보도파 세 번 + 배경약
const pattern = (off: number) => [
  med("07:30", "가상배경 미라펙스", 0.375, off), med("07:30", "퍼킨 CR", 100, off), med("07:50", "퍼킨", 100, off),
  med("12:15", "퍼킨 CR", 100, off), med("12:15", "아질렉트", 1, off),
  med("17:00", "퍼킨 CR", 100, off), med("17:00", "아만타딘", 100, off),
];

describe("약 이름 인식", () => {
  it("앱 사전과 같고, 서방형 흔한 표기만 서버 보충표로 잇는다", () => {
    expect(classifyName("퍼킨").model?.curveId).toBe("LEVO_IR");
    expect(classifyName("퍼킨 CR").model?.curveId).toBe("LEVO_HBS");
    expect(classifyName("퍼킨CR").model?.curveId).toBe("LEVO_HBS");
    expect(classifyName("마도파HBS").model?.curveId).toBe("LEVO_HBS");
    expect(classifyName("마도파").model?.curveId).toBe("LEVO_IR");
    expect(classifyName("가상약").model).toBeNull();
    expect(classifyName("프라펙솔 서방형").model).toBeNull(); // 앱의 제형 안전장치 그대로
  });
});

describe("질문 일정", () => {
  it("아침 6시: 전날 복용을 예정으로 보고 6개 이하, 22시 이후·06시 이전 없음, 30분 간격", () => {
    const p = planQuestions(pattern(-1), [], h("06:00"));
    expect(p.questions.length).toBeGreaterThan(0);
    expect(p.questions.length).toBeLessThanOrEqual(MAX_QUESTIONS);
    for (const q of p.questions) {
      expect(q.at_min).toBeLessThan(QUIET_START_MIN);
      expect(q.at_min).toBeGreaterThanOrEqual(h("06:00"));
      expect(q.dose.basis).toBe("expected");
      expect(q.status).toBe("upcoming");
    }
    const ts = p.questions.map((q) => q.at_min);
    for (let i = 1; i < ts.length; i++) expect(ts[i] - ts[i - 1]).toBeGreaterThanOrEqual(30);
    // 세 번 복용 모두에 "가장 높아질 무렵" 질문이 있다
    expect(p.questions.filter((q) => q.purpose === "full_on").length).toBe(3);
    // 30분 안 두 레보도파는 한 번의 복용으로 묶임
    const morning = p.questions.find((q) => q.dose.at_min === h("07:30"))!;
    expect(morning.dose.drugs.map((d) => d.drug)).toEqual(["퍼킨 CR", "퍼킨"]);
  });

  it("오늘 기록이 있으면 그 시각을 쓰고, 지나간 질문은 recorded/passed", () => {
    const today = [med("08:00", "퍼킨 CR", 100), med("08:00", "퍼킨", 100)];
    const p = planQuestions([...pattern(-1), ...today], [{ min: h("08:50"), state: "on" }], h("13:00"));
    const first = p.questions[0];
    expect(first.dose.at_min).toBe(h("08:00"));
    expect(first.dose.basis).toBe("recorded");
    expect(p.expectedDoses.some((d) => d.min === h("07:30"))).toBe(false); // 아침은 이미 먹음
    const past = p.questions.filter((q) => q.window_end_min < h("13:00"));
    expect(past.length).toBeGreaterThan(0);
    for (const q of past) expect(["recorded", "passed"]).toContain(q.status);
    expect(p.questions.some((q) => q.status === "recorded")).toBe(true);
  });

  it("다음 복용이 골보다 먼저 오면 골 질문을 만들지 않는다", () => {
    const p = planQuestions([med("08:00", "퍼킨", 100), med("09:30", "퍼킨", 100)], [], 0);
    const firstDose = p.questions.filter((q) => q.dose.at_min === h("08:00"));
    expect(firstDose.some((q) => q.purpose === "before_trough")).toBe(false);
  });

  it("앱 곡선(SIMDRUG)과 같은 계산: 단독 퍼킨의 full_on은 엔진 곡선이 오른 폭의 90%에 닿는 첫 시각", () => {
    const p = planQuestions([med("09:00", "퍼킨", 100)], [], 0);
    const DM = createRequire(import.meta.url)("../../../simulation-drugmodel.js");
    const pts: { t: number; val: number }[] = DM.compositeCurve([{ name: "퍼킨", dose: 100, time: "09:00" }], 0, 1440, 10).points;
    const base = pts.find((x) => x.t === h("09:00"))!.val;
    const top = Math.max(...pts.filter((x) => x.t >= h("09:00") && x.t <= h("09:00") + 55 + 90).map((x) => x.val));
    const expectOn = pts.find((x) => x.t > h("09:00") && x.val >= base + 0.9 * (top - base))!.t;
    expect(p.questions.find((q) => q.purpose === "full_on")!.at_min).toBe(expectOn);
  });

  it("온젠티스(전날 밤)는 앱처럼 레보도파 지속을 늘려 골 질문이 늦어진다", () => {
    const base = planQuestions([med("08:00", "퍼킨", 100)], [], 0);
    const comt = planQuestions([med("22:00", "온젠티스", 50, -1), med("08:00", "퍼킨", 100)], [], 0);
    const t1 = base.questions.find((q) => q.purpose === "before_trough")!.at_min;
    const t2 = comt.questions.find((q) => q.purpose === "before_trough")!.at_min;
    expect(t2).toBeGreaterThan(t1);
    expect(comt.modifiers).toContain("온젠티스");
  });

  it("늦은 저녁 복용의 질문은 22시 이후로 넘어가면 빠진다", () => {
    const p = planQuestions([med("21:00", "퍼킨", 100)], [], 0);
    expect(p.questions.every((q) => q.at_min < QUIET_START_MIN)).toBe(true);
    expect(p.skipped.quiet).toBeGreaterThan(0);
  });

  it("알아보지 못한 약은 계산에서 빼고 이름만 알린다, 레보도파류가 없으면 질문 없음", () => {
    const p = planQuestions([med("08:00", "가상약", 10), med("08:00", "미라펙스", 0.375)], [], 0);
    expect(p.questions).toEqual([]);
    expect(p.unrecognized).toEqual(["가상약"]);
  });
});
