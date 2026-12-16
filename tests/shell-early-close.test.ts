import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// `producer | grep -q` and `producer | head` stop reading once they have their
// answer. A producer still writing gets SIGPIPE, and under pipefail the whole
// pipeline reports 141: a match reads as no match, or set -e ends the script.
// Read a here-string (`grep -q x <<<"$v"`) or a reader that takes all of its
// input (`sed -n 1p`) instead. `grep x >/dev/null` is no fix: GNU grep also
// stops at the first match then.
const EARLY_CLOSE =
  /(?<!\|)\|&?(?!\|)\s*(?:\w+=\S*\s+)*(?:command\s+)?(?:head(?![\w-])|[ef]?grep(?:\s+(?:-\S+|\d+))*?\s+(?:-[A-Za-z]*q[A-Za-z]*|--quiet|--silent)(?![\w-]))/;

// Each entry names one command as written and why its early close is harmless.
const ALLOWED: { at: string; why: string }[] = [
  {
    at: `deploy/kind/netpol.sh: via_proxy="http_proxy=http://\${proxy}:3128 wget -S -T 4 -O /dev/null http://localstack:4566/ 2>&1 | grep -q 'HTTP/'"`,
    why: "runs in the probe Pod's sh -c, which sets no pipefail",
  },
  {
    at: `deploy/kind/replicas.sh: kw exec replicas-probe -- sh -c "http_proxy=http://\${ip}:3128 wget -S -T 5 -O /dev/null http://localstack:4566/ 2>&1 | grep -q 'HTTP/'" ||`,
    why: "runs in the probe Pod's sh -c, which sets no pipefail",
  },
  {
    at: `apps/worker/git-hooks/werft-trailers.sh: printf '%s\\n' "$last" | grep -qxF -- "$line" && continue`,
    why: "sourced only by the image's #!/bin/sh hooks, which set no pipefail and have no here-string",
  },
];

/** The commands of `script` that pipe into an early-closing reader. */
function earlyClosing(script: string): string[] {
  const found: string[] = [];
  let command = "";
  for (const line of script.split("\n")) {
    if (/^\s*#/.test(line)) continue;
    command += line.trim();
    // A trailing `\` or single `|` carries the command onto the next line.
    if (/\\$|(?<!\|)\|$/.test(command)) {
      command = `${command.replace(/\\$/, "").trimEnd()} `;
      continue;
    }
    if (EARLY_CLOSE.test(command)) found.push(command);
    command = "";
  }
  return found;
}

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Every tracked script bash may run: only a #!/bin/sh one that never names pipefail cannot. */
function shellScripts(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "*.sh"], {
    cwd: root,
  });
  if (listed.exitCode !== 0) throw new Error(listed.stderr.toString());
  return listed.stdout
    .toString()
    .split("\0")
    .filter(Boolean)
    .filter((path) => {
      const text = read(path);
      // A sourced library has no pipefail line of its own and runs under its
      // caller's, so the file's own text cannot clear it.
      return !text.startsWith("#!/bin/sh") || text.includes("pipefail");
    });
}

type Step = { run?: string; shell?: string };
type Defaults = { run?: { shell?: string } };
type Workflow = {
  defaults?: Defaults;
  jobs?: Record<string, { defaults?: Defaults; steps?: Step[] }>;
  runs?: { steps?: Step[] };
};

/** The run blocks under pipefail: `shell: bash` turns it on, the default shell does not. */
function pipefailRunBlocks(): { path: string; run: string }[] {
  const paths = [
    ...readdirSync(join(root, ".github/workflows"))
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => `.github/workflows/${name}`),
    ...readdirSync(join(root, ".github/actions")).map(
      (name) => `.github/actions/${name}/action.yml`,
    ),
  ];
  return paths.flatMap((path) => {
    const parsed = Bun.YAML.parse(read(path)) as Workflow;
    const jobs = [
      ...Object.values(parsed.jobs ?? {}),
      ...(parsed.runs
        ? [{ defaults: undefined, steps: parsed.runs.steps }]
        : []),
    ];
    return jobs.flatMap((job) =>
      (job.steps ?? []).flatMap(({ run, shell }) => {
        if (!run) return [];
        const effective =
          shell ?? job.defaults?.run?.shell ?? parsed.defaults?.run?.shell;
        return effective === "bash" || run.includes("pipefail")
          ? [{ path, run }]
          : [];
      }),
    );
  });
}

describe("early-closing pipes under pipefail", () => {
  test("finds a reader that stops early, however the command is written", () => {
    for (const command of [
      `printf '%s\\n' "$log" | grep -q noop`,
      `helm show values "$chart" | grep -q '^  catalogEnv:'; then`,
      `if printf '%s\\n' "$services" | grep -qx stack-cleanup &&`,
      `line="$(grep restored "$log" | head -n1)"`,
      "docker ps |head -1",
      "list | grep -E -q x",
      "list | LC_ALL=C grep --quiet x",
      "list |& grep -Fxq x",
      "list |\n  head -n 1",
      "list \\\n  | grep -m 1 -q x",
    ])
      expect(earlyClosing(command), command).toHaveLength(1);
    for (const command of [
      'grep -q noop <<<"$log"',
      "list | sed -n 1p",
      "list | grep -c x || head file",
      "list | grep x | header-count -q",
      "# list | head -n 1",
      'head -n 1 "$file"',
    ])
      expect(earlyClosing(command), command).toEqual([]);
  });

  test("no script or pipefail run block pipes into one, beyond the listed ones", () => {
    const scripts = shellScripts();
    expect(scripts).toContain("scripts/restore.sh");
    expect(scripts).toContain("deploy/kind/lib.sh");
    const blocks = pipefailRunBlocks();
    expect(blocks.map((block) => block.path)).toContain(
      ".github/actions/bun-setup/action.yml",
    );
    const found = [
      ...scripts.flatMap((path) =>
        earlyClosing(read(path)).map((command) => `${path}: ${command}`),
      ),
      ...blocks.flatMap(({ path, run }) =>
        earlyClosing(run).map((command) => `${path}: ${command}`),
      ),
    ];
    expect(found.sort()).toEqual(ALLOWED.map((entry) => entry.at).sort());
  });
});
