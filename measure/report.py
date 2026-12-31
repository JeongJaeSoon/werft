"""One line of numbers for a round; with --all, medians by build."""
import collections, csv, glob, json, os, re, sys
from bisect import bisect_left
from datetime import datetime, timezone
def ts(s):
    h, _, f = s.strip().rstrip("Z").partition(".")
    return datetime.strptime(h, "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp() + float("0." + (f[:6] or "0"))
def med(x):
    x = sorted(v for v in x if v is not None)
    return None if not x else x[len(x) // 2] if len(x) % 2 else (x[len(x) // 2 - 1] + x[len(x) // 2]) / 2
def top(x): return max(v for v in x if v is not None)
def round_of(D):
    res = json.load(open(D + "/result.json"))
    t0 = float(res["run"]["t0_epoch"])
    first, launch = {}, {}
    for t in res["run"]["rows"]["turns"]:
        if t["session_id"] not in first or t["sequence"] < first[t["session_id"]]["sequence"]: first[t["session_id"]] = t
    for r in res["run"]["rows"]["launches"]:
        s = r["session_id"]
        if r["reserved"] is not None and (s not in launch or r["reserved"] < launch[s]["reserved"]): launch[s] = r
    rows = [(t["created"], launch[s]["reserved"], launch[s]["claimed"], t["started"]) for s, t in first.items() if s in launch and t["started"] is not None and launch[s]["claimed"] is not None]
    o = {"n": len(rows), "total_p50": med([r[3] - r[0] for r in rows]), "total_max": top([r[3] - r[0] for r in rows]),
         "slot_p50": med([r[1] - r[0] for r in rows]), "slot_max": top([r[1] - r[0] for r in rows]),
         "claim_p50": med([r[2] - r[1] for r in rows]), "start_p50": med([r[3] - r[2] for r in rows])}
    begin, end = t0 + min(r[0] for r in rows), t0 + max(r[3] for r in rows)
    cpu = collections.defaultdict(lambda: ([], []))
    for r in csv.DictReader(open(D + "/cpu.csv")):
        a, b = cpu[r["name"]]; a.append(float(r["t"])); b.append(int(r["usec"]) / 1e6)
    def at(n, t):
        a, b = cpu[n]
        if not a: return None
        i = bisect_left(a, t)
        if i == 0: return b[0] if n in ("docker", "containerd") or not n.startswith("ap-worker") else 0 if t < a[0] - .2 else b[0]
        if i >= len(a): return b[-1]
        return b[i - 1] + (b[i] - b[i - 1]) * (t - a[i - 1]) / (a[i] - a[i - 1])
    for n in list(cpu):
        short = re.sub(r"^e2e-[0-9a-f]+-|-1$", "", n)
        if not n.startswith("ap-worker"):
            o["burst_cpu." + short] = at(n, end) - at(n, begin)
            o["steady_cpu%." + short] = (at(n, t0 + 58) - at(n, t0 + 18)) / 40 * 100
    seq = ["workspace_limit_mode", "worker.claimed", "worker.workspace.prepared", "worker.instruction_files.placed", "worker.turn.started"]
    W = collections.defaultdict(list)
    started = {}
    if os.path.exists(D + "/started.csv"):
        for l in open(D + "/started.csv"):
            n, c, s = l.strip().split(","); started[n] = (ts(c), ts(s))
    for n in list(cpu):
        if not n.startswith("ap-worker"): continue
        ev = {}
        for l in open(f"{D}/workers/{n}.log", errors="replace"):
            m = re.search(r'"timestamp":"([^"]+)".*?"event":"([^"]+)"', l)
            if m: ev.setdefault(m[2], ts(m[1]))
        if any(s not in ev for s in seq): continue
        c, s = started[n]
        W["w_create_start"].append(s - c); W["w_boot"].append(ev[seq[0]] - s); W["w_cpu_boot"].append(at(n, ev[seq[0]]))
        for a, b in zip(seq, seq[1:]):
            k = b.split(".")[-1]
            W["w_" + k].append(ev[b] - ev[a]); W["w_cpu_" + k].append(at(n, ev[b]) - at(n, ev[a]))
        W["w_cpu_total"].append(at(n, ev[seq[-1]])); W["w_cpu_total+2s"].append(at(n, ev[seq[-1]] + 2))
    for k, v in W.items(): o[k] = med(v)
    st = collections.defaultdict(lambda: [0, 0, 0])
    for r in csv.DictReader(open(D + "/statements.csv")):
        s = st[r["rolname"]]; s[0] += int(r["calls"]); s[1] += float(r["plan_ms"]); s[2] += float(r["exec_ms"])
    for k, v in st.items():
        if sum(v[1:]) > 50: o[f"sql.{k}.calls"], o[f"sql.{k}.plan_ms"], o[f"sql.{k}.exec_ms"] = v
    g = [json.loads(m[1]).get("fields", {}).get("duration_ms", 0) for m in (re.search(r"(\{.*\})", l) for l in open(D + "/api.log", errors="replace") if '"/v1/sessions/:id"' in l and '"GET"' in l and "API request completed" in l) if m]
    o["get_n"], o["get_ms_mean"] = len(g), sum(g) / len(g) if g else None
    return o
def show(v): return "-" if v is None else f"{v:.0f}" if abs(v) >= 100 else f"{v:.3f}"
if sys.argv[1] == "--all":
    by = collections.defaultdict(list)
    for d in sorted(glob.glob(sys.argv[2] + "/*-*/")):
        try: by[os.path.basename(d.rstrip("/")).split("-")[0]].append(round_of(d.rstrip("/")))
        except Exception as e: print("skipped", d, repr(e))
    keys = []
    for rs in by.values():
        for r in rs: keys += [k for k in r if k not in keys]
    lines = ["| | " + " | ".join(f"{b} (n={len(r)})" for b, r in by.items()) + " | rounds |", "|---" * (len(by) + 2) + "|"]
    for k in keys:
        lines.append(f"| {k} | " + " | ".join(show(med([r.get(k) for r in rs])) for rs in by.values()) + " | " + " / ".join(",".join(show(r.get(k)) for r in rs) for rs in by.values()) + " |")
    open(sys.argv[2] + "/summary.md", "w").write("\n".join(lines))
    print("\n".join(lines))
else:
    o = round_of(sys.argv[1]); print(sys.argv[1][-4:], {k: show(v) for k, v in o.items() if k in ("n", "total_p50", "total_max", "slot_p50", "claim_p50", "start_p50", "w_cpu_total", "w_boot", "get_ms_mean")})
