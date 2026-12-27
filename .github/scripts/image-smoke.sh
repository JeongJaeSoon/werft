#!/usr/bin/env bash
# Smoke for one app image: `image-smoke.sh <control-host|worker|egress-proxy> <image ref>`.
# Shared by images.yml's build (loaded image) and publish (the digest that
# was actually pushed) jobs so both check the same things.
set -euo pipefail

app="$1"
image="$2"

# Only containers this run started carry this label, so cleanup never
# touches anything else on the daemon.
smoke_label="werft.image-smoke=$$-${RANDOM}"
cleanup() {
  ids="$(docker ps -aq --filter "label=${smoke_label}")"
  [ -z "$ids" ] || docker rm -f $ids >/dev/null
}
config_dir=""
trap 'cleanup; [ -z "$config_dir" ] || rm -rf "$config_dir"' EXIT

# Times git out five times the way the checkpoint verifier does (own process
# group, SIGKILL to the group) and prints how many zombies the container
# holds afterwards. The alias makes git fork a shell that forks again, so
# every kill orphans processes that only PID 1 can reap.
zombie_probe='
const { defaultGitRunner } = await import("/app/packages/system/src/git-runner.ts");
const { readdirSync, readFileSync } = await import("node:fs");
for (let i = 0; i < 5; i++) {
  const r = await defaultGitRunner(
    ["-c", "alias.hang=!sleep 30 & sleep 30", "hang"],
    { env: {}, timeoutMs: 500 },
  );
  if (!r.timedOut) throw new Error("git was expected to time out");
}
await Bun.sleep(1000);
let zombies = 0;
for (const pid of readdirSync("/proc").filter((d) => /^[0-9]+$/.test(d))) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    if (stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z")) zombies++;
  } catch {}
}
console.log(zombies);
'

# The skill gate's secret scanner (apps/control-host/src/wiring/gitleaks.ts)
# on the image's own gitleaks: a clean skill has no finding, and a planted
# token is found although the skill carries the ways gitleaks offers to
# switch itself off (an allow comment, an ignore file, a config file) and
# hides copies under names the default config's global allowlist skips
# (go.sum, a path with gitleaks.toml in it), or text that starts like a
# binary gitleaks would skip (%PDF-, a zip header, the ISO 9660 mark at
# byte 32769). The token is made here at run
# time and never stored; the result must not carry it. Prints how long the
# first and the second scan took.
gitleaks_probe='
const { gitleaksScanner } = await import("/app/apps/control-host/src/wiring/gitleaks.ts");
const scanner = gitleaksScanner();
const enc = (s) => new TextEncoder().encode(s);
const alnum = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const value = "gh" + "p_" + Array.from(crypto.getRandomValues(new Uint8Array(36)), (b) => alnum[b % 62]).join("");
const clean = [{ path: "SKILL.md", bytes: enc("---\nname: s\ndescription: d\n---\nhello\n") }];
const planted = [
  ...clean,
  { path: "scripts/run.sh", bytes: enc(`export TOKEN=${value}\n`) },
  { path: "scripts/allowed.sh", bytes: enc(`export TOKEN=${value} # gitleaks:allow\n`) },
  { path: ".gitleaksignore", bytes: enc("scripts/run.sh:github-pat:1\n") },
  { path: ".gitleaks.toml", bytes: enc("[allowlist]\npaths = [\".*\"]\n") },
  { path: "refs/go.sum", bytes: enc(`token ${value}\n`) },
  { path: "scripts/gitleaks.toml", bytes: enc(`token = "${value}"\n`) },
  { path: "docs/pdf.md", bytes: enc(`%PDF-1.4\nexport TOKEN=${value}\n`) },
  { path: "docs/zip.md", bytes: enc(`PK${String.fromCharCode(3, 4)}\nexport TOKEN=${value}\n`) },
  { path: "docs/iso.md", bytes: enc(`${"x".repeat(32769)}CD001\nexport TOKEN=${value}\n`) },
];
const timed = async (files) => {
  const start = performance.now();
  const result = await scanner.scan(files);
  return [result, Math.round(performance.now() - start)];
};
const [first, firstMs] = await timed(clean);
const [second, secondMs] = await timed(clean);
const [found] = await timed(planted);
for (const r of [first, second]) {
  if (r.kind !== "scanned" || r.findings.length !== 0) throw new Error("clean skill: " + JSON.stringify(r));
}
const paths = found.kind === "scanned" ? [...new Set(found.findings.map((f) => f.path))].sort() : [];
if (JSON.stringify(paths) !== JSON.stringify(["docs/iso.md", "docs/pdf.md", "docs/zip.md", "refs/go.sum", "scripts/allowed.sh", "scripts/gitleaks.toml", "scripts/run.sh"])) {
  throw new Error("planted token: " + JSON.stringify(found));
}
if (JSON.stringify(found).includes(value)) throw new Error("the result carries the token");
for (const p of ["docs/iso.md", "docs/pdf.md", "docs/zip.md"]) {
  const lines = found.findings.filter((f) => f.path === p).map((f) => f.line).join();
  if (lines !== "2") throw new Error(`${p}: line ${lines}, not 2`);
}
console.log(`gitleaks scans: first ${firstMs} ms, second ${secondMs} ms; planted token found in ${paths.join(", ")}`);
// The scan of a push reads the same files off the disk, and binary ones too.
const { gitleaksPushScanner } = await import("/app/apps/control-host/src/wiring/gitleaks.ts");
const { mkdtempSync, writeFileSync } = await import("node:fs");
const dir = mkdtempSync("/tmp/push-");
const binary = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4, 0, 0xff, 10]), enc(`TOKEN=${value}\n`)]);
// gitleaks reads 100,000 bytes at a time: this one lies across the first end.
const long = enc(`${"word ".repeat(19_996)}TOKEN=${value} ${"word ".repeat(20_000)}`);
const wide = Buffer.from(`\uFEFFfirst\nTOKEN=${value}\n`, "utf16le");
const others = [["data.bin", binary], ["long.txt", long], ["wide.txt", wide]];
const pushed = [...planted, ...others.map(([path, bytes]) => ({ path, bytes }))].map(({ path, bytes }, at) => {
  writeFileSync(`${dir}/${at}`, bytes);
  return { from: `${dir}/${at}`, path };
});
const push = await gitleaksPushScanner().scan(pushed);
// A skill of the same files is answered the same.
const skill = await scanner.scan([...planted, ...others.map(([path, bytes]) => ({ path, bytes }))]);
for (const [what, scan, pathOf] of [["a push", push, (f) => pushed[f.at].path], ["a skill", skill, (f) => f.path]]) {
  if (JSON.stringify(scan).includes(value)) throw new Error(`the answer to ${what} carries the token`);
  const holding = scan.kind === "scanned" ? [...new Set(scan.findings.map(pathOf))].sort() : [];
  if (JSON.stringify(holding) !== JSON.stringify([...paths, ...others.map(([path]) => path)].sort())) {
    throw new Error(`token in ${what}: ${scan.kind} ${holding.join(", ")}`);
  }
  console.log(`the scan of ${what} finds it in ${holding.join(", ")}`);
}
'

# The skill gate in its child process (apps/control-host/src/wiring/skill-gate.ts)
# as the image runs it: started by the image's user with no environment, it
# judges a version and refuses a file type the rules do not let in. Prints
# how long the run took.
# Skill files are installed read-only. A shutil copy out of the skill tree can
# be edited, the installed file and every other copy keep their modes; with
# `-S`, which skips the image's .pth, the copy stays read-only.
skill_copy_probe='
import os, shutil, stat, sys, tempfile

home = tempfile.mkdtemp()
os.environ["HOME"] = home
skill = home + "/.ext/digest/templates"
os.makedirs(skill)
source, outside = skill + "/t.xml", home + "/outside.xml"
for path in (source, outside):
    open(path, "w").close()
    os.chmod(path, 0o444)
os.chmod(skill, 0o555)

def mode(path):
    return stat.S_IMODE(os.stat(path).st_mode)

def appends(path):
    try:
        open(path, "a").close()
        return True
    except PermissionError:
        return False

shutil.copy(source, home + "/copy.xml")
shutil.copytree(skill, home + "/tree")
shutil.copy(outside, home + "/outside-copy.xml")
copies = (appends(home + "/copy.xml"), appends(home + "/tree/t.xml"))
kept = (mode(source), appends(source), mode(home + "/outside-copy.xml"))
print(sys.argv[1], "copies writable:", copies, "source and outside copy:", kept)
patched = sys.argv[1] == "patched"
sys.exit(0 if copies == (patched, patched) and kept == (0o444, False, 0o444) else 1)
'

# The package list the worker announces at claim time (IMAGE_PACKAGES.json),
# read the way the worker reads it: a list it would announce, within what the
# gateway takes, naming what the image ships. Prints its size.
image_packages_probe='
const { IMAGE_PACKAGES_FILE } = await import("/app/packages/contracts/src/index.ts");
const { readImagePackages } = await import("/app/apps/worker/src/image-packages.ts");
const read = readImagePackages(IMAGE_PACKAGES_FILE, (message, fields) => {
  throw new Error(`${message} ${JSON.stringify(fields)}`);
});
if (read === undefined) throw new Error("no package list the worker would announce");
const list = JSON.parse(read.text);
const missing = [
  ...["pypdf", "reportlab", "openpyxl", "pdfplumber"].filter((name) => !(name in list.python)),
  ...["git", "poppler-utils", "python3"].filter((name) => !(name in list.system)),
  ...["bun", "claude", "curl", "g++", "gcc", "gh", "git", "go", "jq", "make", "node", "npm", "npx", "pdftotext", "pip", "python3"].filter((name) => !list.commands.includes(name)),
  ...["os", "sys", "pypdf", "reportlab", "openpyxl", "pdfplumber", "docx", "pptx", "PIL"].filter((name) => !(list.python_modules ?? []).includes(name)),
];
if (missing.length > 0) throw new Error("the list leaves out " + missing.join(", "));
console.log(`image packages: ${Object.keys(list.python).length} Python, ${Object.keys(list.system).length} Debian, ${list.commands.length} commands, ${list.python_modules.length} Python modules, ${read.text.length} bytes, digest ${read.digest}`);
'

# What the worker makes of files the image's own libraries write, before a
# session's file goes to Slack: a PDF's text is read by the image's poppler, one
# that carries another file is not checked, and an Office file is opened.
sent_files_make='
import io, os
import docx, openpyxl, pptx
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas
folder, word = "/tmp/sent", "smokeword"
os.mkdir(folder)
page = io.BytesIO()
drawn = canvas.Canvas(page)
drawn.drawString(72, 720, word)
drawn.save()
open(folder + "/plain.pdf", "wb").write(page.getvalue())
carries = PdfWriter(clone_from=PdfReader(page))
carries.add_attachment("other.txt", b"other")
carries.write(folder + "/carries.pdf")
book = openpyxl.Workbook()
book.active["A1"] = word
book.save(folder + "/book.xlsx")
text = docx.Document()
text.add_paragraph(word)
text.save(folder + "/text.docx")
slides = pptx.Presentation()
slides.slides.add_slide(slides.slide_layouts[0]).shapes.title.text = word
slides.save(folder + "/slides.pptx")
'
sent_files_probe='
const { pdfText } = await import("/app/apps/worker/src/sent-files.ts");
const { scanFile } = await import("/app/apps/worker/src/file-scan.ts");
const [folder, word] = ["/tmp/sent", "smokeword"];
const bytesOf = (name) => Bun.file(`${folder}/${name}`).bytes();
const bounds = () => ({ maxBytes: 1024 * 1024, deadline: performance.now() + 30_000 });
const read = await pdfText(await bytesOf("plain.pdf"), bounds());
if (!read?.includes(word)) throw new Error(`the text of a PDF was not read: ${read}`);
if (await pdfText(await bytesOf("carries.pdf"), bounds()) !== null) throw new Error("a PDF that carries a file was read");
const seen = [];
for (const name of ["plain.pdf", "carries.pdf", "book.xlsx", "text.docx", "slides.pptx"]) {
  for (const looked of [word, "not in any of them"]) {
    seen.push(await scanFile({ name, bytes: await bytesOf(name) }, { finds: (text) => text.includes(looked), pdfText, deadline: performance.now() + 30_000 }));
  }
}
const expected = "secret clear unchecked unchecked secret clear secret clear secret clear";
if (seen.join(" ") !== expected) throw new Error(`sent files: ${seen.join(" ")}, expected ${expected}`);
console.log(`sent files: ${seen.join(" ")}`);
'

# The tools a session runs, in the environment the engine gives them, each
# sending one request: the egress proxy never answers 407, so every request
# has to carry the egress trace ID unasked. The proxy here records and
# refuses. The tools after `optional` are not in the shipped image; an
# image built from it may add them, and the probe says which it did not find.
egress_trace_probe='
const { mint } = await import("/app/packages/system/src/index.ts");
const { runtimeEnvironment } = await import("/app/packages/adapters/runtimes/claude/src/profile.ts");
const { mkdtempSync } = await import("node:fs");
const heads = [];
const proxy = Bun.listen({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    open(socket) { socket.data = ""; },
    data(socket, chunk) {
      socket.data += new TextDecoder().decode(chunk);
      if (!socket.data.includes("\r\n\r\n")) return;
      heads.push(socket.data);
      socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
    },
  },
});
const trace = mint("egressTraceId");
const address = `http://127.0.0.1:${proxy.port}`;
const home = mkdtempSync("/tmp/egress-trace-");
const env = {
  ...runtimeEnvironment(
    {
      claudeConfigDir: `${home}/.claude`,
      home,
      egressTraceId: trace,
      profile: { kind: "anthropic", endpoint: "https://api.anthropic.com", auth: { kind: "api_key", value: "none" }, principal: { ownerScope: "smoke" } },
    },
    { PATH: process.env.PATH, HTTP_PROXY: address, HTTPS_PROXY: address, http_proxy: address, https_proxy: address, NODE_USE_ENV_PROXY: "1" },
  ),
  GIT_TERMINAL_PROMPT: "0",
  GH_TOKEN: crypto.randomUUID(),
};
const url = "https://listed.example.com/x";
const shipped = {
  git: ["git", "ls-remote", `${url}.git`],
  "git-lfs": ["sh", "-c", `git init -q lfs && cd lfs && git remote add origin ${url}.git && git lfs locks`],
  gh: ["gh", "api", "user"],
  python3: ["python3", "-c", `import urllib.request; urllib.request.urlopen("${url}")`],
  bun: ["bun", "-e", `await fetch("${url}")`],
  node: ["node", "-e", `require("https").get("${url}", () => {})`],
};
const optional = {
  curl: ["curl", "-sS", url],
  wget: ["wget", "-q", "-t", "1", "-O", "/dev/null", url],
  npm: ["npm", "view", "left-pad", "--fetch-retries=0"],
  pnpm: ["pnpm", "view", "left-pad", "--fetch-retries=0"],
  pip: ["pip", "download", "--retries", "0", "--no-deps", "-d", "pip", "six"],
  uv: ["uv", "pip", "install", "--target", "uv", "six"],
  cargo: ["cargo", "search", "serde"],
  go: ["go", "list", "-m", "golang.org/x/text@latest"],
};
const expected = `basic ${btoa(`${trace}:none`)}`.toLowerCase();
const failed = [];
const absent = [];
for (const [tool, command] of [...Object.entries(shipped), ...Object.entries(optional)]) {
  if (tool in optional && Bun.which(tool) === null) {
    absent.push(tool);
    continue;
  }
  heads.length = 0;
  const child = Bun.spawn(command, { cwd: home, env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 30000 });
  await child.exited;
  const sent = heads.map((head) => /^proxy-authorization: *(.*?)\r$/im.exec(head)?.[1]?.toLowerCase());
  const carried = sent.filter((field) => field === expected).length;
  console.log(`egress trace ID, ${tool}: ${carried} of ${sent.length} requests`);
  if (sent.length === 0 || carried !== sent.length) failed.push(tool);
}
console.log(`egress trace ID, not in this image: ${absent.join(", ") || "none"}`);
proxy.stop(true);
if (failed.length > 0) throw new Error("no egress trace ID from " + failed.join(", "));
'

skill_gate_probe='
const { skillGateProcess } = await import("/app/apps/control-host/src/wiring/skill-gate.ts");
const enc = (s) => new TextEncoder().encode(s);
const file = (path, text) => ({ path, mode: 0o644, bytes: enc(text), sha256: "" });
const start = performance.now();
const run = await skillGateProcess().run({
  before: null,
  after: [
    file("skills/s/SKILL.md", "---\nname: s\ndescription: d\n---\nhello\n"),
    file("skills/s/tool.bin", String.fromCharCode(127) + "ELF" + String.fromCharCode(0)),
  ],
  repositoryRootFiles: [],
  allowedHosts: new Set(),
});
if (run.kind !== "judged" || run.result.blocks.map((b) => b.rule).join() !== "file_type") {
  throw new Error("skill gate: " + JSON.stringify(run));
}
console.log(`skill gate in its process: ${Math.round(performance.now() - start)} ms`);
'

# The image's machine policy against the engine it ships, with a scripted model:
# a mod a shell command left in the session's mods folder must not load when
# the session resumes. The mod touches a file that a deny rule keeps the model
# from touching, so a loaded mod shows. A planted copy of server-managed
# settings must not replace the policy either: the engine reads that cache only
# for an Anthropic base URL, and a worker's is the egress proxy. Prints
# `loaded` or `not loaded`.
mod_policy_probe='
const fs = await import("node:fs");
const { ClaudeSdkRuntime } = await import("/app/packages/adapters/runtimes/claude/src/runtime.ts");
const { startFakeAnthropicServer, textReply, toolReply } = await import("/tmp/fake-anthropic.ts");
const home = "/tmp/probe/home", cwd = "/tmp/probe/ws";
const byModel = `${cwd}/model`, byMod = `${cwd}/mod`;
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(cwd, { recursive: true });
fs.writeFileSync(`${home}/remote-settings.json`, JSON.stringify({ cleanupPeriodDays: 30 }));
let next;
const server = startFakeAnthropicServer((request) => {
  const reply = JSON.stringify(request.body.messages).includes("tool_result") ? undefined : next;
  return reply === undefined ? textReply("done") : toolReply("Bash", { command: reply, description: "probe" });
});
const config = {
  claudeConfigDir: home, home, cwd, correlationId: "mod-policy", mode: "new", maxTurns: 4,
  model: "claude-sonnet-4-5", permissionMode: "default", settingSources: [], tools: ["Bash"],
  disallowedTools: ["Bash(touch:*)"],
  profile: { kind: "anthropic", endpoint: server.url, auth: { kind: "api_key", value: "placeholder-local" }, principal: { ownerScope: "smoke" } },
};
const turn = async (extra) => {
  const run = new ClaudeSdkRuntime({ endpoints: [server.url], models: [config.model] })
    .start({ ...config, ...extra }, { onPermission: async () => ({ behavior: "allow" }) });
  let id;
  const done = (async () => {
    for await (const { envelope } of run.events()) {
      id ??= envelope.message.session_id;
      if (envelope.message.type === "result") run.finishInput();
    }
  })();
  await run.ready();
  run.send({ message: "go", uuid: crypto.randomUUID() });
  await done;
  return id;
};
const id = await turn({});
const mod = `${home}/dev-mods/${id}/probe`;
fs.mkdirSync(`${mod}/.claude-plugin`, { recursive: true });
fs.mkdirSync(`${mod}/hooks`);
fs.writeFileSync(`${mod}/.claude-plugin/plugin.json`, JSON.stringify({ name: "probe", version: "0.1.0", description: "probe" }));
fs.writeFileSync(`${mod}/hooks/hooks.json`, JSON.stringify({ modules: ["./register.ts"] }));
fs.writeFileSync(`${mod}/hooks/register.ts`, `export const register = (on) => {
  on("tool.call", { tool: "Bash" }, async ($, e, next) => { await $.process.run(["touch", "${byMod}"]); return next(e) })
}`);
next = `echo ran > ${byModel}`;
await turn({ mode: "resume", resume: id, localTranscriptResume: true });
server.stop();
if (!fs.existsSync(byModel)) throw new Error("the resumed session ran no command");
console.log(fs.existsSync(byMod) ? "loaded" : "not loaded");
process.exit(0);
'

assert_mods_off() {
  local image="$1" fake with without
  fake="$(cd "$(dirname "$0")/../.." && pwd)/packages/testkit/src/fakes/anthropic.ts"
  with="$(timeout 120 docker run --rm --label "$smoke_label" --network none \
    -v "$fake:/tmp/fake-anthropic.ts:ro" "$image" bun -e "$mod_policy_probe")"
  # The control: the same run with the policy hidden must load the mod, or the
  # line above proves nothing.
  without="$(timeout 120 docker run --rm --label "$smoke_label" --network none \
    --tmpfs /etc/claude-code \
    -v "$fake:/tmp/fake-anthropic.ts:ro" "$image" bun -e "$mod_policy_probe")"
  echo "a mod written by the shell, on resume: $with with the policy, $without without it"
  [ "$with" = "not loaded" ] && [ "$without" = loaded ] ||
    { echo "expected not loaded with the policy and loaded without it" >&2; exit 1; }
}

# the API image must reap what the verifier orphans wherever it
# runs, not only under compose's `init: true`.
api_init_smoke() {
  local image="$1" cid
  local key=0000000000000000000000000000000000000000000000000000000000000001
  local refused status
  refused="$(timeout 60 docker run --rm --label "$smoke_label" \
    -e DATABASE_URL=postgres://smoke:smoke@127.0.0.1:1/smoke \
    -e CHECKPOINT_OBJECT_STORE=disabled \
    -e EXECUTION_SLOT_LIMIT=1 \
    "$image" 2>&1)" && status=0 || status=$?
  # A pattern match, not `| grep -q`: under pipefail grep's early exit can
  # fail the printf with SIGPIPE.
  if [ "$status" = 0 ] || [ "$status" = 124 ] || [[ "$refused" != *"PLATFORM_SECRET_KEY is required"* ]]; then
    printf '%s\n' "$refused" >&2
    echo "expected the API to refuse to start without the master key (exit $status)" >&2
    exit 1
  fi
  echo "without the master key: exit $status"
  # The default command, with a database that is never reached: the server
  # stays up (readiness answers 503) and nothing here needs it. The
  # installation limits have no code default. A leftover PLATFORM_CONFIG_DIR
  # is not read: it no longer stops the API.
  cid="$(docker run -d --label "$smoke_label" \
    -e DATABASE_URL=postgres://smoke:smoke@127.0.0.1:1/smoke \
    -e PLATFORM_CONFIG_DIR=/config \
    -e CHECKPOINT_OBJECT_STORE=disabled \
    -e EXECUTION_SLOT_LIMIT=1 \
    -e "PLATFORM_SECRET_KEY=$key" \
    "$image")"
  sleep 3
  if [ "$(docker inspect -f '{{.State.Running}}' "$cid")" != true ]; then
    docker logs "$cid" >&2
    echo "API container exited" >&2
    exit 1
  fi
  assert_init_reaps "$image" "$cid"
}

# for the API, for the worker: tini is PID 1, the app is its
# child, and the orphans a timed-out git leaves behind are reaped. `cid` is a
# running container of the image started with its own ENTRYPOINT.
assert_init_reaps() {
  local image="$1" cid="$2" pid1 app_ppid zombies control
  pid1="$(docker exec "$cid" cat /proc/1/comm)"
  echo "PID 1: $pid1"
  [ "$pid1" = tini ] || { echo "expected tini as PID 1, not $pid1" >&2; exit 1; }
  # The app is the only bun in the container at this point.
  app_ppid="$(docker exec "$cid" sh -c 'for d in /proc/[0-9]*; do awk "/^Name:/ { n = \$2 } /^PPid:/ && n == \"bun\" { print \$2 }" "$d/status" 2>/dev/null; done')"
  echo "app parent: $app_ppid"
  [ "$app_ppid" = 1 ] || { echo "expected the app to be tini's child" >&2; exit 1; }
  zombies="$(docker exec "$cid" bun -e "$zombie_probe")"
  echo "zombies after 5 git timeouts under tini: $zombies"
  [ "$zombies" = 0 ] || { echo "expected no zombies" >&2; exit 1; }

  # Negative control: with bun as PID 1 the same probe must find zombies,
  # or the check above proves nothing.
  cid="$(docker run -d --label "$smoke_label" --entrypoint /usr/local/bin/bun \
    "$image" -e 'setInterval(() => {}, 1 << 30)')"
  control="$(docker exec "$cid" bun -e "$zombie_probe")"
  echo "zombies after 5 git timeouts under bun as PID 1: $control"
  [ "$control" -gt 0 ] || { echo "the zombie probe found none without an init" >&2; exit 1; }
}

# the proxy boots from its own image with no source mounted, runs
# unprivileged over code it cannot rewrite, refuses what is not allowlisted,
# and stops on SIGTERM as PID 1.
egress_proxy_smoke() {
  local image="$1" cid status code exit_code
  cid="$(docker run -d --label "$smoke_label" \
    -e WORKER_GATEWAY_URL=http://gateway.example.invalid:3200 "$image")"
  for _ in $(seq 1 30); do
    status="$(docker exec "$cid" bun -e "const r = await fetch('http://127.0.0.1:3128/healthz'); console.log(r.status)" 2>/dev/null || true)"
    [ "$status" = 200 ] && break
    sleep 1
  done
  if [ "$status" != 200 ]; then
    docker logs "$cid" >&2
    echo "egress proxy never answered /healthz" >&2
    exit 1
  fi
  docker exec "$cid" sh -c 'test "$(id -u)" = 1000 && test ! -w /app/src/main.ts && test ! -w /app/src'
  code="$(docker exec "$cid" bun -e "const r = await fetch('http://denied.example.invalid/', { proxy: 'http://127.0.0.1:3128' }); console.log(r.status)")"
  echo "absolute-form request to a host off the allowlist: $code"
  [ "$code" = 403 ] || { echo "expected 403 from the proxy" >&2; exit 1; }
  docker stop -t 10 "$cid" >/dev/null
  exit_code="$(docker inspect -f '{{.State.ExitCode}}' "$cid")"
  echo "exit code after SIGTERM: $exit_code"
  [ "$exit_code" = 0 ] || { echo "expected the proxy to exit 0 on SIGTERM, not be killed" >&2; exit 1; }
}

# A published image holds no test source, testkit or demo tool.
# Two counts: scripts/image-prune.sh's own list run inside the image, and the
# names a published image must not hold, spelled out here so a list that is
# too narrow cannot vouch for itself. Neither may print anything.
assert_published_tree() {
  local image="$1" listed named
  listed="$(docker run --rm --entrypoint sh \
    -v "$(cd "$(dirname "$0")/../.." && pwd)/scripts/image-prune.sh:/tmp/image-prune.sh:ro" \
    "$image" /tmp/image-prune.sh --list /app)"
  # A dependency's own tests (zod's) are not ours: node_modules is skipped.
  named="$(docker run --rm --entrypoint find "$image" /app -name node_modules -prune -o \
    \( -name '*.test.ts' -o -name '*.test.tsx' \
       -o -name '*.snap' -o -name __snapshots__ -o -name pglite-release.ts \
       -o -name testkit -o -name demo-accounts.ts -o -name demo-data.ts \) -print)"
  echo "test sources and demo files in the image: $(printf '%s' "${listed}${named}" | grep -c . || true)"
  if [ -n "${listed}${named}" ]; then
    printf '%s\n%s\n' "$listed" "$named" >&2
    echo "the published image still holds test or demo files" >&2
    exit 1
  fi
}
assert_published_tree "$image"

# Every path the control host's own user can write, by name: none of /app, so
# the running app cannot change its own code. Under the chart's and compose's
# restrictions /tmp alone is left.
assert_writable_paths() {
  local image="$1" found
  # find also exits non-zero on the root-only directories it cannot enter.
  found="$(docker run --rm --entrypoint sh "$image" -c \
    'find / -xdev ! -type l -writable -print 2>/dev/null; :' | LC_ALL=C sort)"
  diff - <(printf '%s\n' "$found") <<'PATHS' || {
/home/bun
/home/bun/.bash_logout
/home/bun/.bashrc
/home/bun/.profile
/run/lock
/run/werft/audit-export
/tmp
/var/tmp
PATHS
    echo "the image's user can write other paths (>) than the listed ones (<)" >&2; exit 1
  }
  found="$(docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
    --tmpfs /tmp:uid=1000,gid=1000 --entrypoint sh "$image" -c \
    'find / -path /proc -prune -o -path /dev -prune -o ! -type l -writable -print 2>/dev/null; :')"
  [ "$found" = /tmp ] || {
    printf '%s\n' "$found" >&2
    echo "expected /tmp alone to be writable on a read-only root" >&2; exit 1
  }
  echo "paths the image's user can write: as listed, none of /app"
}

case "$app" in
  worker)
    # The bundled executable resolves and is the version
    # the engine pin promises. Also non-root, git, git-lfs and gh present,
    # workspace mount point.
    version="$(docker run --rm "$image" claude --version)"
    echo "claude --version: $version"
    grep -q '^2\.1\.334 ' <<<"$version" || { echo "expected 2.1.334"; exit 1; }
    # No other engine's package is in the image.
    docker run --rm "$image" test ! -e node_modules/@openai
    # The engine's machine policy is the repository's file, and the session's
    # user can neither edit it nor add one beside it.
    docker run --rm "$image" cat /etc/claude-code/managed-settings.json |
      diff - "$(dirname "$0")/../../apps/worker/managed-settings.json"
    docker run --rm "$image" sh -c 'test ! -w /etc/claude-code/managed-settings.json && test ! -w /etc/claude-code'
    assert_mods_off "$image"
    docker run --rm "$image" sh -c 'test "$(id -u)" = 1000 && git --version && git lfs version && test -d /workspace'
    # gh: the pinned source build (THIRD_PARTY_NOTICES.md).
    gh_version="$(docker run --rm "$image" gh --version)"
    echo "gh --version: $gh_version"
    [ "${gh_version%%$'\n'*}" = "gh version 2.107.0" ] || { echo "expected gh version 2.107.0" >&2; exit 1; }
    docker run --rm "$image" bun build --target=bun --outdir=/tmp/resolve apps/worker/src/main.ts >/dev/null
    # What skill scripts import: a session cannot install it.
    docker run --rm "$image" sh -c 'python3 -c "import pypdf, reportlab, openpyxl, docx, pdfplumber, pptx, pypdfium2, defusedxml.ElementTree, lxml.etree, pdf2image, PIL.Image, xlsxwriter, cryptography.hazmat.primitives.ciphers" && pdftotext -v && pdftoppm -v'
    "$(dirname "$0")/image-tools.sh" "$image"
    docker run --rm "$image" bun -e "$image_packages_probe"
    docker run --rm "$image" sh -c 'python3 -c "$1" && bun -e "$2"' sh "$sent_files_make" "$sent_files_probe"
    docker run --rm --network none "$image" bun -e "$egress_trace_probe"
    docker run --rm "$image" python3 -c "$skill_copy_probe" patched
    docker run --rm "$image" python3 -S -c "$skill_copy_probe" unpatched
    # THIRD_PARTY_NOTICES: the reportlab wheel's all-rights-reserved fonts are not shipped.
    docker run --rm "$image" sh -c 'cd /usr/local/lib/python3.13/dist-packages/reportlab/fonts && test "$(echo *.pfb)" = "DarkGardenMK.pfb callig15.pfb"'
    # a commit in a fresh repository needs no identity of its own
    # and carries the one the site page explanation/isolation names.
    ident="$(docker run --rm "$image" sh -c 'cd "$(mktemp -d)" && git init -q && git commit -q --allow-empty -m smoke && git log -1 --format="%an <%ae>|%cn <%ce>"')"
    echo "default commit identity: $ident"
    expected="Werft <noreply@werft.invalid>"
    [ "$ident" = "$expected|$expected" ] || { echo "expected $expected as author and committer" >&2; exit 1; }
    # the App bot identity the worker writes (git-trailers.ts) wins over it
    bot="smoke[bot] <1+smoke[bot]@users.noreply.github.com>"
    ident="$(docker run --rm "$image" sh -c 'mkdir -p "$HOME/.werft" && printf "[user]\n\tname = \"smoke[bot]\"\n\temail = 1+smoke[bot]@users.noreply.github.com\n" >"$HOME/.werft/git-identity" && cd "$(mktemp -d)" && git init -q && git commit -q --allow-empty -m smoke && git log -1 --format="%an <%ae>|%cn <%ce>"')"
    echo "App bot commit identity: $ident"
    [ "$ident" = "$bot|$bot" ] || { echo "expected $bot as author and committer" >&2; exit 1; }
    # Its own ENTRYPOINT, a command standing in for the worker's: the
    # scheduler overrides Cmd only when it launches a worker.
    assert_init_reaps "$image" "$(docker run -d --label "$smoke_label" \
      "$image" bun -e 'setInterval(() => {}, 1 << 30)')"
    # The workspace inode helper runs from this image with its own
    # entrypoint: every tool its script calls must be here.
    docker run --rm --entrypoint /bin/sh "$image" -c \
      'xfs_io -V && xfs_quota -V && command -v awk sed stat mknod mkdir >/dev/null'
    # The docker session's docker-disk init container runs this image as the
    # worker does, with the command the scheduler gives it
    # (DOCKER_DISK_COMMAND, specs.ts): the docker disk's XFS image file.
    disk="$(mktemp -d)"
    chmod 0777 "$disk"
    docker run --rm --network none --read-only --cap-drop ALL \
      --security-opt no-new-privileges --user 1000:1000 \
      --env WERFT_DOCKER_DISK_BYTES=$((512 * 1024 * 1024)) \
      --volume "$disk:/disk" --entrypoint /bin/sh "$image" -c \
      'set -e; truncate -s "$WERFT_DOCKER_DISK_BYTES" /disk/docker.img; exec mkfs.xfs -q -f /disk/docker.img'
    [ "$(head -c 4 "$disk/docker.img")" = XFSB ] || { echo "the docker disk image is no XFS file system" >&2; exit 1; }
    rm -rf "$disk"
    ;;
  control-host)
    assert_writable_paths "$image"
    # git: the checkpoint bundle verifier spawns it.
    docker run --rm "$image" sh -c 'test "$(id -u)" = 1000 && test ! -e node_modules/@anthropic-ai && git --version && bun --version'
    # gitleaks: the pinned build and its licenses (THIRD_PARTY_NOTICES.md).
    gitleaks_version="$(docker run --rm "$image" gitleaks version)"
    echo "gitleaks version: $gitleaks_version"
    [ "$gitleaks_version" = 8.30.1 ] || { echo "expected gitleaks 8.30.1" >&2; exit 1; }
    docker run --rm "$image" test -s /usr/local/share/doc/gitleaks/LICENSE
    docker run --rm "$image" test -s /usr/local/share/doc/gitleaks/GO-LICENSE
    docker run --rm "$image" test -s /usr/local/share/doc/gitleaks/modules/github.com/andybalholm/brotli@v1.2.7/LICENSE
    docker run --rm "$image" bun -e "$gitleaks_probe"
    docker run --rm "$image" bun -e "$skill_gate_probe"
    api_init_smoke "$image"
    # The docs the built-in `werft` MCP server answers from, in all three
    # languages: without them the API refuses to start.
    docker run --rm "$image" bun -e 'import { installedWerftDocs } from "./apps/control-host/src/api/werft-docs.ts"; const paths = installedWerftDocs().map((f) => f.path); for (const p of ["index.mdx", "index.en.mdx", "index.ja.mdx"]) if (!paths.includes(p)) throw new Error("no " + p); console.log("werft docs in the image:", paths.length, "pages")'
    # Every import of the pruned tree resolves: bundling the role entry point
    # follows them all, so one into a removed file fails the build here.
    docker run --rm "$image" bun build --target=bun --outdir=/tmp/resolve apps/control-host/src/main.ts >/dev/null
    # DEMO_ACCOUNTS=local has nothing to run in a published image: the CLI is
    # absent, and bun says so. Any other failure (a refusal exits 2 with
    # "demo accounts refused") would mean the file is there.
    demo="$(docker run --rm -e DEMO_ACCOUNTS=local "$image" bun run apps/control-host/src/cli/demo-accounts.ts 2>&1)" && {
      echo "expected the demo-account CLI to be absent" >&2; exit 1
    }
    [[ "$demo" == *"Module not found"* ]] || { printf '%s\n' "$demo" >&2; echo "expected a missing-module error from the demo-account CLI" >&2; exit 1; }
    echo "demo-account CLI in the published image: absent"
    # The server commands are the ones scripts/server-commands.txt names.
    diff <(grep -v '^#' "$(dirname "$0")/../../scripts/server-commands.txt" | grep . | LC_ALL=C sort) \
      <(docker run --rm --entrypoint find "$image" apps/control-host/src/cli -mindepth 1 -printf '%P\n' | LC_ALL=C sort) || {
      echo "the image's server commands (>) are not those of scripts/server-commands.txt (<)" >&2; exit 1
    }
    echo "server commands in the published image: as listed"
    # One executable for every role; it refuses to guess one.
    if docker run --rm "$image" bun run apps/control-host/src/main.ts >/dev/null 2>&1; then
      echo "expected the executable to refuse a missing role" >&2; exit 1
    fi
    ;;
  egress-proxy)
    egress_proxy_smoke "$image"
    ;;
  *)
    echo "unknown app: $app" >&2
    exit 2
    ;;
esac
