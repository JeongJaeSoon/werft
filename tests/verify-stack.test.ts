import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
// @ts-expect-error plain .mjs in scripts/verify
import { parseRunState } from "../scripts/verify/run-state.mjs";

/**
 * The verify-werft skill's up.sh against a stand-in for docker that refuses
 * every call.
 */

const scripts = join(import.meta.dir, "..", "scripts/verify");

describe("verify-werft up.sh", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "verify-stack-"));
    await mkdir(join(dir, "bin"));
    await writeFile(
      join(dir, "bin", "docker"),
      `#!/bin/sh
echo "$*" >> "${dir}/docker-calls"
case "$*" in
  "version "*) echo "$EXECUTION_SLOT_LIMIT" >> "${dir}/slot-limits"; exit 1 ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o755 },
    );
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  async function up(env: Record<string, string> = {}) {
    const handle = Bun.spawn(["bash", join(scripts, "up.sh")], {
      env: {
        ...process.env,
        PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
        VERIFY_AP_ROOT: join(dir, "runs"),
        VERIFY_SLOT_LIMIT: "",
        VERIFY_DEMO_ACCOUNTS: "",
        VERIFY_CONSOLE_PORT: "",
        VERIFY_STATE_VARS: "",
        ...env,
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    const [exitCode, stderr] = await Promise.all([
      handle.exited,
      new Response(handle.stderr).text(),
    ]);
    return { exitCode, stderr };
  }

  const dockerCalls = async () =>
    (
      await Bun.file(join(dir, "docker-calls"))
        .text()
        .catch(() => "")
    )
      .split("\n")
      .filter(Boolean);

  const runs = async () => readdir(join(dir, "runs")).catch(() => []);

  test("up.sh refuses a slot limit that is not a positive integer without asking docker", async () => {
    for (const value of ["0", "-1", "two", "08", "10000"]) {
      const { exitCode, stderr } = await up({ VERIFY_SLOT_LIMIT: value });

      expect(exitCode).toBe(1);
      expect(stderr).toContain("VERIFY_SLOT_LIMIT must be a positive integer");
    }
    expect(await dockerCalls()).toEqual([]);
  });

  test("up.sh refuses a console port or a state variable it cannot use without asking docker", async () => {
    for (const env of [
      { VERIFY_CONSOLE_PORT: "80a" },
      { VERIFY_CONSOLE_PORT: "-1" },
      { VERIFY_CONSOLE_PORT: "0" },
      { VERIFY_CONSOLE_PORT: "080" },
      { VERIFY_CONSOLE_PORT: "65536" },
      { VERIFY_CONSOLE_PORT: "99999999999999999999" },
      { VERIFY_STATE_VARS: "lower" },
      { VERIFY_STATE_VARS: "A=B" },
      { VERIFY_STATE_VARS: "VERIFY_TEST_NEVER_SET" },
      // A value the shell and the .mjs helpers would not read alike.
      ...["two words", "it's", 'a"b', "a$b", "a\\b", "line\nline", "a;b"].map(
        (value) => ({
          VERIFY_STATE_VARS: "VERIFY_TEST_KEPT",
          VERIFY_TEST_KEPT: value,
        }),
      ),
    ]) {
      const { exitCode, stderr } = await up(env);

      expect(exitCode).toBe(1);
      expect(stderr).toContain(Object.keys(env)[0] ?? "");
      // The refusal names the variable, never what it holds.
      if ("VERIFY_TEST_KEPT" in env) {
        expect(stderr).not.toContain(env.VERIFY_TEST_KEPT);
      }
    }
    expect(await dockerCalls()).toEqual([]);
    expect(await runs()).toEqual([]);
  });

  test("up.sh limits the memory of the run's fake-messages", async () => {
    await up();
    const [id] = await runs();
    const ports = await Bun.file(
      join(dir, "runs", id ?? "", "ports.yml"),
    ).text();
    expect(Bun.YAML.parse(ports.replaceAll("!override", ""))).toMatchObject({
      services: {
        "fake-messages": { mem_limit: "512m", memswap_limit: "512m" },
      },
    });
  });

  test("up.sh publishes the API on VERIFY_CONSOLE_PORT and keeps VERIFY_STATE_VARS for the run's later steps", async () => {
    // local.sh stops at the stand-in's `docker version`; what up.sh wrote for
    // the run by then stays, because the teardown that follows fails too.
    const written = async (env: Record<string, string>) => {
      await rm(join(dir, "runs"), { force: true, recursive: true });
      await up(env);
      const [id] = await runs();
      expect(id).toBeDefined();
      return join(dir, "runs", id ?? "");
    };
    const loopbackOn3000 = async (runDir: string) =>
      (await Bun.file(join(runDir, "ports.yml")).text())
        .split("\n")
        .filter((line) => /"127\.0\.0\.1:\d*:3000"/.test(line))
        .map((line) => line.trim());

    expect(await loopbackOn3000(await written({}))).toEqual([
      '- "127.0.0.1::3000"',
      '- "127.0.0.1::3000"',
    ]);

    const values = {
      VERIFY_TEST_KEPT: "0f3a_.:/@%+=,-Z",
      VERIFY_TEST_ALSO2: "http://127.0.0.1:41234",
    };
    const kept = await written({
      VERIFY_CONSOLE_PORT: "41234",
      VERIFY_STATE_VARS: Object.keys(values).join(" "),
      ...values,
    });
    expect(await loopbackOn3000(kept)).toEqual([
      '- "127.0.0.1::3000"',
      '- "127.0.0.1:41234:3000"',
    ]);
    // Read back both ways the run's later steps read it, by readers that were
    // never given the values: sourced (lib.sh, down.sh) and parsed
    // (browser.mjs, web-user.mjs). Compose got what the shell reads and
    // `type-state` types what the parser reads, so the two must agree.
    const state = join(kept, "state.env");
    const sourced = Bun.spawnSync(
      [
        "bash",
        "-c",
        '. "$1" && export -p | grep -c "^declare -x VERIFY_TEST_" && printf "%s|%s" "$VERIFY_TEST_KEPT" "$VERIFY_TEST_ALSO2"',
        "bash",
        state,
      ],
      { env: { PATH: process.env.PATH ?? "" } },
    );
    expect(sourced.stdout.toString()).toBe(
      `2\n${values.VERIFY_TEST_KEPT}|${values.VERIFY_TEST_ALSO2}`,
    );
    const parsed = parseRunState(await Bun.file(state).text());
    expect(parsed).toMatchObject(values);
    expect(parsed.COMPOSE_PROJECT_NAME).toMatch(/^verify-ap-/);
  });

  test("up.sh hands local.sh 3 worker slots, 7 with the demo data, or VERIFY_SLOT_LIMIT, over the caller's own", async () => {
    for (const [slots, demo] of [
      ["", ""],
      ["", "1"],
      ["5", "1"],
      ["5", ""],
    ]) {
      // The stand-in refuses `docker version`: local.sh stops at its first
      // docker call, which records the limit it was given.
      const { exitCode } = await up({
        VERIFY_SLOT_LIMIT: String(slots),
        VERIFY_DEMO_ACCOUNTS: String(demo),
        EXECUTION_SLOT_LIMIT: "10",
      });
      expect(exitCode).not.toBe(0);
    }

    expect(await Bun.file(join(dir, "slot-limits")).text()).toBe(
      "3\n7\n5\n5\n",
    );
  });
});
describe("verify-werft run-urls.mjs and lib.sh's ap_urls", () => {
  const repo = join(import.meta.dir, "..");
  // Names of values the run's state carries that must never reach state.json:
  // the setup link's token, Keycloak's overlay values, the master key.
  const secretState = {
    VERIFY_SETUP_TOKEN: "[REDACTED]",
    KEYCLOAK_WERFT_CLIENT_SECRET: "[REDACTED]",
    KEYCLOAK_WERFT_USER_PASSWORD: "[REDACTED]",
    PLATFORM_SECRET_KEY: "[REDACTED]",
  };
  const knownSecretNames =
    /token|secret|password|passwd|(^|[_-])key([_-]|$)|cookie|credential/i;
  let dir: string;
  let runDir: string;

  const container = (service: string, target: number, published: number) =>
    JSON.stringify({
      Service: service,
      Publishers: [
        {
          URL: "127.0.0.1",
          TargetPort: target,
          PublishedPort: published,
          Protocol: "tcp",
        },
        { URL: "", TargetPort: 9000, PublishedPort: 0, Protocol: "tcp" },
      ],
    });
  const ps = (apiPort: number) =>
    [
      container("api", 3000, apiPort),
      container("postgres", 5432, 33001),
      container("keycloak", 8080, 33002),
      JSON.stringify({ Service: "scheduler", Publishers: null }),
    ].join("\n");

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "verify-run-urls-"));
    runDir = join(dir, "runs", "20261125-010101-1");
    await mkdir(join(dir, "bin"));
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(dir, "bin", "docker"),
      `#!/bin/sh
echo "$*" >> "${dir}/docker-calls"
echo "$COMPOSE_FILE" >> "${dir}/compose-files"
case "$*" in
  "compose --profile apps --profile fake-model ps --format json") cat "${dir}/ps" ;;
  "compose --profile apps --profile fake-model "*"restart api") ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(runDir, "state.env"),
      [
        `VERIFY_RUN=${runDir}`,
        `VERIFY_REPO=${repo}`,
        "export COMPOSE_PROJECT_NAME=verify-ap-20261125-010101-1",
        ...Object.entries(secretState).map(([k, v]) => `export ${k}=${v}`),
        "VERIFY_API=http://127.0.0.1:33154",
        "VERIFY_BUILT_FROM=abc",
        "",
      ].join("\n"),
    );
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  const env = () => ({
    ...process.env,
    PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
    VERIFY_AP_ROOT: join(dir, "runs"),
  });

  test("writes the addresses and host ports to state.json and moves VERIFY_API, holding no secret", async () => {
    await writeFile(join(dir, "ps"), ps(33172));
    const done = Bun.spawnSync(
      ["node", join(scripts, "run-urls.mjs"), "20261125-010101-1"],
      { env: env() },
    );
    expect(done.stderr.toString()).toBe("");
    expect(done.exitCode).toBe(0);

    const written = await Bun.file(join(runDir, "state.json")).text();
    const urls = JSON.parse(written);
    expect(urls).toEqual({
      project: "verify-ap-20261125-010101-1",
      web_url: "http://127.0.0.1:33172",
      api_url: "http://127.0.0.1:33172",
      ports: {
        api: { "3000": 33172 },
        postgres: { "5432": 33001 },
        keycloak: { "8080": 33002 },
      },
    });
    expect(JSON.parse(done.stdout.toString())).toEqual(urls);

    // No field is named like a secret, at any depth, and no secret value shows.
    const names: string[] = [];
    const walk = (value: unknown) => {
      if (value === null || typeof value !== "object") return;
      for (const [name, inner] of Object.entries(value)) {
        names.push(name);
        walk(inner);
      }
    };
    walk(urls);
    expect(names.filter((name) => knownSecretNames.test(name))).toEqual([]);
    for (const [name, value] of Object.entries(secretState)) {
      expect(written).not.toContain(value);
      expect(written).not.toContain(name);
    }

    const state = parseRunState(
      await Bun.file(join(runDir, "state.env")).text(),
    );
    expect(state.VERIFY_API).toBe("http://127.0.0.1:33172");
    expect(state).toMatchObject({ ...secretState, VERIFY_BUILT_FROM: "abc" });
  });

  test("reads the state as the shell does, so a path with a space reaches compose unquoted", async () => {
    await writeFile(join(dir, "ps"), ps(33180));
    // up.sh writes paths with printf %q; parseRunState keeps the backslashes.
    const quoted = "/no/such/repo\\ with\\ spaces";
    await writeFile(
      join(runDir, "state.env"),
      [
        `VERIFY_REPO=${quoted}`,
        "export COMPOSE_PROJECT_NAME=verify-ap-20261125-010101-1",
        `export COMPOSE_FILE=${quoted}/compose.yaml`,
        "VERIFY_API=http://127.0.0.1:33154",
        "",
      ].join("\n"),
    );
    const done = Bun.spawnSync(
      ["node", join(scripts, "run-urls.mjs"), runDir],
      { env: env() },
    );
    expect(done.stderr.toString()).toBe("");
    expect(done.exitCode).toBe(0);
    const urls = await Bun.file(join(runDir, "state.json")).json();
    expect(urls.api_url).toBe("http://127.0.0.1:33180");
    expect(await Bun.file(join(dir, "compose-files")).text()).toBe(
      "/no/such/repo with spaces/compose.yaml\n",
    );
  });

  test("ap_compose fails when the restart worked but the address could not be read", async () => {
    await writeFile(join(dir, "ps"), "");
    const done = Bun.spawnSync(
      [
        "bash",
        "-c",
        '. "$1/lib.sh" 20261125-010101-1 && ap_compose restart api; echo "rc=$?"',
        "bash",
        scripts,
      ],
      { env: env() },
    );
    expect(done.stdout.toString()).toBe("rc=1\n");
    expect(done.stderr.toString()).toContain("publishes no port for 3000");
  });

  test("refuses to write a field or a value named like a secret", async () => {
    // @ts-expect-error plain .mjs in scripts/verify
    const { runUrls } = await import("../scripts/verify/run-urls.mjs");
    const state = { COMPOSE_PROJECT_NAME: "verify-ap-x", ...secretState };
    expect(() =>
      runUrls(state, { api: { "3000": 1 }, "setup-token": { "1": 2 } }),
    ).toThrow("secret-named field: ports.setup-token");
    expect(() =>
      runUrls(
        { ...state, COMPOSE_PROJECT_NAME: secretState.VERIFY_SETUP_TOKEN },
        { api: { "3000": 1 } },
      ),
    ).toThrow("the value of VERIFY_SETUP_TOKEN");
    expect(() => runUrls(state, { postgres: { "5432": 1 } })).toThrow(
      "publishes no port for 3000",
    );
  });

  test("ap_compose restart refreshes state.json and $API in the same shell", async () => {
    await writeFile(join(dir, "ps"), ps(33190));
    const done = Bun.spawnSync(
      [
        "bash",
        "-c",
        '. "$1/lib.sh" 20261125-010101-1 && echo "$API" && ap_compose --parallel 2 restart api && echo "$API" && ap_urls | grep -c api_url',
        "bash",
        scripts,
      ],
      { env: env() },
    );
    expect(done.stdout.toString()).toBe(
      "http://127.0.0.1:33154\nhttp://127.0.0.1:33190\n1\n",
    );
    expect(done.exitCode).toBe(0);
    expect(done.stderr.toString()).toContain(
      "ap_compose: the API moved to http://127.0.0.1:33190",
    );
    const urls = await Bun.file(join(runDir, "state.json")).json();
    expect(urls.api_url).toBe("http://127.0.0.1:33190");
  });
});

describe("verify scripts refuse what this machine's keep list names", () => {
  const demoId = "20260101-000000-90";
  const demo = `verify-ap-${demoId}`;
  const otherId = "20261201-000000-1";
  const refusal = "is on this machine's keep list";
  let dir: string;
  let keepList: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "verify-protected-"));
    await mkdir(join(dir, "bin"));
    // exec() makes this directory the scripts' home.
    await mkdir(join(dir, ".config", "werft-verify"), { recursive: true });
    keepList = join(dir, ".config", "werft-verify", "keep");
    // The last line has no newline: it counts all the same.
    await writeFile(keepList, `# kept stacks\n\n  ${demoId}  \nkept-machine`);
    await writeFile(
      join(dir, "bin", "docker"),
      `#!/bin/sh
echo "$*" >> "${dir}/docker-calls"
`,
      { mode: 0o755 },
    );
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  async function exec(command: string[], env: Record<string, string> = {}) {
    const handle = Bun.spawn(command, {
      env: {
        ...process.env,
        PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
        // A script that got past its refusal must not reach this machine's
        // key files or start a browser.
        HOME: dir,
        CHROME: join(dir, "no-chrome"),
        VERIFY_AP_ROOT: join(dir, "runs"),
        VERIFY_STATE_VARS: "",
        ...env,
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      handle.exited,
      new Response(handle.stdout).text(),
      new Response(handle.stderr).text(),
    ]);
    const calls = (
      await Bun.file(join(dir, "docker-calls"))
        .text()
        .catch(() => "")
    )
      .split("\n")
      .filter(Boolean);
    return { exitCode, stdout, stderr, calls };
  }

  async function runNaming(id: string, project: string, installation: string) {
    const run = join(dir, "runs", id);
    await mkdir(join(run, "evidence"), { recursive: true });
    await writeFile(join(run, "ports.yml"), "services: {}\n");
    await writeFile(
      join(run, "state.env"),
      [
        `VERIFY_RUN=${run}`,
        `VERIFY_REPO=${dir}`,
        `export COMPOSE_PROJECT_NAME=${project}`,
        `export EXECUTION_INSTALLATION_ID=${installation}`,
        "VERIFY_API=http://127.0.0.1:1",
        "",
      ].join("\n"),
    );
    return run;
  }

  // Every way a run can point at one: the argument, with or without a state
  // file, and another run whose state names it as project or installation.
  async function protectedTargets() {
    const own = `verify-ap-${otherId}`;
    return [
      demo,
      demoId,
      join(dir, "no-state", demoId),
      "kept-machine",
      await runNaming(demoId, demo, demo),
      await runNaming("20261201-000000-2", demo, own),
      await runNaming("20261201-000000-3", own, demo),
      await runNaming("20261201-000000-4", "kept-machine", "kept-machine"),
      // Quoting the file's text does not hide what a shell reads from it.
      await runNaming(
        "20261201-000000-5",
        "verify-ap-20260101-000000-'90'",
        own,
      ),
    ];
  }

  test.each([
    { script: "down.sh", before: [], after: [] },
    { script: "rm-volumes.sh", before: [], after: [] },
    { script: "rm-volumes.sh", before: ["--dry-run"], after: [] },
    { script: "doctor.sh", before: [], after: [] },
    { script: "keycloak-login.sh", before: [], after: [] },
    { script: "keycloak-pkce.sh", before: [], after: ["provider"] },
  ])(
    "$script $before asks docker nothing",
    async ({ script, before, after }) => {
      for (const target of await protectedTargets()) {
        const { exitCode, stderr, calls } = await exec([
          "bash",
          join(scripts, script),
          ...before,
          target,
          ...after,
        ]);

        expect(exitCode).not.toBe(0);
        expect(stderr).toContain(refusal);
        expect(calls).toEqual([]);
      }
    },
  );

  test("lib.sh defines no helper and leaves none of the run in the shell", async () => {
    for (const target of await protectedTargets()) {
      const { stdout, stderr, calls } = await exec([
        "bash",
        "-c",
        `. "$1/lib.sh" "$2"; echo "$? \${COMPOSE_PROJECT_NAME:-unset} \${EXECUTION_INSTALLATION_ID:-unset} $(type -t ap_compose || echo undefined)"`,
        "bash",
        scripts,
        target,
      ]);

      expect(stdout).toBe("1 unset unset undefined\n");
      expect(stderr).toContain(refusal);
      expect(calls).toEqual([]);
    }
  });

  test.each([
    ["web-user.mjs", "bootstrap", "owner"],
    ["browser.mjs", "start"],
    ["browser.mjs", "stop"],
    ["run-urls.mjs"],
  ])("%s %s refuses a run whose state names one", async (script, ...args) => {
    for (const [project, installation] of [
      [demo, demo],
      [`verify-ap-${otherId}`, demo],
      ["kept-machine", "kept-machine"],
    ] as const) {
      const run = await runNaming(otherId, project, installation);
      const { exitCode, stderr, calls } = await exec([
        "node",
        join(scripts, script),
        run,
        ...args.filter((arg) => typeof arg === "string"),
      ]);

      expect(exitCode).not.toBe(0);
      expect(stderr).toContain(refusal);
      expect(calls).toEqual([]);
      expect((await readdir(run)).sort()).toEqual([
        "evidence",
        "ports.yml",
        "state.env",
      ]);
    }
  });

  test("up.sh takes neither name as an argument", async () => {
    for (const arg of [demo, demoId, "kept-machine"]) {
      const { exitCode, stderr, calls } = await exec([
        "bash",
        join(scripts, "up.sh"),
        arg,
      ]);

      expect(exitCode).toBe(1);
      expect(stderr).toContain(refusal);
      expect(calls).toEqual([]);
    }
  });

  test("up.sh does not let VERIFY_STATE_VARS point the run at another stack", async () => {
    for (const name of [
      "COMPOSE_PROJECT_NAME",
      "COMPOSE_FILE",
      "EXECUTION_INSTALLATION_ID",
    ]) {
      const { exitCode, stderr, calls } = await exec(
        ["bash", join(scripts, "up.sh")],
        { VERIFY_STATE_VARS: name, [name]: demo },
      );

      expect(exitCode).toBe(1);
      expect(stderr).toContain(`VERIFY_STATE_VARS cannot set ${name}`);
      expect(calls).toEqual([]);
      expect(await Bun.file(join(dir, "runs")).exists()).toBe(false);
      expect((await readdir(dir)).sort()).toEqual([".config", "bin"]);
    }
  });

  test("teardown_guard refuses the demo even when run id, project and installation agree", async () => {
    const guard = (id: string) =>
      exec([
        "bash",
        "-c",
        '. "$1/teardown-lib.sh" && teardown_guard "$2" "verify-ap-$2" "verify-ap-$2"',
        "bash",
        scripts,
        id,
      ]);

    expect((await guard(otherId)).exitCode).toBe(0);
    expect((await guard(demoId)).exitCode).toBe(1);
  });

  // Whether the shell scripts and the .mjs helpers each let a run through.
  const passes = async (id: string) => {
    const shells = ["bash", ...(Bun.which("zsh") ? ["zsh"] : [])];
    const commands = [
      ...shells.map((shell) => [
        shell,
        "-c",
        '. "$1/protected.sh" && ! verify_protected "$2"',
        shell,
        scripts,
        id,
      ]),
      [
        "node",
        "--input-type=module",
        "-e",
        "const [dir, id] = process.argv.slice(1); (await import(dir + '/run-state.mjs')).refuseProtected({ COMPOSE_PROJECT_NAME: id })",
        scripts,
        id,
      ],
    ];
    const answers = await Promise.all(
      commands.map(async (command) => (await exec(command)).exitCode === 0),
    );
    // They read one list and must agree.
    expect(new Set(answers).size).toBe(1);
    return answers[0];
  };
  const folder = () => dirname(keepList);

  test.each([
    ["no list", () => rm(keepList)],
    ["no folder", () => rm(folder(), { recursive: true })],
  ])("with %s nothing is protected", async (_, remove) => {
    expect(await passes(otherId)).toBe(true);
    expect(await passes(demoId)).toBe(false);
    await remove();
    expect(await passes(demoId)).toBe(true);
  });

  test.each([
    [
      "a folder in the list's place",
      async () => {
        await rm(keepList);
        await mkdir(keepList);
      },
    ],
    [
      "a list linked to nothing",
      async () => {
        await rm(keepList);
        await symlink(join(dir, "gone"), keepList);
      },
    ],
    [
      "a folder linked to nothing",
      async () => {
        await rm(folder(), { recursive: true });
        await symlink(join(dir, "gone"), folder());
      },
    ],
    [
      "a file in the folder's place",
      async () => {
        await rm(folder(), { recursive: true });
        await writeFile(folder(), "");
      },
    ],
  ])("%s protects every run", async (_, breakIt) => {
    await breakIt();
    expect(await passes(otherId)).toBe(false);
  });

  // Root enters and reads anything.
  test.skipIf(process.getuid?.() === 0)(
    "a folder that cannot be entered, or a list that cannot be read, protects every run",
    async () => {
      for (const path of [keepList, folder(), dirname(folder())]) {
        await chmod(path, 0o000);
        try {
          expect(await passes(otherId)).toBe(false);
        } finally {
          await chmod(path, 0o700);
        }
      }
    },
  );

  test("a list with CRLF line ends names the same stacks", async () => {
    await writeFile(
      keepList,
      `# kept stacks\r\n\r\n${demoId} \r\nkept-machine`,
    );
    expect(await passes(demo)).toBe(false);
    expect(await passes("kept-machine")).toBe(false);
    expect(await passes(otherId)).toBe(true);
  });

  test.each(["down.sh", "rm-volumes.sh"])(
    "%s says when this machine has no keep list",
    async (script) => {
      const note = "this machine has no keep list";
      const own = `verify-ap-${otherId}`;
      const run = await runNaming(otherId, own, own);
      const command = ["bash", join(scripts, script), run];
      expect((await exec(command)).stderr).not.toContain(note);
      await rm(keepList);
      expect((await exec(command)).stderr).toContain(note);
    },
  );

  test("run-urls.mjs judges the state a shell reads, whatever its quoting", async () => {
    const run = await runNaming(
      otherId,
      "verify-ap-20260101-000000-'90'",
      `verify-ap-${otherId}`,
    );
    const { exitCode, stderr, calls } = await exec([
      "node",
      join(scripts, "run-urls.mjs"),
      run,
    ]);

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain(refusal);
    expect(calls).toEqual([]);
  });

  test("ap_compose in an ordinary run takes neither name", async () => {
    const own = `verify-ap-${otherId}`;
    const run = await runNaming(otherId, own, own);
    const compose = (...args: string[]) =>
      exec([
        "bash",
        "-c",
        '. "$1/lib.sh" "$2" && shift 2 && ap_compose "$@"',
        "bash",
        scripts,
        run,
        ...args,
      ]);

    for (const name of [demo, "kept-machine"]) {
      const { exitCode, stderr, calls } = await compose(
        "-p",
        name,
        "down",
        "--volumes",
      );
      expect(exitCode).toBe(1);
      expect(stderr).toContain(refusal);
      expect(calls).toEqual([]);
    }
    expect((await compose("ps")).calls).toEqual([
      "compose --profile apps --profile fake-model ps",
    ]);
  });

  test("lib.sh keeps the caller's variables", async () => {
    const own = `verify-ap-${otherId}`;
    const run = await runNaming(otherId, own, own);
    const { exitCode, stdout, stderr } = await exec([
      "bash",
      "-c",
      '. "$1/lib.sh" "$2" && word=before && ap_compose ps && echo "$word"',
      "bash",
      scripts,
      run,
    ]);

    expect(exitCode).toBe(0);
    expect(stdout).toBe("before\n");
    expect(stderr).not.toContain(refusal);
  });

  // Every lib.sh helper that reaches Docker, against what the shell exports
  // after sourcing.
  test.each(["ap_compose stop api", "ap_store_keys"])(
    "%s does not follow a name exported after sourcing",
    async (helper) => {
      const own = `verify-ap-${otherId}`;
      const run = await runNaming(otherId, own, own);
      await writeFile(join(run, "cookie.owner"), "cookie");
      for (const exported of [
        `COMPOSE_PROJECT_NAME=${demo}`,
        `EXECUTION_INSTALLATION_ID=${demo}`,
        "DOCKER_CONTEXT=kept-machine",
      ]) {
        const { exitCode, stderr, calls } = await exec([
          "bash",
          "-c",
          `. "$1/lib.sh" "$2" && export "$3" && ${helper}`,
          "bash",
          scripts,
          run,
          exported,
        ]);

        expect(exitCode).toBe(1);
        expect(stderr).toContain(refusal);
        expect(calls).toEqual([]);
      }
    },
  );

  test.each(["DOCKER_CONTEXT", "DOCKER_HOST"])(
    "a %s saved in the run's state is refused too",
    async (variable) => {
      const own = `verify-ap-${otherId}`;
      const run = await runNaming(otherId, own, own);
      await appendFile(
        join(run, "state.env"),
        `export ${variable}=kept-machine\n`,
      );
      for (const command of [
        ["bash", join(scripts, "down.sh"), run],
        ["bash", join(scripts, "rm-volumes.sh"), run],
        ["node", join(scripts, "web-user.mjs"), run, "bootstrap", "owner"],
        ["node", join(scripts, "run-urls.mjs"), run],
      ]) {
        const { exitCode, stderr, calls } = await exec(command);
        expect(exitCode).not.toBe(0);
        expect(stderr).toContain(refusal);
        expect(calls).toEqual([]);
      }
    },
  );

  test.each(["DOCKER_CONTEXT", "DOCKER_HOST"])(
    "no script runs against a %s that names one",
    async (variable) => {
      const own = `verify-ap-${otherId}`;
      const run = await runNaming(otherId, own, own);
      for (const command of [
        ["bash", join(scripts, "up.sh")],
        ["bash", join(scripts, "down.sh"), run],
        ["bash", join(scripts, "rm-volumes.sh"), run],
        ["node", join(scripts, "web-user.mjs"), run, "bootstrap", "owner"],
        ["node", join(scripts, "run-urls.mjs"), run],
      ]) {
        const { exitCode, stderr, calls } = await exec(command, {
          [variable]: "kept-machine",
        });
        expect(exitCode).not.toBe(0);
        expect(stderr).toContain(refusal);
        expect(calls).toEqual([]);
      }
    },
  );

  test("the run list asks docker nothing about the demo", async () => {
    await runNaming(demoId, demo, demo);
    await runNaming(otherId, `verify-ap-${otherId}`, `verify-ap-${otherId}`);
    const { exitCode, stderr, calls } = await exec([
      "bash",
      join(scripts, "down.sh"),
    ]);

    expect(exitCode).toBe(2);
    expect(stderr).toContain(otherId);
    expect(stderr).not.toContain(demoId);
    expect(calls.some((call) => call.includes(otherId))).toBe(true);
    expect(calls.filter((call) => call.includes(demoId))).toEqual([]);
  });

  test("browser.mjs stop still answers for a run whose state file is gone", async () => {
    const run = join(dir, "runs", otherId);
    await mkdir(run, { recursive: true });
    const { exitCode, stdout } = await exec([
      "node",
      join(scripts, "browser.mjs"),
      run,
      "stop",
    ]);

    expect(exitCode).toBe(0);
    expect(stdout).toContain("no browser recorded for this run");
  });

  test("browser.mjs stop refuses a protected run whose state file is gone", async () => {
    for (const name of [demoId, "kept-machine"]) {
      const run = join(dir, "runs", name);
      await mkdir(join(run, "browser", "profile"), { recursive: true });
      const { exitCode, stderr } = await exec([
        "node",
        join(scripts, "browser.mjs"),
        run,
        "stop",
      ]);

      expect(exitCode).not.toBe(0);
      expect(stderr).toContain(refusal);
      expect(await readdir(join(run, "browser"))).toEqual(["profile"]);
    }
  });
});

describe("wait_scheduler_pass, after a stack saves its execution settings", () => {
  // A stand-in for the exec into the scheduler: each read answers the next
  // pass count in ANSWERS (the last one again once they run out). The reads
  // are counted in a file, since each runs in a command substitution.
  const wait = async (answers: string) => {
    const dir = await mkdtemp(join(tmpdir(), "scheduler-pass-"));
    try {
      const done = Bun.spawnSync(
        [
          "bash",
          "-c",
          `. "$1"
sleep() { :; }
status() {
  echo read >>"$READS"
  set -- $ANSWERS
  local i
  i=$(wc -l <"$READS")
  [ "$i" -le "$#" ] || i=$#
  printf '{"passes":%s}\\n' "\${!i}"
}
wait_scheduler_pass status
echo "exit=$? reads=$(wc -l <"$READS" | tr -d ' ')"`,
          "bash",
          join(import.meta.dir, "..", "scripts/lib/scheduler-pass.sh"),
        ],
        {
          env: {
            PATH: process.env.PATH ?? "",
            ANSWERS: answers,
            READS: join(dir, "reads"),
          },
        },
      );
      return done.stdout.toString().trim();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  test("returns once a pass begun after the call has finished, not the one running at it", async () => {
    // 5 at the call: pass 6 may have begun before the save, pass 7 did not.
    expect(await wait("5 5 6 6 7 8")).toBe("exit=0 reads=5");
  });

  test("fails when the scheduler finishes no such pass", async () => {
    expect(await wait("5 6")).toBe("exit=1 reads=201");
  });
});
