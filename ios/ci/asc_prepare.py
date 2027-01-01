#!/usr/bin/env python3
"""App Store Connect 준비 확인 (GitHub Actions에서 빌드 전에 돈다).

1. 번들 ID 두 개(아이폰 앱, 시계 앱)가 형 계정에 있는지 보고, 없으면 등록한다.
2. 팀 ID를 알아낸다(APPLE_TEAM_ID 변수가 있으면 그걸 쓴다).
3. App Store Connect에 앱이 만들어져 있는지 본다. 없으면 긴 빌드 전에 멈추고 할 일을 알려 준다.
4. ENSURE_HEALTHKIT=1이면(올리기·서명 확인 때만) 아이폰 앱 번들 ID에 HealthKit 기능을 켠다(이미 켜져 있으면 그대로).

표준 라이브러리 + openssl만 쓴다(설치할 것 없음).
환경 변수: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, BUNDLE_BASE, (선택) APPLE_TEAM_ID
"""
import base64
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.appstoreconnect.apple.com/v1"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def der_to_raw(sig: bytes) -> bytes:
    # ECDSA DER: 30 len 02 lr r 02 ls s  ->  r||s (각 32바이트)
    assert sig[0] == 0x30
    i = 2 if sig[1] < 0x80 else 2 + (sig[1] & 0x7F)
    out = b""
    for _ in range(2):
        assert sig[i] == 0x02
        ln = sig[i + 1]
        val = sig[i + 2:i + 2 + ln].lstrip(b"\x00")
        out += val.rjust(32, b"\x00")
        i += 2 + ln
    return out


def make_token(key_id: str, issuer: str, key_path: str) -> str:
    now = int(time.time())
    header = b64url(json.dumps({"alg": "ES256", "kid": key_id, "typ": "JWT"}).encode())
    payload = b64url(json.dumps({
        "iss": issuer, "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1",
    }).encode())
    signing_input = f"{header}.{payload}".encode()
    der = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", key_path],
        input=signing_input, capture_output=True, check=True,
    ).stdout
    return f"{header}.{payload}.{b64url(der_to_raw(der))}"


def call(token, method, path, body=None):
    req = urllib.request.Request(
        API + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}


def fail(msg):
    print(f"::error::{msg}")
    sys.exit(1)


def find_bundle(token, ident):
    q = urllib.parse.urlencode({"filter[identifier]": ident, "limit": 200})
    st, js = call(token, "GET", f"/bundleIds?{q}")
    if st == 401:
        fail("애플 API 키가 맞지 않아요. 깃허브 Secrets의 ASC_KEY_ID·ASC_ISSUER_ID·ASC_KEY_P8을 다시 확인해 주세요.")
    if st == 403:
        fail("애플 API 키 권한이 모자라요. App Store Connect에서 키를 '관리자(Admin)' 권한으로 다시 만들어 주세요.")
    if st != 200:
        fail(f"번들 ID 조회 실패 (HTTP {st}): {json.dumps(js, ensure_ascii=False)[:400]}")
    for d in js.get("data", []):
        if d["attributes"].get("identifier") == ident:
            return d
    return None


def ensure_bundle(token, ident, name):
    d = find_bundle(token, ident)
    if d:
        print(f"번들 ID 있음: {ident}")
        return d
    st, js = call(token, "POST", "/bundleIds", {
        "data": {"type": "bundleIds", "attributes": {"identifier": ident, "name": name, "platform": "IOS"}},
    })
    if st == 201:
        print(f"번들 ID 새로 등록: {ident}")
        return js["data"]
    if st == 409:
        fail(f"번들 ID '{ident}'를 쓸 수 없어요(다른 사람이 이미 등록했을 수 있음). "
             f"깃허브 저장소 Settings → Variables에 IOS_BUNDLE_ID 를 '{ident}.yr' 같은 이름으로 넣고 다시 돌려 주세요.")
    fail(f"번들 ID 등록 실패 (HTTP {st}): {json.dumps(js, ensure_ascii=False)[:400]}")


def ensure_capability(token, bundle, cap):
    st, js = call(token, "GET", f"/bundleIds/{bundle['id']}/bundleIdCapabilities")
    if st != 200:
        fail(f"번들 ID 기능 조회 실패 (HTTP {st}): {json.dumps(js, ensure_ascii=False)[:400]}")
    have = {d["attributes"].get("capabilityType") for d in js.get("data", [])}
    if cap in have:
        print(f"{cap} 기능 이미 켜져 있음: {bundle['attributes'].get('identifier')}")
        return
    st, js = call(token, "POST", "/bundleIdCapabilities", {
        "data": {"type": "bundleIdCapabilities", "attributes": {"capabilityType": cap},
                 "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": bundle["id"]}}}},
    })
    if st not in (200, 201):
        fail(f"{cap} 기능 켜기 실패 (HTTP {st}): {json.dumps(js, ensure_ascii=False)[:400]}")
    print(f"{cap} 기능 새로 켬: {bundle['attributes'].get('identifier')}")


def main():
    key_id = os.environ["ASC_KEY_ID"].strip()
    issuer = os.environ["ASC_ISSUER_ID"].strip()
    key_path = os.environ["ASC_KEY_PATH"]
    base = os.environ["BUNDLE_BASE"].strip()
    token = make_token(key_id, issuer, key_path)

    app_b = ensure_bundle(token, base, "Yakhyo Ilji")
    ensure_bundle(token, base + ".watchkitapp", "Yakhyo Ilji Watch")
    ensure_bundle(token, base + ".watchkitapp.widget", "Yakhyo Ilji Watch Widget")
    if os.environ.get("ENSURE_HEALTHKIT", "").strip() == "1":
        ensure_capability(token, app_b, "HEALTHKIT")

    team = os.environ.get("APPLE_TEAM_ID", "").strip() or app_b["attributes"].get("seedId", "")
    if not team:
        fail("팀 ID를 알아내지 못했어요. 저장소 Variables에 APPLE_TEAM_ID(developer.apple.com → 멤버십 세부 사항의 팀 ID)를 넣어 주세요.")
    print(f"팀 ID: {team}")

    q = urllib.parse.urlencode({"filter[bundleId]": base, "limit": 10})
    st, js = call(token, "GET", f"/apps?{q}")
    if st != 200:
        fail(f"앱 조회 실패 (HTTP {st}): {json.dumps(js, ensure_ascii=False)[:400]}")
    apps = [a for a in js.get("data", []) if a["attributes"].get("bundleId") == base]
    if not apps:
        fail(f"App Store Connect에 아직 앱이 없어요. appstoreconnect.apple.com → 앱 → + → 신규 앱에서 "
             f"번들 ID '{base}'를 골라 만든 뒤, 이 실행을 다시 돌려 주세요(Re-run failed jobs).")
    print(f"App Store Connect 앱 있음: {apps[0]['attributes'].get('name')}")

    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"team_id={team}\n")


if __name__ == "__main__":
    main()
