"""Start the same report job on both servers, wait for both, and diff the reports (items included)."""
import json, sys, time
from compare import call, norm, diff, A, B

SKIP = {"_id", "id", "created_at", "updated_at", "log", "cost", "duration_ms", "workspace_id"}

def strip(v):
    if isinstance(v, dict):
        return {k: strip(x) for k, x in v.items() if k not in SKIP}
    if isinstance(v, list):
        return [strip(x) for x in v]
    return v

def wait(base, rid, timeout=240):
    t0 = time.time()
    while time.time() - t0 < timeout:
        s, r = call(base, "GET", f"/api/reports/{rid}?items=0")
        if isinstance(r, dict) and r.get("status") in ("done", "error", "cancelled"):
            return r
        time.sleep(2)
    return {"status": "timeout"}

def run(case):
    path, body, kinds = case["path"], case["body"], case.get("kinds")
    sa, ra = call(A, "POST", path, body)
    if sa != 200: print("ORIG FAILED", sa, ra); return False
    wait(A, ra["id"])
    sb, rb = call(B, "POST", path, body)
    if sb != 200: print("RUST FAILED", sb, rb); return False
    wait(B, rb["id"])
    q = f"?kinds={kinds}" if kinds else ""
    ja = call(A, "GET", f"/api/reports/{ra['id']}{q}")[1]
    jb = call(B, "GET", f"/api/reports/{rb['id']}{q}")[1]
    for j in (ja, jb):
        for k in ("items",):
            if isinstance(j.get(k), list): j[k] = sorted(j[k], key=lambda x: json.dumps(strip(x), sort_keys=True))
        for k, v in (j.get("byKind") or {}).items():
            j["byKind"][k] = sorted(v, key=lambda x: json.dumps(strip(x), sort_keys=True))
    d = diff(norm(strip(ja)), norm(strip(jb)))
    d = [x for x in d if not any(x.startswith(i) for i in case.get("ignore", []))]
    print(("OK  " if not d else "DIFF") + f" {path} (orig #{ra['id']} {ja.get('status')}, rust #{rb['id']} {jb.get('status')})")
    for x in d[:15]: print("     ", x)
    return not d

if __name__ == "__main__":
    cases = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
    ok = sum(run(c) for c in cases)
    print(f"\n{ok}/{len(cases)} match")
