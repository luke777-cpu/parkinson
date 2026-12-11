// 시험·운영 혼동 방지: 운영 값으로 쓰려는 URL·키가 시험 서버 것이면 거부한다.
export const STAGING_REF = "hvfqujnazjlofjcxbeft";
export const STAGING_KEY = "sb_publishable_giZSWsc7mnrtfb745S2S-w_TyzkzhYA";
export const FAMILY_SITE_REF = "xpvffvecdjwkldohuuyl"; // 토토의 집·가족 사이트용 기존 프로젝트 — 운영에 쓰지 않음

export function checkProdValues({ supabaseUrl = "", publishableKey = "" }) {
  const p = [];
  const m = /^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(supabaseUrl);
  if (!m) p.push("Supabase URL은 https://<20자 ref>.supabase.co 형식이어야 합니다: " + JSON.stringify(supabaseUrl));
  else if (m[1] === STAGING_REF) p.push("시험 서버(yakhyo-mcp-staging) 주소입니다. 운영 주소를 넣으세요.");
  else if (m[1] === FAMILY_SITE_REF) p.push("가족 사이트용 기존 프로젝트 주소입니다. 운영 전용 프로젝트를 쓰세요.");
  if (!/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(publishableKey)) p.push("publishable key(sb_publishable_…)만 넣을 수 있습니다. secret·service_role 키는 금지.");
  else if (publishableKey === STAGING_KEY) p.push("시험 서버의 publishable key입니다.");
  return p;
}
