// 운영 값 확인. 2026-12-11 형 결정: 무료로 운영하므로 기존 yakhyo-mcp-staging 프로젝트를 그대로 운영 서버로 쓴다
// (무료 프로젝트 한도 2개가 가족 사이트와 이 프로젝트로 참). 새 시험은 로컬 DB에서만.
// 운영 값은 아래 허용 목록과 같아야 하고, 가족 사이트 프로젝트는 언제나 거부한다.
// 나중에 유료 운영 프로젝트로 옮기면 PROD_REF·PROD_KEY만 그 값으로 바꾼다(절차서 0·1절).
export const PROD_REF = "hvfqujnazjlofjcxbeft";
export const PROD_KEY = "sb_publishable_giZSWsc7mnrtfb745S2S-w_TyzkzhYA"; // publishable key(공개용) — 비밀값 아님
export const FAMILY_SITE_REF = "xpvffvecdjwkldohuuyl"; // 토토의 집·가족 사이트용 기존 프로젝트 — 운영에 쓰지 않음

export function checkProdValues({ supabaseUrl = "", publishableKey = "" }) {
  const p = [];
  const m = /^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(supabaseUrl);
  if (!m) p.push("Supabase URL은 https://<20자 ref>.supabase.co 형식이어야 합니다: " + JSON.stringify(supabaseUrl));
  else if (m[1] === FAMILY_SITE_REF) p.push("가족 사이트용 기존 프로젝트 주소입니다. 약효일지 운영에 쓰지 않습니다.");
  else if (m[1] !== PROD_REF) p.push(`운영 프로젝트(${PROD_REF})가 아닙니다. 운영 서버를 바꿨다면 prod-guard.mjs의 PROD_REF부터 고치세요.`);
  if (!/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(publishableKey)) p.push("publishable key(sb_publishable_…)만 넣을 수 있습니다. secret·service_role 키는 금지.");
  else if (publishableKey !== PROD_KEY) p.push("운영 프로젝트의 publishable key가 아닙니다.");
  return p;
}
