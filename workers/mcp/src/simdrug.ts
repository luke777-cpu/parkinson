// 앱의 곡선 엔진(simulation-drugmodel.js)과 약물 사전(drug-dictionary.json)을 그대로 묶어 쓴다.
// 서버에서 곡선을 따로 구현하지 않는다 — 앱 시뮬레이터·곡선탭과 같은 값이 나와야 하기 때문이다.
// 앱도 시작할 때 drug-dictionary.json을 읽어 내장 기본값을 덮어쓰므로 여기서도 같은 순서로 적용한다.
// @ts-ignore — 브라우저·Node 겸용 IIFE(module.exports)라 타입 선언이 없다
import DMRaw from "../../../simulation-drugmodel.js";
import dictionary from "../../../drug-dictionary.json";

export interface DrugModel {
  role: string; curveId: string; genericName: string; formulation: string;
  onsetMin?: number; peakMin?: number; durationMin?: number;
}
export interface CompositeDose { name: string; dose: number | null; time: string; dayOffset?: number }
export interface CompositeResult {
  points: { t: number; val: number }[];
  unregistered: { name: string }[];
  modifiersApplied: { name: string; affects: string[] }[];
}
interface Simdrug {
  applyDictionary(json: unknown): unknown;
  classify(name: string): DrugModel | null;
  compositeCurve(doses: CompositeDose[], t0: number, t1: number, step?: number): CompositeResult;
  dictionaryVersion: number | null;
}

const DM = DMRaw as unknown as Simdrug;
DM.applyDictionary(dictionary);
export const SIMDRUG = DM;

/** 서버 전용 이름 보충표. 앱에서는 회원 각자가 "성분 선택"(개인 별칭)으로 이어 주는 이름 중,
 *  공용 사전이 제형 안전장치(서방형 표시 + 즉방형 별칭이면 미등록) 때문에 못 알아보는 흔한 표기만 둔다.
 *  곡선은 만들지 않고 사전에 이미 있는 별칭으로 이어 줄 뿐이다. 공용 사전에 넣으면 여기서 빼도 된다. */
const SERVER_ALIASES: { re: RegExp; to: string }[] = [
  { re: /^퍼킨\s*(cr|씨알|서방)/i, to: "시네메트 CR" }, // 레보도파/카르비도파 서방정 → LEVO_HBS
  { re: /^마도파\s*hbs/i, to: "마도파 HBS" }, // 띄어쓰기 없이 쓰면 즉방형 "마도파"에 걸리는 것 방지
];

export function classifyName(name: string): { model: DrugModel | null; canonical: string } {
  const n = String(name ?? "").trim();
  const hit = SERVER_ALIASES.find((a) => a.re.test(n));
  const canonical = hit ? hit.to : n;
  return { model: DM.classify(canonical), canonical };
}
