"""Cumulative CPU of every container, dockerd and containerd, ten times a second; each worker's log."""
import glob, json, os, re, signal, subprocess, sys, time
D, P = sys.argv[1], sys.argv[2]
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
names, tried, logs = {}, {}, []
out = open(D + "/cpu.csv", "w", buffering=1 << 16)
out.write("t,name,usec\n")
def name_of(cid):
    if cid in names: return names[cid]
    if tried.get(cid, 0) > time.time() - 0.5: return None
    tried[cid] = time.time()
    r = subprocess.run(["docker", "inspect", "--format", "{{.Name}} {{.Created}} {{.State.StartedAt}}", cid], capture_output=True, text=True)
    if r.returncode or not r.stdout.strip(): return None
    n, created, started = r.stdout.strip().lstrip("/").split(" ", 2)
    names[cid] = n
    if n.startswith("ap-worker"):
        open(D + "/started.csv", "a").write(f"{n},{created},{started}\n")
        logs.append(subprocess.Popen(["docker", "logs", "-f", "--timestamps", cid], stdout=open(f"{D}/workers/{n}.log", "w"), stderr=subprocess.STDOUT))
    return n
def usec(path):
    with open(path) as f: return int(f.readline().split()[1])
try:
    while True:
        t = time.time()
        found = [(c, os.path.basename(c)[7:-6]) for c in glob.glob("/sys/fs/cgroup/system.slice/docker-*.scope")]
        for c, cid in found:
            try: u = usec(c + "/cpu.stat")
            except OSError: continue
            n = name_of(cid)
            if n and (n.startswith(P) or P in n): out.write(f"{t:.3f},{n},{u}\n")
        for s in ("docker", "containerd"):
            try: out.write(f"{t:.3f},{s},{usec(f'/sys/fs/cgroup/system.slice/{s}.service/cpu.stat')}\n")
            except OSError: pass
        time.sleep(max(0, 0.1 - (time.time() - t)))
finally:
    out.close()
    for p in logs: p.terminate()
