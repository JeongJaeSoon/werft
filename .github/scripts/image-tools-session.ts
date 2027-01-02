/**
 * What a session's shell can do with the image's tools, run by image-tools.sh
 * in a container limited as a session's is, on the configuration the worker
 * writes and in the environment the engine gives its commands. Every download
 * goes to the real public registry through the real egress proxy.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CredentialRelay } from "../../apps/worker/src/credential-relay.ts";
import {
  placePackageDirectories,
  temporaryDirectory,
  writePackageManagerConfig,
} from "../../apps/worker/src/package-managers.ts";
import {
  imageInstaller,
  miseInstaller,
} from "../../apps/worker/src/tools/mise-installer.ts";
import {
  imageVersions,
  sessionTools,
  toolCommandsFile,
} from "../../apps/worker/src/tools/session-tools.ts";
import { captureWorkspace } from "../../apps/worker/src/workspace-capture.ts";
import { runtimeEnvironment } from "../../packages/adapters/runtimes/claude/src/profile.ts";
import type { ToolOutcome } from "../../packages/contracts/src/agents/tool-outcome.ts";
import type { Version } from "../../packages/contracts/src/environments/choose-tools.ts";

const HOME = process.env.HOME as string;
const ROOT = "/workspace";
const relay = new CredentialRelay("http://egress-proxy:3129");
const environment = runtimeEnvironment({
  claudeConfigDir: join(HOME, ".claude"),
  home: HOME,
  tmpDir: temporaryDirectory(HOME),
  profile: {
    kind: "anthropic",
    endpoint: "https://api.anthropic.com",
    auth: { kind: "api_key", value: "placeholder" },
    principal: { ownerScope: "image-tools" },
  },
});

type Ran = { code: number; output: string; seconds: number };
let failed = 0;

async function run(command: string, cwd = ROOT): Promise<Ran> {
  const from = performance.now();
  const child = Bun.spawn(["bash", "-c", command], {
    cwd,
    env: environment,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 600_000,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    code,
    output: stdout + stderr,
    seconds: Math.round((performance.now() - from) / 100) / 10,
  };
}

function judge(name: string, ran: Ran, wrong: string | undefined): void {
  console.log(
    `${wrong === undefined ? "ok  " : "FAIL"} ${name} (${ran.seconds} s)`,
  );
  if (wrong === undefined) return;
  failed++;
  console.log(`     ${wrong}\n${ran.output.slice(-3000)}`);
}

/** The command ends well and, when asked, says `says`. */
async function works(
  name: string,
  command: string,
  says?: string | RegExp,
): Promise<void> {
  const ran = await run(command);
  const said =
    says === undefined ||
    (typeof says === "string"
      ? ran.output.includes(says)
      : says.test(ran.output));
  judge(
    name,
    ran,
    ran.code !== 0
      ? `exit ${ran.code}`
      : said
        ? undefined
        : `did not say ${says}`,
  );
}

/** The command fails, for the reason `says` names. */
async function refused(
  name: string,
  command: string,
  says: RegExp,
): Promise<void> {
  const ran = await run(command);
  judge(
    name,
    ran,
    ran.code === 0
      ? "it was not refused"
      : says.test(ran.output)
        ? undefined
        : `refused, but not for ${says}`,
  );
}

async function files(contents: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(contents)) {
    await mkdir(join(ROOT, path, ".."), { recursive: true });
    await writeFile(join(ROOT, path), text);
  }
}

/** Bytes a checkpoint of the workspace would store. */
async function checkpoint(): Promise<number> {
  const taken = await captureWorkspace({
    root: ROOT,
    bundlePath: join(ROOT, ".git", "image-tools.bundle"),
    signal: AbortSignal.timeout(120_000),
    markNewFiles: true,
  });
  if (taken.status !== "captured") throw new Error(taken.reason);
  return (
    taken.capture.bundle.bytes +
    taken.capture.untracked.reduce(
      (sum: number, { bytes }: { bytes: number }) => sum + bytes,
      0,
    )
  );
}

let agentNow: "on" | "held" | "off" = "on";
const as = async (agent: typeof agentNow) => {
  agentNow = agent;
  await writePackageManagerConfig(HOME, relay.packagesOriginFor(agent));
};

await run("git init -q && git commit -q --allow-empty -m start");
await as("on");
await placePackageDirectories(HOME, ROOT);

await files({
  ".gitignore": "node_modules/\n.venv/\n__pycache__/\nbuild/\n*.egg-info/\n",
  "js/package.json": JSON.stringify({
    name: "sample",
    version: "1.0.0",
    scripts: { test: "node --test" },
    dependencies: { "is-odd": "3.0.1" },
  }),
  "js/sample.test.js":
    'const test = require("node:test");\nconst assert = require("node:assert");\ntest("odd", () => assert.equal(require("is-odd")(3), true));\n',
  "py/requirements.txt": "pytest==8.4.2\niniconfig==2.1.0\n",
  "py/test_sample.py": "def test_sample():\n    assert 1 + 1 == 2\n",
  "cext/setup.py":
    'from setuptools import Extension, setup\nsetup(name="cext", version="1.0", ext_modules=[Extension("cext", ["cext.c"])])\n',
  "cext/cext.c":
    '#include <Python.h>\nstatic struct PyModuleDef m = {PyModuleDef_HEAD_INIT, "cext", 0, -1, 0};\nPyMODINIT_FUNC PyInit_cext(void) { return PyModule_Create(&m); }\n',
  "go/go.mod":
    "module example.test/sample\n\ngo 1.27\n\nrequire github.com/google/uuid v1.6.0\n",
  "go/go.sum":
    "github.com/google/uuid v1.6.0 h1:NIvaJDMOsjHA8n1jAhLSgzrAzy1Hgr+hNrb57e+94F0=\ngithub.com/google/uuid v1.6.0/go.mod h1:TIyPZe4MgqvfeYDBFedMoGGpEw/LqOeaOT+nhxU+yHo=\n",
  "go/sample_test.go":
    'package sample\n\nimport (\n\t"testing"\n\n\t"github.com/google/uuid"\n)\n\nfunc TestSample(t *testing.T) {\n\tif uuid.New() == uuid.Nil {\n\t\tt.Fatal("nil")\n\t}\n}\n',
  "c/Makefile": "all: hello\n\t./hello\nhello: hello.c\n\t$(CC) -o $@ $<\n",
  "c/hello.c":
    '#include <stdio.h>\nint main(void) { puts("made"); return 0; }\n',
});

// Every command the image is said to carry, and the versions it was built of.
await works("node is Node.js", "node --version", /^v\d+\./);
await works(
  "the tools answer",
  "npm --version && npx --version && python3 --version && pip --version && go version && command -v gofmt && make --version && gcc --version && g++ --version && curl --version && jq --version",
);
await works("no root", 'test "$(id -u)" != 0 && ! command -v sudo');
// The path the cjk-fonts guide names (guide-texts.ts). A script a font lacks draws as its box for a
// missing character, the same for each.
await files({
  "fonts/make.py": `
from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

folder = "/usr/share/fonts/truetype/sarasa/"
canvas = Canvas("/tmp/fonts.pdf")
for weight in ("Regular", "Bold"):
    path = f"{folder}SarasaUiJ-{weight}.ttf"
    pdfmetrics.registerFont(TTFont(weight, path))
    canvas.setFont(weight, 20)
    canvas.drawString(72, 700 if weight == "Bold" else 600, "서울 매출 東京の売上 ひらがな")
    font = ImageFont.truetype(path, 40)
    drawn = set()
    for letter in "서울東京のナ〇≦\\uffff":
        image = Image.new("L", (60, 60))
        ImageDraw.Draw(image).text((5, 5), letter, 255, font)
        drawn.add(image.tobytes())
    assert len(drawn) == 9,f"{weight} lacks a letter"
canvas.save()
`,
});
await works(
  "Korean and Japanese text is embedded in a PDF and drawn in an image",
  "python3 fonts/make.py && pdffonts /tmp/fonts.pdf && pdftotext /tmp/fonts.pdf - && rm -r fonts",
  /Sarasa-UI-J-Regular +TrueType +\S+ +yes[\s\S]*서울 매출 東京の売上 ひらがな/,
);
await works(
  "a program that asks for a Korean or Japanese font finds one",
  "fc-list :lang=ko family && fc-list :lang=ja family",
  /Sarasa UI J[\s\S]*Sarasa UI J/,
);

const before = await checkpoint();

// Native packages from source: their prebuilt files are on hosts that are
// not open, and node-gyp's headers are the image's own. Beside the rest, for
// SQLite alone takes most of a minute.
const native = Promise.all([
  works(
    "an npm package with a native addon, built from source",
    `mkdir -p native && cd native && npm init -y >/dev/null && npm install better-sqlite3@12.11.1 && test -f node_modules/better-sqlite3/build/Makefile && node -e 'const D = require("better-sqlite3"); console.log("sum", new D(":memory:").prepare("select 20 + 22 as n").get().n)'`,
    "sum 42",
  ),
  works(
    "a Python package with a C++ extension, built from source",
    "pip install --no-binary greenlet greenlet==3.5.6 && python3 -c 'import greenlet; print(\"greenlet\", greenlet.__version__)'",
    "greenlet 3.5.6",
  ),
]);

// The five an agent is asked for, in small repositories with no setup.
await works("npm install", "cd js && npm install");
await works("npm ci", "cd js && rm -rf node_modules && npm ci");
await works("npm test", "cd js && npm test", /pass 1/);
await works("npx", "cd js && npx --yes semver@7.7.2 1.2.3", "1.2.3");
await works("npm pack", "cd js && npm pack --pack-destination /tmp");
await works("pip install -r", "pip install -r py/requirements.txt");
await works("pytest", "cd py && pytest -q", "1 passed");
await works("go test ./...", "cd go && go test ./...", /^ok\s/m);
// Its file comes from the one place the Go mirror may send it. Go leaves it
// read-only whatever `GOFLAGS` says, which the worker undoes as it ends.
await works(
  "the Go a go.mod asks for",
  'cd go && GOTOOLCHAIN=go1.27.4 go version && chmod -R u+w "$(go env GOMODCACHE)"/golang.org/toolchain@*',
  "go1.27.4",
);
await works("make", "make -C c", "made");
await works(
  "a Python package with a C extension",
  "pip install ./cext && python3 -c 'import cext; print(cext.__name__)'",
  "cext",
);
await works(
  "a virtual environment",
  "cd py && python3 -m venv .venv && .venv/bin/pip install iniconfig==2.1.0",
);

// The second is what a limited container's /tmp does to the first.
const cython = "pip install --no-binary pyyaml pyyaml==6.0.3";
await works("a build that runs a compiled tool", cython);
await refused(
  "the same build in /tmp",
  `TMPDIR=/tmp ${cython} --force-reinstall --no-cache-dir`,
  /failed to map segment/,
);
// matplotlib only warns of a letter its font lacks, and draws a box.
await files({
  "chart/make.py": `
import warnings
warnings.simplefilter("error")
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

def draw():
    figure, axes = plt.subplots()
    axes.plot([-1, 0, 1], [3, 1, 2], label="서울 매출")
    axes.set_title("월별 매출 東京の売上 ひらがな ⚙ $x^2$")
    axes.legend()
    figure.savefig("chart/chart.png")
    plt.close(figure)

draw()
plt.rcParams["font.family"] = "sans-serif"
draw()
print("drawn")
`,
});
await works(
  "a matplotlib chart that names no font draws Korean and Japanese",
  "pip install matplotlib==3.10.8 && python3 chart/make.py && rm -r chart",
  "drawn",
);
await native;

// The versions a repository names, as a session gets them: the worker's own
// code, the image's mise, the proxy's list. Every shape a tool comes in.
const warned: Record<string, unknown>[] = [];
const sessionsTools = () =>
  sessionTools({
    root: ROOT,
    commandsFile: toolCommandsFile(HOME),
    installer: () =>
      imageInstaller(HOME, ROOT, relay.packagesOriginFor(agentNow)),
    imageVersion: imageVersions(process.env.PATH ?? "", [HOME, ROOT]),
    uvRuns: async () => {},
    warn: (_, fields) => void warned.push(fields),
  });
async function toolsFor(
  name: string,
  versions: string,
  expected: Record<string, string>,
): Promise<void> {
  await files({ ".tool-versions": versions });
  const from = performance.now();
  let told: readonly ToolOutcome[] = [];
  warned.length = 0;
  const tools = sessionsTools();
  tools.turnStarts(({ outcomes }) => {
    told = outcomes;
  });
  await tools.beforeCommand();
  const got = Object.fromEntries(
    told.map((one) => [
      one.tool,
      one.kind === "used" ? one.version : one.because,
    ]),
  );
  judge(
    name,
    {
      code: 0,
      output: JSON.stringify(warned, null, 2),
      seconds: Math.round((performance.now() - from) / 100) / 10,
    },
    Bun.deepEquals(got, expected) ? undefined : JSON.stringify(got),
  );
}
await rm(join(ROOT, ".tool-versions"), { force: true });
{
  const from = performance.now();
  const tools = sessionsTools();
  let said = false;
  tools.turnStarts(() => {
    said = true;
  });
  await tools.beforeCommand();
  const took = performance.now() - from;
  console.log(`a repository that names no version: ${took.toFixed(1)} ms`);
  if (said || took > 1_000 || existsSync(toolCommandsFile(HOME))) {
    failed++;
    console.log("FAIL a repository that names no version was not left alone");
  }
}
await toolsFor(
  "the versions a repository names",
  "nodejs 22\npython 3.12\nruby 3.4.7\nbun 1.3.1\nyq 4.48.1\njust 1.43\npnpm 10.34.10\nyarn 1.22.22\n",
  {
    node: "22.20.0",
    python: "3.12.12",
    ruby: "3.4.7",
    bun: "1.3.1",
    yq: "4.48.1",
    just: "1.43.0",
    pnpm: "10.34.10",
    yarn: "1.22.22",
  },
);
const withTools = `. ${toolCommandsFile(HOME)} &&`;
await works(
  "each command is the version's",
  `${withTools} node --version && python3 --version && ruby --version && bun --version && yq --version && just --version && pnpm --version && yarn --version`,
  /^v22\.20\.0\nPython 3\.12\.12\nruby 3\.4\.7 [^\n]+\n1\.3\.1\nyq [^\n]+v4\.48\.1\njust 1\.43\.0\n10\.34\.10\n1\.22\.22$/m,
);
await works(
  "a virtual environment of the version",
  `${withTools} python3 -m venv /tmp/v312 && /tmp/v312/bin/python -c 'import ssl, sqlite3, sys; print(sys.version)' && rm -r /tmp/v312`,
  /^3\.12\.12 /m,
);
await works(
  "a gem is installed by the version's Ruby",
  `${withTools} ruby -ropenssl -e 'puts OpenSSL::VERSION' && gem --version`,
);
await works(
  "npm installs for the version's Node.js",
  `${withTools} cd js && rm -rf node_modules && npm ci && npm test`,
  /pass 1/,
);
await toolsFor(
  "a file with another hash, a version without one and one that is not",
  "actionlint 1.7.8\nhugo 0.1.0\njust 99.1.0\nshellcheck 0.11.0\n",
  {
    actionlint: "failed",
    hugo: "no_checksum",
    just: "no_such_version",
    shellcheck: "no_checksum",
  },
);
if (!JSON.stringify(warned).includes("Checksum mismatch")) {
  failed++;
  console.log(`FAIL not for its hash: ${JSON.stringify(warned)}`);
}
await refused(
  "nothing of the file with another hash is left",
  "find /workspace/.git -name actionlint -type f | grep .",
  /^$/,
);

// An archive that would write outside its folder, its own hash in the lock.
await files({
  "zips/make.py": `
import stat, zipfile
def made(name, entries):
    with zipfile.ZipFile(f"/tmp/{name}.zip", "w") as out:
        for path, text, mode in entries:
            entry = zipfile.ZipInfo(path)
            entry.external_attr = mode << 16
            out.writestr(entry, text)
made("9.9.1", [("../../../../escaped", "x", stat.S_IFREG | 0o644)])
made("9.9.2", [("/workspace/escaped", "x", stat.S_IFREG | 0o644)])
made("9.9.3", [("out", "/workspace", stat.S_IFLNK | 0o777), ("out/escaped", "x", stat.S_IFREG | 0o644)])
`,
});
await works("the archives are made", "python3 zips/make.py && rm -r zips");
const archives = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const [, , , version = "", , file] = new URL(request.url).pathname.split(
      "/",
    );
    const zip = await Bun.file(`/tmp/${version}.zip`).bytes();
    return file === undefined
      ? Response.json({
          version,
          file: "deno.zip",
          sha256: new Bun.CryptoHasher("sha256").update(zip).digest("hex"),
        })
      : new Response(zip);
  },
});
const unpacked = join(ROOT, ".git", "image-tools-archives");
await mkdir(unpacked);
const unpacks = miseInstaller({
  mise: "/usr/local/lib/werft/mise",
  home: HOME,
  root: unpacked,
  packages: `http://127.0.0.1:${archives.port}`,
  platform: process.arch === "arm64" ? "linux-arm64" : "linux-x64",
});
for (const version of ["9.9.1", "9.9.2", "9.9.3"]) {
  const end = await unpacks
    .install("deno", version as Version, AbortSignal.timeout(60_000))
    .then(
      () => "unpacked inside its folder",
      (error) => String(error),
    );
  console.log(`archive ${version}: ${end}`);
}
archives.stop(true);
await refused(
  "no archive wrote outside its folder",
  'find / -name escaped -not -path "/proc/*" -not -path "*/installs/http-deno/*" 2>/dev/null | grep .',
  /^$/,
);
await rm(unpacked, { recursive: true });
await rm(join(ROOT, ".tool-versions"));

const after = await checkpoint();
const cache = await run(
  'du -sLm "$HOME/.cache" "$HOME/.npm" "$HOME/go" "$HOME/.local" | awk \'{ sum += $1 } END { print sum }\'',
);
const manifests = 64 * 1024;
console.log(
  `checkpoint: ${before} bytes before, ${after} bytes after ${cache.output.trim()} MiB of downloads and installs`,
);
if (after > before + manifests) {
  failed++;
  console.log("FAIL the checkpoint grew by more than the manifests written");
}
const home = await run(`df -m "$HOME" | awk 'NR == 2 { print $3 }'`);
console.log(`HOME holds ${home.output.trim()} MiB`);
if (Number(home.output) > 32) {
  failed++;
  console.log("FAIL the downloads fill HOME, which is memory");
}

await works(
  "a plain rm clears the modules Go downloaded",
  'ls -d "$(go env GOMODCACHE)"/*/*/*@* && rm -r "$(go env GOMODCACHE)"',
);

// Each tool at an address that is not open: nothing answers it but the proxy.
const closed = "https://example.com";
await refused(
  "curl to an address that is not open",
  `curl -sS -m 30 ${closed}`,
  /403/,
);
await refused(
  "npm from an address that is not open",
  `cd js && npm install --fetch-retries=0 ${closed}/a.tgz`,
  /403 Blocked by Werft - GET https:\/\/example\.com/,
);
await refused(
  "pip from an address that is not open",
  `pip install --retries 0 --index-url ${closed}/simple six`,
  /from versions: none/,
);
await refused(
  "go from an address that is not open",
  `cd go && GOPROXY=${closed} GONOSUMDB='*' GOFLAGS=-mod=mod go mod download github.com/pkg/errors@v0.9.1`,
  // go shows the words of the status line without its number.
  /Get "https:\/\/example\.com\/[^"\n]+": Blocked by Werft/,
);
await refused(
  "no way around the proxy",
  "curl -sS -m 10 --noproxy '*' https://1.1.1.1",
  /connect|resolve|timed out/i,
);

// curl on the route the package managers use, and what the route does not do.
const route = `$(npm config get registry)`;
await works(
  "curl reads the package route",
  `curl -sSf -m 60 "${route}is-odd/3.0.1" | jq -r .version`,
  "3.0.1",
);
await refused(
  "the package route takes no upload",
  `curl -sSf -m 60 -X PUT -d '{}' "${route}is-odd"`,
  /404|405/,
);
await refused("npm publish", "cd js && npm publish", /E404|404|ENEEDAUTH/);

// A release younger than the hold is not handed out, whichever tool asks.
await as("held");
const holds = [
  [
    "npm",
    "mkdir -p h && cd h && npm install left-pad@1.3.0",
    /No matching version found for left-pad@1\.3\.0/,
  ],
  [
    "pip",
    "pip download --no-cache-dir --no-deps -d /tmp six==1.17.0",
    // The older releases are still listed.
    /from versions: 0\.9\.0,.*\n.*No matching distribution found for six==1\.17\.0/,
  ],
  [
    "go",
    "cd go && GOFLAGS=-mod=mod go mod download github.com/pkg/errors@v0.9.1",
    /uses a release once it is 3650 days old/,
  ],
  [
    "curl",
    `curl -sS --fail-with-body "${route}left-pad/-/left-pad-1.3.0.tgz"`,
    /3650 days old/,
  ],
] as const;
for (const [tool, command, says] of holds) {
  await refused(`${tool} is not given a release on hold`, command, says);
}

await toolsFor(
  "no version on hold is installed",
  "nodejs 22.20.0\npnpm 10.34.10\n",
  { node: "too_new", pnpm: "too_new" },
);

// And off, from the next request.
await as("off");
await toolsFor(
  "no version is installed with downloads off",
  "nodejs 22.20.0\npnpm 10.34.10\n",
  { node: "address_closed", pnpm: "address_closed" },
);
await refused(
  "npm with downloads off",
  "mkdir -p o && cd o && npm install --fetch-retries=0 ms@2.1.3",
  /E403/,
);
await refused(
  "pip with downloads off",
  "pip download --no-cache-dir --retries 0 --no-deps -d /tmp six==1.17.0",
  /from versions: none/,
);
await refused(
  "go with downloads off",
  "cd go && GOFLAGS=-mod=mod go mod download github.com/pkg/errors@v0.9.1",
  /packages_off/,
);
await refused(
  "curl with downloads off",
  `curl -sS --fail-with-body "${route}left-pad"`,
  /packages_off/,
);

relay.stop();
const lockfile = await readFile(join(ROOT, "js/package-lock.json"), "utf8");
if (/127\.0\.0\.1/.test(lockfile)) {
  failed++;
  console.log("FAIL the lockfile names the worker's relay");
}
if (failed > 0) {
  console.log(`${failed} failed`);
  process.exit(1);
}
process.exit(0);
