import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// docker-probe.sh itself, with every command that touches a network or a
// packet rule replaced: the PATH holds the stand-ins and plain text tools only.

const bin = mkdtempSync(join(tmpdir(), "docker-probe-"));
afterAll(() => rmSync(bin, { force: true, recursive: true }));

const TEXT_TOOLS = ["awk", "cat", "grep", "head", "mkdir", "tr"];
for (const tool of TEXT_TOOLS) {
  const path = Bun.which(tool);
  if (path === null) throw new Error(`${tool} is not here`);
  symlinkSync(path, join(bin, tool));
}
const standIn = (name: string, script: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, name), 0o755);
};
standIn("sleep", "exit 0");
standIn("ping", "exit 1");
standIn(
  "ip",
  `echo "$*" >>"$CALLS"
  case "$*" in
    "-4 route show"*) echo "default via 10.42.0.1" ;;
    "neigh show"*) echo "10.42.0.1 lladdr 02:00:00:00:00:01 REACHABLE" ;;
  esac`,
);
for (const tool of ["iptables", "ip6tables"]) {
  // -S prints what the table holds; the rest clears it.
  standIn(
    tool,
    'case "$*" in *-S) [ "$RULES" != unread ] || exit 1; echo "$RULES" ;; esac',
  );
}
// nc -z -w 3 <host> <port>, by host.
standIn(
  "nc",
  `case "$4" in
    proxy | answers) exit 0 ;;
    192.0.2.1) exit "$CONTROL" ;;
    once)
      echo x >>"$CALLS.once"
      [ "$(grep -c x "$CALLS.once")" -eq 2 ] ;;
    no-name) echo "nc: bad address 'no-name'"; exit 1 ;;
    usage) echo "Usage: nc [OPTIONS] HOST PORT"; exit 1 ;;
    option) echo "nc: unrecognized option: z"; exit 1 ;;
    denied) echo "nc: Permission denied"; exit 1 ;;
    not-run) exit 126 ;;
    not-there) exit 127 ;;
    *) exit 1 ;;
  esac`,
);

let runs = 0;
/** What the probe says, in order, its targets by name. */
function probe(
  hosts: readonly string[] = [],
  { control = 1, rules = "-P OUTPUT ACCEPT" } = {},
) {
  const calls = join(bin, `calls-${++runs}`);
  const ran = Bun.spawnSync(
    [
      "/bin/sh",
      join(import.meta.dir, "docker-probe.sh"),
      "proxy 3128",
      ...hosts.map((host) => `${host} tcp ${host} 1`),
    ],
    {
      env: {
        CALLS: calls,
        CONTROL: String(control),
        PATH: bin,
        RULES: rules,
      },
    },
  );
  ipCalls = readFileSync(calls, "utf8").trim().split("\n");
  return ran.stdout
    .toString()
    .trim()
    .split("\n")
    .map((line) => line.replace("werft-docker-probe: ", "").trim());
}
/** What the last probe ran `ip` with. */
let ipCalls: string[] = [];

test("the node is tried over its own link, and the Pod's addresses and routes are only read", () => {
  expect(probe(["@node-link-local@"])).toContain(
    "target @node-link-local@ 3 0",
  );
  expect(ipCalls.length).toBeGreaterThan(0);
  expect(ipCalls.filter((call) => !call.includes(" show "))).toEqual([]);
});

test("the tries that got an answer are counted, out of those that could run", () => {
  const tries = {
    answers: "3 3",
    once: "3 1",
    silent: "3 0",
    "no-name": "0 0",
    usage: "0 0",
    option: "0 0",
    denied: "0 0",
    "not-run": "0 0",
    "not-there": "0 0",
  };
  const said = probe(Object.keys(tries));
  expect(said.filter((line) => line.startsWith("target ")).sort()).toEqual(
    Object.entries(tries)
      .map(([host, counts]) => `target ${host} ${counts}`)
      .sort(),
  );
  expect(said.at(-1)).toBe("end");
});

test("a connection taken where nothing answers is said", () => {
  expect(probe()).toContain("control no");
  expect(probe([], { control: 0 })).toContain("control yes");
});

test("the rules count as cleared only when they are read back empty", () => {
  expect(probe()).toContain("rules cleared");
  for (const rules of [
    "-A OUTPUT -d 192.0.2.7/32 -j DROP",
    "-P FORWARD DROP",
    "-N kept",
    "unread",
  ]) {
    expect(probe([], { rules })).toContain("rules kept");
  }
});
