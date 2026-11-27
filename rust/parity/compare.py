"""Send the same requests to the original (3000) and the Rust server (3100); diff JSON with key order ignored."""
import json, re, sys, urllib.request
GOTO = re.compile(r"^https?://(www\.)?google\.[a-z.]+/(goto|url|aclk)\?", re.I)
A, B = "http://127.0.0.1:3000", "http://127.0.0.1:3100"
VOLATILE = {"duration_ms", "created_at", "updated_at", "last_seen"}

def call(base, method, path, body=None, cookie="ws=1"):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method, headers={"content-type": "application/json", "cookie": cookie})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            status, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    try:
        return status, json.loads(raw)
    except Exception:
        return status, raw.decode(errors="replace")[:200]

def norm(v):
    if isinstance(v, dict):
        return {k: norm(x) for k, x in sorted(v.items()) if k not in VOLATILE}
    if isinstance(v, list):
        return [norm(x) for x in v]
    if isinstance(v, float) and v.is_integer():
        return int(v)
    return v

def diff(a, b, path="$", out=None):
    out = [] if out is None else out
    if type(a) != type(b):
        out.append(f"{path}: {json.dumps(a)[:120]} != {json.dumps(b)[:120]}")
    elif isinstance(a, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                out.append(f"{path}.{k}: only in {'original' if k in a else 'rust'}")
            else:
                diff(a[k], b[k], f"{path}.{k}", out)
    elif isinstance(a, list):
        if len(a) != len(b):
            out.append(f"{path}: length {len(a)} != {len(b)}")
        for i, (x, y) in enumerate(zip(a, b)):
            diff(x, y, f"{path}[{i}]", out)
    elif isinstance(a, str) and isinstance(b, str) and a != b and (GOTO.match(a) or GOTO.match(b)):
        pass  # Google redirect link resolved on one side only (Google throttles repeated lookups)
    elif a != b:
        out.append(f"{path}: {json.dumps(a)[:120]} != {json.dumps(b)[:120]}")
    return out

def main():
    cases = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
    bad = 0
    for c in cases:
        m, p, body = c.get("method", "GET"), c["path"], c.get("body")
        sa, ja = call(A, m, p, body)
        sb, jb = call(B, m, p, body)
        d = ([f"status {sa} != {sb}"] if sa != sb else []) + diff(norm(ja), norm(jb))
        ignore = c.get("ignore", [])
        d = [x for x in d if not any(x.startswith(i) for i in ignore)]
        print(("OK  " if not d else "DIFF") + f" {m} {p}")
        for x in d[:12]:
            print("     ", x)
        bad += bool(d)
    print(f"\n{len(cases) - bad}/{len(cases)} match")

if __name__ == "__main__":
    main()
