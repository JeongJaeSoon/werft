import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * scripts/local.sh against stand-ins for docker and curl: the
 * ports it checks, the /readyz it waits on and the worker label `down`
 * deletes all come from the stack compose renders, whatever
 * COMPOSE_PROJECT_NAME, COMPOSE_FILE or EXECUTION_INSTALLATION_ID made it.
 * tests/images.test.ts holds the real render to the fields read here.
 */

const script = join(import.meta.dir, "..", "scripts/local.sh");
const demoKeyProgram = join(import.meta.dir, "..", "scripts/local-demo-key.ts");

const rendered = (
  id: string | undefined,
  ports: string[] = [],
  volumeNamespace?: string,
) =>
  JSON.stringify({
    services: {
      api: {
        ports: ports.map((published) => ({
          host_ip: "127.0.0.1",
          published,
          target: 3000,
        })),
      },
      scheduler: {
        environment: {
          ...(id === undefined ? {} : { EXECUTION_INSTALLATION_ID: id }),
          ...(volumeNamespace === undefined
            ? {}
            : { EXECUTION_VOLUME_LABEL_NAMESPACE: volumeNamespace }),
        },
      },
    },
  });

// docker inspect's NetworkSettings.Ports for an api bound as given.
const ports = (...hostIps: string[]) =>
  JSON.stringify({
    "3000/tcp": hostIps.map((HostIp, i) => ({
      HostIp,
      HostPort: String(43123 + i),
    })),
  });
const loopbackPorts = ports("127.0.0.1");

describe("scripts/local.sh", () => {
  let dir: string;
  let config: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "local-sh-"));
    config = join(dir, "config.json");
    await mkdir(join(dir, "bin"));
    await writeFile(
      join(dir, "bin", "docker"),
      `#!/bin/sh
# The first line alone: the demo owner's login is a multi-line bun -e.
printf '%s\\n' "$*" | head -n 1 >> "${dir}/docker-calls"
# Whether the master key reached docker, and how long: never the value.
echo "\${PLATFORM_SECRET_KEY-unset}" | awk '{ print ($0 == "unset" ? $0 : length($0)) }' >> "${dir}/key-env"
t=unset; [ -z "\${EGRESS_AUTHORIZER_TOKEN+x}" ] || t=\${#EGRESS_AUTHORIZER_TOKEN}
p=unset; [ -z "\${POSTGRES_APP_PASSWORD+x}" ] || p=\${#POSTGRES_APP_PASSWORD}
echo "$t $p" >> "${dir}/stack-secrets-env"
echo "\${INSTALLATION_PROFILE-unset}" >> "${dir}/profile-env"
case "$*" in
  *" exec -T fake-git bun -e "*) echo "__Host-werft_session=stub-cookie" ;;
  *" exec -T -e DEMO_KEY_SCOPES="*" fake-git bun -e "*)
    { echo "cookie=$(cat)"; for a; do case "$a" in DEMO_KEY_SCOPES=*) echo "$a" ;; esac; done; } > "${dir}/demo-key"
    for a; do last=$a; done; printf '%s' "$last" > "${dir}/demo-key-program"
    echo "csp_stub-secret" ;;
  *" exec -T -e LOCAL_EXECUTION_SETTINGS="*" fake-git bun -e "*)
    { echo "cookie=$(cat)"; for a; do case "$a" in LOCAL_EXECUTION_SETTINGS=*) echo "$a" ;; esac; done; } > "${dir}/settings"
    exit "\${STUB_SETTINGS_EXIT:-0}" ;;
  *" logs -f --no-log-prefix"*) printf '%s\\n' "$STUB_LOGS" ;;
  *" ps -aq migrate") echo "$STUB_MIGRATE_ID" ;;
  "inspect --format {{json .}} migrate-id") cat "${dir}/migrate.json" ;;
  *" exec -T -e SEED_COOKIE fake-git bun run packages/testkit/src/seed-credentials-main.ts")
    { echo "cookie=\${SEED_COOKIE:+present}"; cat; } > "${dir}/seed"
    exit "\${STUB_KEYS_EXIT:-0}" ;;
  "version --format"*) echo 28.1.0 ;;
  "compose version --short") echo 2.39.1 ;;
  *" config --format json")
    n=$(( $(cat "${dir}/config-count" 2>/dev/null || echo 0) + 1 ))
    echo "$n" > "${dir}/config-count"
    [ "$n" != "\${STUB_CONFIG_FAIL_AT:-0}" ] || exit 1
    jq --arg n "\${COMPOSE_PROJECT_NAME:-\${STUB_PROJECT:-werft}}" '. + {name: $n}' "${config}" ;;
  *" port api 3000") [ -z "$STUB_API" ] || echo "$STUB_API" ;;
  *" ps --format "*) echo "$STUB_OURS" ;;
  *" ps -aq egress-proxy")
    [ -z "$STUB_PROXY" ] || echo "$STUB_PROXY"
    exit "\${STUB_PROXY_EXIT:-0}" ;;
  *" ps -q api") echo "$STUB_API_ID" ;;
  "inspect --format {{json .NetworkSettings.Ports}} "*) echo "$STUB_PORTS" ;;
  "inspect --format "*) echo "$STUB_STARTED_ID" ;;
  *" down -v --remove-orphans") exit "\${STUB_DOWN_EXIT:-0}" ;;
  "ps -aq --filter label="*) echo "$STUB_WORKERS" ;;
  "network ls -q --filter label="*) echo "$STUB_NETWORKS" ;;
  "volume ls -q --filter label="*) echo "$STUB_VOLUMES" ;;
  "volume ls -q --filter name="*) echo "$STUB_PG_VOLUME"; exit "\${STUB_VOLUME_LS_EXIT:-0}" ;;
  "context inspect --format "*) echo "$STUB_CONTEXT" ;;
  *" exec -T -e DEMO_ACCOUNTS=local api bun run apps/control-host/src/cli/demo-data.ts") exit "\${STUB_DATA_EXIT:-0}" ;;
  *" exec -T -e DEMO_ACCOUNTS=local api "*) exit "\${STUB_SEED_EXIT:-0}" ;;
esac
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(dir, "bin", "curl"),
      `#!/bin/sh
for a; do url=$a; done
echo "$url" >> "${dir}/curl-calls"
echo '{"status":"ready"}'
`,
      { mode: 0o755 },
    );
    await imported("fake-model");
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  // The migrate container as docker inspect shows it, having imported the
  // fixture named.
  const imported = (fixture: string) =>
    writeFile(
      join(dir, "migrate.json"),
      JSON.stringify({
        Config: { Env: [`SETTINGS_DOCUMENT=/settings/${fixture}.json`] },
        Mounts: [
          {
            Source: join(import.meta.dir, "fixtures/settings"),
            Destination: "/settings",
          },
        ],
      }),
    );

  const defined = (env: Record<string, string | undefined>) =>
    Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );

  async function run(
    args: string[],
    // undefined unsets a variable, the shell's included.
    env: Record<string, string | undefined> = {},
    stdin?: string,
    bashFlags: string[] = [],
  ) {
    const handle = Bun.spawn(["bash", ...bashFlags, script, ...args], {
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
      env: defined({
        ...process.env,
        PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
        COMPOSE_FILE: "",
        ANTHROPIC_API_KEY: "",
        AGENT_PLATFORM_DOTENV: join(dir, "no.env"),
        AGENT_PLATFORM_STATE_DIR: join(dir, "state"),
        STUB_MIGRATE_ID: "migrate-id",
        STUB_API: "",
        STUB_OURS: "",
        STUB_PROXY: "",
        STUB_STARTED_ID: "",
        STUB_CONTEXT: "unix:///var/run/docker.sock",
        STUB_API_ID: "api-id",
        STUB_PORTS: loopbackPorts,
        STUB_WORKERS: "",
        STUB_NETWORKS: "",
        STUB_VOLUMES: "",
        STUB_PG_VOLUME: "",
        LOCAL_DEMO_ACCOUNTS: "",
        EGRESS_AUTHORIZER_TOKEN: undefined,
        POSTGRES_APP_PASSWORD: undefined,
        ...env,
      }),
      stderr: "pipe",
      stdout: "pipe",
    });
    const [exitCode, stderr, stdout] = await Promise.all([
      handle.exited,
      new Response(handle.stderr).text(),
      new Response(handle.stdout).text(),
    ]);
    return { exitCode, stderr, stdout };
  }

  const calls = async (name: string) =>
    (await readFile(join(dir, name), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean);

  // status, down and key take no mode, so they see a --fake-model stack too.
  const noMode = "compose --profile apps --profile fake-model";
  const realUp =
    "compose --profile apps -f compose.yaml -f infra/compose.real-model.yml up -d --build";
  const key = { ANTHROPIC_API_KEY: "sk-test" };

  const deletions = (id: string) => [
    `${noMode} down -v --remove-orphans`,
    `ps -aq --filter label=werft.installation=${id}`,
    `network ls -q --filter label=werft.installation=${id}`,
    `volume ls -q --filter label=werft.installation=${id}`,
  ];

  test("parses as bash", () => {
    expect(Bun.spawnSync(["bash", "-n", script]).exitCode).toBe(0);
  });

  test("down deletes the workers of the id the running stack was started with", async () => {
    await writeFile(config, rendered("local"));
    const result = await run(["down"], {
      STUB_PROXY: "proxy-id",
      STUB_STARTED_ID: "ap434local",
    });
    expect(result.exitCode).toBe(0);
    expect(await calls("docker-calls")).toEqual([
      `${noMode} ps -aq egress-proxy`,
      'inspect --format {{index .Config.Labels "werft.egress-proxy"}} proxy-id',
      `${noMode} config --format json`,
      ...deletions("ap434local"),
    ]);
  });

  test.each(["local", "ap434local"])(
    "with no container left, down deletes the workers of the id compose renders: %p",
    async (id) => {
      await writeFile(config, rendered(id));
      const result = await run(["down"]);
      expect(result.exitCode).toBe(0);
      expect(await calls("docker-calls")).toEqual([
        `${noMode} ps -aq egress-proxy`,
        `${noMode} config --format json`,
        `${noMode} config --format json`,
        ...deletions(id),
      ]);
    },
  );

  test("down finds the workspace volumes by the scheduler's rendered volume label prefix, not the shell's, and the workers by the fixed one", async () => {
    await writeFile(config, rendered("local", [], "other-ns"));
    const result = await run(["down"]);
    expect(result.exitCode).toBe(0);
    expect(await calls("docker-calls")).toEqual([
      `${noMode} ps -aq egress-proxy`,
      `${noMode} config --format json`,
      `${noMode} config --format json`,
      ...deletions("local").slice(0, 3),
      "volume ls -q --filter label=other-ns.installation=local",
    ]);
  });

  test("down --keep-volumes deletes the workers and their networks, and no volume", async () => {
    await writeFile(config, rendered("local"));
    const workers = {
      STUB_PROXY: "proxy-id",
      STUB_STARTED_ID: "ap434local",
      STUB_WORKERS: "worker-1\nworker-2",
      STUB_NETWORKS: "net-1\nnet-2",
      STUB_VOLUMES: "ws-1",
    };

    const kept = await run(["down", "--keep-volumes"], workers);
    expect(kept.exitCode).toBe(0);
    expect(kept.stderr).toContain("volumes and checkpoint objects kept");
    expect(kept.stderr).not.toContain("checkpoint objects lost");
    expect(await calls("docker-calls")).toEqual([
      `${noMode} ps -aq egress-proxy`,
      'inspect --format {{index .Config.Labels "werft.egress-proxy"}} proxy-id',
      `${noMode} down --remove-orphans`,
      "ps -aq --filter label=werft.installation=ap434local",
      "rm -f worker-1 worker-2",
      "network ls -q --filter label=werft.installation=ap434local",
      "network rm net-1 net-2",
    ]);

    // Plain down still deletes the volumes too.
    await rm(join(dir, "docker-calls"));
    expect((await run(["down"], workers)).exitCode).toBe(0);
    expect(await calls("docker-calls")).toContain("volume rm ws-1");
  });

  test("demo-key makes the demo owner's personal key through the key route: the owner's cookie on stdin alone, the key on stdout", async () => {
    const result = await run([
      "demo-key",
      "--scopes",
      "sessions:read,sessions:write",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("csp_stub-secret\n");
    expect(await readFile(join(dir, "demo-key"), "utf8")).toBe(
      "cookie=__Host-werft_session=stub-cookie\nDEMO_KEY_SCOPES=sessions:read,sessions:write\n",
    );
    // What runs in fake-git is the file the describe below runs.
    expect(await readFile(join(dir, "demo-key-program"), "utf8")).toBe(
      (await readFile(demoKeyProgram, "utf8")).trimEnd(),
    );
    const docker = (await calls("docker-calls")).join("\n");
    expect(docker).not.toContain("stub-cookie");
  });

  test("demo-key takes --scopes and nothing else, without calling docker", async () => {
    for (const args of [
      ["demo-key"],
      ["demo-key", "--personal", "x"],
      ["demo-key", "--scopes", "sessions:read", "--personal", "x"],
      ["demo-key", "--scopes", "sessions:read", "--expires-in-days", "3"],
    ]) {
      const result = await run(args);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain(
        "usage: scripts/local.sh demo-key --scopes",
      );
    }
    expect(await calls("docker-calls")).toEqual([]);
  });

  test("the usage lists every subcommand the header comment documents", async () => {
    const header = await readFile(script, "utf8");
    const documented = [
      ...header.matchAll(/^# {3}scripts\/local\.sh (\S+)/gm),
    ].map((match) => match[1]);
    expect(documented.length).toBeGreaterThan(10);
    const result = await run(["no-such-command"]);
    expect(result.exitCode).toBe(2);
    for (const name of new Set(documented)) {
      expect(result.stderr, name).toContain(`scripts/local.sh ${name}`);
    }
    // The usage ends with the command list, not the notes after it.
    expect(result.stderr).not.toContain("The local S3 server");
    expect(await calls("docker-calls")).toEqual([]);
  });

  test("logs follows the named services without a line prefix and shows each JSON line on its own lines, other lines as they are", async () => {
    const lines = [
      JSON.stringify({
        timestamp: "2026-12-15T00:00:01.000Z",
        level: "warn",
        service: "werft-api",
        message: "x",
        fields: { n: 1 },
      }),
      "postgres ready",
    ];
    const result = await run(["logs", "api", "scheduler"], {
      STUB_LOGS: lines.join("\n"),
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(
      '00:00:01.000 WARN werft-api x\n    {"n":1}\npostgres ready\n',
    );
    expect(await calls("docker-calls")).toEqual([
      `${noMode} logs -f --no-log-prefix api scheduler`,
    ]);
  });

  describe("scripts/local-logs.jq", () => {
    const view = async (...input: string[]) => {
      const handle = Bun.spawn(
        [
          "jq",
          "-Rr",
          "-f",
          join(import.meta.dir, "..", "scripts/local-logs.jq"),
        ],
        { stdin: new Blob([`${input.join("\n")}\n`]), stdout: "pipe" },
      );
      return new Response(handle.stdout).text();
    };
    const line = (record: Record<string, unknown>) =>
      JSON.stringify({
        timestamp: "2026-12-15T00:00:02.500Z",
        level: "info",
        ...record,
      });

    test("a record is its time, level, service, event, message and identity, then its error and fields", async () => {
      expect(
        await view(
          line({
            level: "error",
            service: "werft-worker",
            event: "turn_failed",
            message: "boom",
            request_id: "r1",
            session_id: "s1",
            turn_id: "7",
            error: { kind: "TypeError", message: "bad" },
            fields: { n: 1 },
          }),
        ),
      ).toBe(
        '00:00:02.500 ERROR werft-worker [turn_failed] boom  (s1 7 r1)\n    TypeError: bad\n    {"n":1}\n',
      );
    });

    test("a record with no fields, event, identity or service stays on one line", async () => {
      expect(await view(line({ message: "ready" }))).toBe(
        "00:00:02.500 INFO - ready\n",
      );
    });

    test("a line that is not a log record passes through as it is, in order", async () => {
      const masked = line({ message: "password=[REDACTED]" });
      expect(
        await view(
          "postgres ready",
          "password=[REDACTED]",
          "123",
          "null",
          "[1]",
          '{"message":"no level"}',
          masked,
        ),
      ).toBe(
        'postgres ready\npassword=[REDACTED]\n123\nnull\n[1]\n{"message":"no level"}\n00:00:02.500 INFO - password=[REDACTED]\n',
      );
    });
    test("control characters in a record's text show as \\u escapes, never as raw bytes", async () => {
      const out = await view(
        line({
          service: "svc\u001b[2J",
          event: "ev\u0007",
          message: "\u001b[31mred\u001b[0m\nnext\u007f\u0085",
          request_id: "r\u001b",
          error: { kind: "K\u001b", message: "e\u009b" },
          fields: { a: "\u001b[1m", "k\u0085": "v\u007f" },
        }),
      );
      expect(out).toBe(
        '00:00:02.500 INFO svc\\u001b[2J [ev\\u0007] \\u001b[31mred\\u001b[0m\\u000anext\\u007f\\u0085  (r\\u001b)\n    K\\u001b: e\\u009b\n    {"a":"\\u001b[1m","k\\u0085":"v\\u007f"}\n',
      );
      const raw = [...out].filter((ch) => {
        const code = ch.codePointAt(0) ?? 0;
        return ch !== "\n" && (code < 0x20 || (code >= 0x7f && code <= 0x9f));
      });
      expect(raw).toEqual([]);
    });

    test("an escape inside fields shows as text and leaves no ESC byte", async () => {
      const out = await view(
        line({ message: "x", fields: { note: "\u001b[31mred" } }),
      );
      expect(out).toBe(
        '00:00:02.500 INFO - x\n    {"note":"\\u001b[31mred"}\n',
      );
      expect(out.includes("\u001b")).toBe(false);
    });
  });

  test("down refuses any other argument without calling docker", async () => {
    const result = await run(["down", "-v"]);
    expect(result.exitCode).toBe(2);
    expect(await calls("docker-calls")).toEqual([]);
  });

  test("down deletes nothing when it cannot tell the installation", async () => {
    for (const [text, env] of [
      [undefined, {}],
      [rendered(undefined), {}],
      [rendered("local"), { STUB_PROXY: "proxy-id" }],
      // Not "no container left": the render may name another installation.
      [rendered("local"), { STUB_PROXY_EXIT: "1" }],
    ] as const) {
      await rm(config, { force: true });
      if (text !== undefined) await writeFile(config, text);
      for (const mode of [[], ["--keep-volumes"]]) {
        const result = await run(["down", ...mode], env);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(
          "cannot tell the stack's EXECUTION_INSTALLATION_ID; nothing was deleted",
        );
      }
    }
    expect(
      (await calls("docker-calls")).filter((call) =>
        / (down|rm|ls) /.test(call),
      ),
    ).toEqual([]);
  });

  test("reset stops when down fails", async () => {
    await writeFile(config, rendered("local"));
    const result = await run(["reset"], {
      ...key,
      STUB_API: "127.0.0.1:43123",
      STUB_DOWN_EXIT: "1",
    });
    expect(result.exitCode).not.toBe(0);
    const docker = await calls("docker-calls");
    expect(docker).toContain(`${noMode} down -v --remove-orphans`);
    expect(docker).not.toContain(realUp);
    expect(result.stderr).not.toContain("local.sh: deleted");
  });

  test.each([
    { given: [], passed: "" },
    { given: ["--bucket", "sessions"], passed: " --bucket sessions" },
  ])(
    "forget-lost-checkpoints runs its CLI in a one-off api container, with the bucket named as $given, and deletes nothing",
    async ({ given, passed }) => {
      await writeFile(config, rendered("local"));
      const result = await run(["forget-lost-checkpoints", ...given]);
      expect(result.exitCode).toBe(0);
      expect(await calls("docker-calls")).toEqual([
        `${noMode} config --format json`,
        `${noMode} run --rm -T --build api bun run apps/control-host/src/cli/forget-lost-checkpoints.ts${passed}`,
      ]);
      // Its `run` starts migrate and the api: on the project's kept values,
      // not compose.core.yml's public fallbacks.
      expect((await calls("stack-secrets-env")).at(-1)).toBe("48 32");
    },
  );

  test("up and status read /readyz where compose publishes the api", async () => {
    await writeFile(config, rendered("local"));
    const up = await run(["up"], { ...key, STUB_API: "127.0.0.1:43123" });
    expect(up).toMatchObject({ exitCode: 0, stdout: '{"status":"ready"}\n' });
    const status = await run(["status"], { STUB_API: "0.0.0.0:43124" });
    expect(status.stdout).toContain('readyz: {"status":"ready"}');
    expect(await calls("curl-calls")).toEqual([
      "http://127.0.0.1:43123/readyz",
      "http://127.0.0.1:43124/readyz",
    ]);

    const stopped = await run(["status"]);
    expect(stopped.stdout).toContain("readyz: \n");
    expect(await calls("curl-calls")).toHaveLength(2);
  });

  test.each([
    [[], key, "infra/compose.real-model.yml"],
    [["--fake-model"], {}, "infra/compose.fake-model.yml"],
  ] as const)(
    "up %p puts its overlay on top of COMPOSE_FILE's files",
    async (mode, env, overlay) => {
      await writeFile(config, rendered("local"));
      const result = await run(["up", ...mode], {
        ...env,
        COMPOSE_FILE: "compose.yaml:ports.yml",
        STUB_API: "127.0.0.1:43123",
      });
      expect(result.exitCode).toBe(0);
      expect(await calls("docker-calls")).toContain(
        `compose --profile apps -f compose.yaml -f ports.yml -f ${overlay} up -d --build`,
      );
    },
  );

  const seed = (prefix: string) =>
    `${prefix} exec -T -e DEMO_ACCOUNTS=local api bun run apps/control-host/src/cli/demo-accounts.ts`;
  const data = (prefix: string) =>
    `${prefix} exec -T -e DEMO_ACCOUNTS=local api bun run apps/control-host/src/cli/demo-data.ts`;
  const fakeUp =
    "compose --profile apps -f compose.yaml -f infra/compose.fake-model.yml";
  const storeKeys = (prefix: string) =>
    `${prefix} exec -T -e SEED_COOKIE fake-git bun run packages/testkit/src/seed-credentials-main.ts`;
  const seeded = async () =>
    readFile(join(dir, "seed"), "utf8").catch(() => "");

  test("up adds the demo accounts, stores the keys as their owner and then adds their data once the api is ready, and stdout stays /readyz", async () => {
    await writeFile(config, rendered("local"));
    const result = await run(["up", "--fake-model"], {
      STUB_API: "127.0.0.1:43123",
    });
    expect(result).toMatchObject({
      exitCode: 0,
      stdout: '{"status":"ready"}\n',
    });
    const docker = await calls("docker-calls");
    expect(docker.slice(-2)).toEqual([storeKeys(fakeUp), data(fakeUp)]);
    expect(docker.indexOf(seed(fakeUp))).toBeLessThan(
      docker.indexOf(storeKeys(fakeUp)),
    );
    expect(docker).toContain(`${fakeUp} up -d --build`);
    expect(await seeded()).toBe(
      'cookie=present\n{"connections":{"fake-messages":"local-placeholder-key","fake-decisions":"local-placeholder-key"},"repositories":["sample-app"]}\n',
    );
    expect(result.stderr).not.toContain("stub-cookie");
  });

  test("a real-model stack stores the caller's key on the anthropic connection, by stdin alone", async () => {
    await writeFile(config, rendered("local"));
    await imported("real-model");
    const result = await run(["up"], {
      ANTHROPIC_API_KEY: "probe-key-value",
      STUB_API: "127.0.0.1:43123",
    });
    expect(result.exitCode).toBe(0);
    expect(await seeded()).toBe(
      'cookie=present\n{"connections":{"anthropic":"probe-key-value"},"repositories":["sample-app"]}\n',
    );
    expect((await calls("docker-calls")).join("\n")).not.toContain(
      "probe-key-value",
    );
  });

  test("a real-model stack saves the session cost as the demo owner after the keys, the cookie on stdin alone", async () => {
    await writeFile(config, rendered("local"));
    await imported("real-model");
    for (const [env, settings] of [
      [{}, '{"session_cost_limit_usd":3}'],
      [{ SESSION_COST_LIMIT_USD: "5" }, '{"session_cost_limit_usd":5}'],
    ] as const) {
      await rm(join(dir, "docker-calls"), { force: true });
      const result = await run(["up"], {
        ...key,
        ...env,
        STUB_API: "127.0.0.1:43123",
      });
      expect(result.exitCode).toBe(0);
      expect(await readFile(join(dir, "settings"), "utf8")).toBe(
        `cookie=__Host-werft_session=stub-cookie\nLOCAL_EXECUTION_SETTINGS=${settings}\n`,
      );
      const docker = await calls("docker-calls");
      const saved = docker.findIndex((call) =>
        call.includes(" exec -T -e LOCAL_EXECUTION_SETTINGS="),
      );
      expect(saved).toBeGreaterThan(
        docker.indexOf(storeKeys(realUp.replace(" up -d --build", ""))),
      );
      expect(docker.join("\n")).not.toContain("stub-cookie");
      expect(result.stderr).not.toContain("stub-cookie");
    }
  });

  test("a failed save stops the real-model stack and fails up, so it never runs on the defaults", async () => {
    await writeFile(config, rendered("local"));
    await imported("real-model");
    const result = await run(["up"], {
      ...key,
      STUB_API: "127.0.0.1:43123",
      STUB_SETTINGS_EXIT: "1",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      "saving the real model's session cost failed, so the stack was stopped rather than run on the default",
    );
    const docker = await calls("docker-calls");
    expect(docker.at(-1)).toBe(
      "compose --profile apps -f compose.yaml -f infra/compose.real-model.yml stop",
    );
  });

  test("a fake-model stack saves no execution settings, and a real-model one without a demo owner says to save them on the console", async () => {
    await writeFile(config, rendered("local"));
    const fake = await run(["up", "--fake-model"], {
      STUB_API: "127.0.0.1:43123",
    });
    expect(fake.exitCode).toBe(0);
    expect(fake.stderr).not.toContain("session cost");
    await imported("real-model");
    const bare = await run(["up"], {
      ...key,
      STUB_API: "127.0.0.1:43123",
      LOCAL_DEMO_ACCOUNTS: "0",
    });
    expect(bare.exitCode).toBe(0);
    expect(bare.stderr).toContain(
      "save the session cost (3 USD) on the console",
    );
    expect(
      (await calls("docker-calls")).some((call) =>
        call.includes("LOCAL_EXECUTION_SETTINGS"),
      ),
    ).toBe(false);
  });

  test("without a key the anthropic connection is left to the console, the repository's key still stored", async () => {
    await writeFile(config, rendered("local"));
    await imported("real-model");
    const result = await run(["up"], { STUB_API: "127.0.0.1:43123" });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "no key for connections:anthropic; enter it on the console",
    );
    expect(await seeded()).toBe(
      'cookie=present\n{"connections":{},"repositories":["sample-app"]}\n',
    );
  });

  test("a failed key store fails up and points at the console", async () => {
    await writeFile(config, rendered("local"));
    const result = await run(["up", "--fake-model"], {
      STUB_API: "127.0.0.1:43123",
      STUB_KEYS_EXIT: "1",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "storing the settings' keys failed; the stack itself is up. Enter them on the console instead",
    );
    expect(await calls("docker-calls")).not.toContain(data(fakeUp));
  });

  test("LOCAL_DEMO_DATA=0 adds the accounts and their keys alone", async () => {
    await writeFile(config, rendered("local"));
    const result = await run(["up", "--fake-model"], {
      STUB_API: "127.0.0.1:43123",
      LOCAL_DEMO_DATA: "0",
    });
    expect(result.exitCode).toBe(0);
    const docker = await calls("docker-calls");
    expect(docker.at(-1)).toBe(storeKeys(fakeUp));
    expect(docker).toContain(seed(fakeUp));
    expect(docker).not.toContain(data(fakeUp));
  });

  test("a refused data seed, as on a real-model stack, still ends up", async () => {
    await writeFile(config, rendered("local"));
    const result = await run(["up", "--fake-model"], {
      STUB_API: "127.0.0.1:43123",
      STUB_DATA_EXIT: "2",
    });
    expect(result).toMatchObject({
      exitCode: 0,
      stdout: '{"status":"ready"}\n',
    });
    expect(result.stderr).toContain("local.sh: demo data not added");
  });

  test("a failed data seed fails up and says the accounts are up", async () => {
    await writeFile(config, rendered("local"));
    const result = await run(["up", "--fake-model"], {
      STUB_API: "127.0.0.1:43123",
      STUB_DATA_EXIT: "1",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "adding the demo data failed; the stack and the demo accounts are up",
    );
    expect(result.stdout).toBe("");
  });

  test("demo-accounts adds them to a running stack of either mode", async () => {
    const result = await run(["demo-accounts"], { STUB_PORTS: ports("::1") });
    expect(result.exitCode).toBe(0);
    const docker = await calls("docker-calls");
    expect(docker).toContain(`${noMode} ps -q api`);
    expect(docker).toContain(seed(noMode));
    expect(docker).toContain(data(noMode));
  });

  test("store-keys stores the settings' keys as the owner whose cookie is on stdin", async () => {
    const result = await run(["store-keys"], {}, "__Host-werft_session=given");
    expect(result.exitCode).toBe(0);
    expect(await seeded()).toBe(
      'cookie=present\n{"connections":{"fake-messages":"local-placeholder-key","fake-decisions":"local-placeholder-key"},"repositories":["sample-app"]}\n',
    );
    const docker = await calls("docker-calls");
    expect(docker).toContain(storeKeys(noMode));
    expect(docker.some((call) => call.includes("fake-git bun -e"))).toBe(false);

    const empty = await run(["store-keys"], {}, "");
    expect(empty.exitCode).toBe(1);
    expect(empty.stderr).toContain(
      "store-keys: no owner session cookie on stdin",
    );
  });

  test.each([
    [{ LOCAL_DEMO_ACCOUNTS: "0" }, ""],
    [
      { STUB_PORTS: ports("0.0.0.0") },
      "demo accounts not added: the api listens on 0.0.0.0, not loopback alone",
    ],
    [
      { STUB_PORTS: ports("") },
      "demo accounts not added: the api listens on 0.0.0.0, not loopback alone",
    ],
    [
      { STUB_PORTS: ports("127.0.0.1", "192.168.1.5") },
      "demo accounts not added: the api listens on 192.168.1.5, not loopback alone",
    ],
    [
      { STUB_PORTS: '{"3000/tcp":null}' },
      "demo accounts not added: the api publishes no port",
    ],
    [{ STUB_API_ID: "" }, "demo accounts not added: the api is not running"],
    [
      { STUB_CONTEXT: "tcp://10.0.0.5:2376" },
      "demo accounts not added: Docker is not this machine's (tcp://10.0.0.5:2376)",
    ],
    [
      { STUB_CONTEXT: "ssh://dev@build-host" },
      "demo accounts not added: Docker is not this machine's (ssh://dev@build-host)",
    ],
  ])("up leaves the demo accounts out for %p", async (vars, message) => {
    await writeFile(config, rendered("local"));
    const result = await run(["up", "--fake-model"], {
      STUB_API: "127.0.0.1:43123",
      ...vars,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(message);
    expect(result.stderr).toContain("keys on the console (워크스페이스 설정)");
    const docker = await calls("docker-calls");
    expect(docker).not.toContain(seed(fakeUp));
    expect(docker).not.toContain(storeKeys(fakeUp));
    expect(docker).not.toContain(data(fakeUp));
  });

  test("a failed seed fails up and says the stack is up", async () => {
    await writeFile(config, rendered("local"));
    const result = await run(["up", "--fake-model"], {
      STUB_API: "127.0.0.1:43123",
      STUB_SEED_EXIT: "2",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "adding the demo accounts failed; the stack itself is up",
    );
    expect(result.stdout).toBe("");
  });

  test.each([
    [
      "",
      "compose.yaml -f infra/compose.fake-model.yml -f infra/compose.dev.yml",
    ],
    // A verify run's COMPOSE_FILE already names it: a second copy would change
    // nothing, and is left out.
    [
      "/repo/compose.yaml:/run/ports.yml:/repo/infra/compose.dev.yml",
      "/repo/compose.yaml -f /run/ports.yml -f /repo/infra/compose.dev.yml -f infra/compose.fake-model.yml",
    ],
  ])(
    "dev --fake-model over COMPOSE_FILE %p starts the stack with the dev overlay once",
    async (composeFile, files) => {
      await writeFile(config, rendered("local"));
      const result = await run(["dev", "--fake-model"], {
        COMPOSE_FILE: composeFile,
        STUB_API: "127.0.0.1:43123",
        LOCAL_DEMO_ACCOUNTS: "0",
      });
      expect(result).toMatchObject({
        exitCode: 0,
        stdout: '{"status":"ready"}\n',
      });
      expect(await calls("docker-calls")).toContain(
        `compose --profile apps -f ${files} up -d --build`,
      );
    },
  );

  test("web runs the Vite dev server against the published api, and nothing without one", async () => {
    await writeFile(
      join(dir, "bin", "bun"),
      `#!/bin/sh
echo "$VITE_API_TARGET $*" >> "${dir}/bun-calls"
`,
      { mode: 0o755 },
    );
    const none = await run(["web"]);
    expect(none.exitCode).toBe(1);
    expect(none.stderr).toContain("start the stack first");
    expect(await calls("bun-calls")).toEqual([]);

    const result = await run(["web"], { STUB_API: "0.0.0.0:43125" });
    expect(result.exitCode).toBe(0);
    expect(await calls("bun-calls")).toEqual([
      "http://127.0.0.1:43125 run --cwd apps/web dev",
    ]);
  });

  test("up without a key starts the real-model stack with its connection waiting for a key and names the console path", async () => {
    await writeFile(config, rendered("local"));
    const result = await run(["up"], { STUB_API: "127.0.0.1:43123" });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "the stack starts with the anthropic connection waiting for its key (not the fake). Set the key in the console: 워크스페이스 설정 > 기본 > AI 모델 > anthropic > API 키 설정",
    );
    const started = await calls("docker-calls");
    expect(started).toContain(realUp);
    expect(started.join("\n")).not.toContain("compose.fake-model.yml");
  });

  test("an unreadable .env key line still stops up before Docker", async () => {
    await writeFile(config, rendered("local"));
    const dotenv = join(dir, "bad.env");
    await writeFile(dotenv, "ANTHROPIC_API_KEY='unterminated\n");
    for (const command of ["up", "reset", "dev"]) {
      const result = await run([command], { AGENT_PLATFORM_DOTENV: dotenv });
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("invalid ANTHROPIC_API_KEY quoting");
    }
    expect(await calls("docker-calls")).toEqual([]);
  });

  test("the key comes from .env when the shell has none", async () => {
    await writeFile(config, rendered("local"));
    const dotenv = join(dir, "key.env");
    await writeFile(dotenv, "ANTHROPIC_API_KEY='sk-from-dotenv'\n");
    const result = await run(["up"], {
      AGENT_PLATFORM_DOTENV: dotenv,
      STUB_API: "127.0.0.1:43123",
    });
    expect(result.exitCode).toBe(0);
    expect(await calls("docker-calls")).toContain(realUp);
  });

  test("up makes one master key per project, unless the shell or .env has one", async () => {
    await writeFile(config, rendered("local"));
    const state = join(dir, "key-state");
    const file = join(state, "ap-key.secret-key");
    const env = {
      AGENT_PLATFORM_STATE_DIR: state,
      COMPOSE_PROJECT_NAME: "ap-key",
      PLATFORM_SECRET_KEY: "",
      STUB_API: "127.0.0.1:43123",
    };
    expect((await run(["up", "--fake-model"], env)).exitCode).toBe(0);
    const made = await readFile(file, "utf8");
    expect(made).toMatch(/^[0-9a-f]{64}\n$/);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await run(["up", "--fake-model"], env)).exitCode).toBe(0);
    expect(await readFile(file, "utf8")).toBe(made);

    const other = { ...env, COMPOSE_PROJECT_NAME: "ap-given" };
    const given = join(state, "ap-given.secret-key");
    await run(["up", "--fake-model"], {
      ...other,
      PLATFORM_SECRET_KEY: "1".repeat(64),
    });
    const dotenv = join(dir, "master.env");
    await writeFile(dotenv, `PLATFORM_SECRET_KEY=${"2".repeat(64)}\n`);
    await run(["up", "--fake-model"], {
      ...other,
      AGENT_PLATFORM_DOTENV: dotenv,
    });
    expect(await stat(given).catch(() => null)).toBeNull();
  });

  // Lengths docker saw on the last `up -d`: the authorizer token's, then
  // the apps' database password's.
  const upSecrets = async () => {
    const docker = await calls("docker-calls");
    const up = docker.map((call) => / up -d\b/.test(call)).lastIndexOf(true);
    expect(up).toBeGreaterThan(-1);
    return (await calls("stack-secrets-env"))[up];
  };

  test.each(["up", "reset", "dev"])(
    "%s passes compose a random authorizer token and apps' database password kept per project, never printed",
    async (command) => {
      await writeFile(config, rendered("local"));
      const state = join(dir, "stack-secrets-state");
      const env = {
        AGENT_PLATFORM_STATE_DIR: state,
        COMPOSE_PROJECT_NAME: "ap-secrets",
        STUB_API: "127.0.0.1:43123",
      };
      const token = join(state, "ap-secrets.EGRESS_AUTHORIZER_TOKEN");
      const password = join(state, "ap-secrets.POSTGRES_APP_PASSWORD");
      const first = await run([command, "--fake-model"], env);
      expect(first.exitCode).toBe(0);
      const made = [
        await readFile(token, "utf8"),
        await readFile(password, "utf8"),
      ];
      expect(made[0]).toMatch(/^[0-9a-f]{48}\n$/);
      expect(made[1]).toMatch(/^[0-9a-f]{32}\n$/);
      for (const file of [token, password])
        expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(await upSecrets()).toBe("48 32");

      const again = await run([command, "--fake-model"], env);
      expect(again.exitCode).toBe(0);
      expect([
        await readFile(token, "utf8"),
        await readFile(password, "utf8"),
      ]).toEqual(made);
      expect(await upSecrets()).toBe("48 32");
      for (const output of [first, again])
        for (const value of made)
          expect(`${output.stdout}${output.stderr}`).not.toContain(
            value.trim(),
          );

      const other = { ...env, COMPOSE_PROJECT_NAME: "ap-secrets-other" };
      expect((await run([command, "--fake-model"], other)).exitCode).toBe(0);
      expect(
        await readFile(
          join(state, "ap-secrets-other.EGRESS_AUTHORIZER_TOKEN"),
          "utf8",
        ),
      ).not.toBe(made[0]);
    },
  );

  test("a token or password from the shell or .env is passed as given, and none is made for it", async () => {
    await writeFile(config, rendered("local"));
    const state = join(dir, "given-secrets-state");
    const env = {
      AGENT_PLATFORM_STATE_DIR: state,
      COMPOSE_PROJECT_NAME: "ap-given-secrets",
      STUB_API: "127.0.0.1:43123",
    };
    const token = join(state, "ap-given-secrets.EGRESS_AUTHORIZER_TOKEN");
    const password = join(state, "ap-given-secrets.POSTGRES_APP_PASSWORD");
    const shell = await run(["up", "--fake-model"], {
      ...env,
      EGRESS_AUTHORIZER_TOKEN: "t".repeat(40),
      POSTGRES_APP_PASSWORD: "p".repeat(20),
    });
    expect(shell.exitCode).toBe(0);
    expect(await upSecrets()).toBe("40 20");
    expect(await stat(token).catch(() => null)).toBeNull();
    expect(await stat(password).catch(() => null)).toBeNull();

    // compose reads .env itself; an export here would override it.
    const dotenv = join(dir, "secrets.env");
    await writeFile(dotenv, `EGRESS_AUTHORIZER_TOKEN=${"u".repeat(40)}\n`);
    const fromDotenv = await run(["up", "--fake-model"], {
      ...env,
      AGENT_PLATFORM_DOTENV: dotenv,
    });
    expect(fromDotenv.exitCode).toBe(0);
    expect(await upSecrets()).toBe("unset 32");
    expect(await stat(token).catch(() => null)).toBeNull();
    expect(await readFile(password, "utf8")).toMatch(/^[0-9a-f]{32}\n$/);

    // Empty is unset to compose, so it gets a value made like any other.
    expect(
      (
        await run(["up", "--fake-model"], {
          ...env,
          EGRESS_AUTHORIZER_TOKEN: "",
        })
      ).exitCode,
    ).toBe(0);
    expect(await upSecrets()).toBe("48 32");
  });

  test("up tells migrate the stack is a test one, unless the shell or .env names the profile", async () => {
    await writeFile(config, rendered("local"));
    const dotenv = join(dir, "profile.env");
    const env = {
      AGENT_PLATFORM_STATE_DIR: join(dir, "profile-state"),
      AGENT_PLATFORM_DOTENV: dotenv,
      INSTALLATION_PROFILE: undefined,
      STUB_API: "127.0.0.1:43123",
    };
    const passed = async (shell: Record<string, string>, file: string) => {
      await writeFile(dotenv, file);
      expect(
        (await run(["up", "--fake-model"], { ...env, ...shell })).exitCode,
      ).toBe(0);
      const docker = await calls("docker-calls");
      const up = docker.map((call) => / up -d\b/.test(call)).lastIndexOf(true);
      return (await calls("profile-env"))[up];
    };
    expect(await passed({}, "")).toBe("test");
    expect(await passed({ INSTALLATION_PROFILE: "production" }, "")).toBe(
      "production",
    );
    // compose reads .env itself; an export here would override it.
    expect(await passed({}, "INSTALLATION_PROFILE=production\n")).toBe("unset");
  });

  test(".env lines are read as compose reads them: an empty value gets one made, an export line's value is left to compose", async () => {
    await writeFile(config, rendered("local"));
    const state = join(dir, "dotenv-secrets-state");
    const dotenv = join(dir, "secrets.env");
    const env = {
      AGENT_PLATFORM_STATE_DIR: state,
      AGENT_PLATFORM_DOTENV: dotenv,
      COMPOSE_PROJECT_NAME: "ap-dotenv",
      STUB_API: "127.0.0.1:43123",
    };
    const token = join(state, "ap-dotenv.EGRESS_AUTHORIZER_TOKEN");

    // Both are no value to compose, which would take its public fallback.
    await writeFile(
      dotenv,
      'EGRESS_AUTHORIZER_TOKEN=\r\nPOSTGRES_APP_PASSWORD="" # none\n',
    );
    expect((await run(["up", "--fake-model"], env)).exitCode).toBe(0);
    expect(await upSecrets()).toBe("48 32");
    const made = await readFile(token, "utf8");
    expect(made).toMatch(/^[0-9a-f]{48}\n$/);

    // The last line wins; the shell's empty one would win over it.
    await writeFile(
      dotenv,
      `EGRESS_AUTHORIZER_TOKEN=\nexport EGRESS_AUTHORIZER_TOKEN=${randomBytes(20).toString("hex")}\n`,
    );
    for (const shell of [{}, { EGRESS_AUTHORIZER_TOKEN: "" }]) {
      expect(
        (await run(["up", "--fake-model"], { ...env, ...shell })).exitCode,
      ).toBe(0);
      expect(await upSecrets()).toBe("unset 32");
    }
    expect(await readFile(token, "utf8")).toBe(made);
  });

  test.skipIf(process.getuid?.() === 0)(
    "a kept value that cannot be read stops up before compose starts anything",
    async () => {
      await writeFile(config, rendered("local"));
      const state = join(dir, "unreadable-state");
      await mkdir(state);
      const token = join(state, "ap-unreadable.EGRESS_AUTHORIZER_TOKEN");
      await writeFile(token, `${randomBytes(24).toString("hex")}\n`);
      await chmod(token, 0o000);
      const result = await run(["up", "--fake-model"], {
        AGENT_PLATFORM_STATE_DIR: state,
        COMPOSE_PROJECT_NAME: "ap-unreadable",
        STUB_API: "127.0.0.1:43123",
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `cannot read ${token}; nothing was started`,
      );
      expect(
        (await calls("docker-calls")).filter((call) => / up\b/.test(call)),
      ).toEqual([]);
    },
  );

  test("a blank kept value is made again, never passed on empty", async () => {
    await writeFile(config, rendered("local"));
    const state = join(dir, "blank-state");
    await mkdir(state);
    const token = join(state, "ap-blank.EGRESS_AUTHORIZER_TOKEN");
    const password = join(state, "ap-blank.POSTGRES_APP_PASSWORD");
    await writeFile(token, "\n");
    await writeFile(password, "");
    const result = await run(["up", "--fake-model"], {
      AGENT_PLATFORM_STATE_DIR: state,
      COMPOSE_PROJECT_NAME: "ap-blank",
      STUB_API: "127.0.0.1:43123",
    });
    expect(result.exitCode).toBe(0);
    expect(await upSecrets()).toBe("48 32");
    expect(await readFile(token, "utf8")).toMatch(/^[0-9a-f]{48}\n$/);
    expect(await readFile(password, "utf8")).toMatch(/^[0-9a-f]{32}\n$/);
    for (const file of [token, password])
      expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  test("reset that cannot keep the stack's secrets stops before down deletes anything", async () => {
    await writeFile(config, rendered("local"));
    const blocker = join(dir, "blocker");
    await writeFile(blocker, "");
    const result = await run(["reset", "--fake-model"], {
      AGENT_PLATFORM_STATE_DIR: join(blocker, "state"),
      PLATFORM_SECRET_KEY: randomBytes(32).toString("hex"),
      STUB_API: "127.0.0.1:43123",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("cannot keep EGRESS_AUTHORIZER_TOKEN in");
    expect(
      (await calls("docker-calls")).filter((call) => / (up|down)\b/.test(call)),
    ).toEqual([]);
  });

  test("bash -x prints none of the stack's secrets", async () => {
    await writeFile(config, rendered("local"));
    const state = join(dir, "traced-state");
    const given = randomBytes(16).toString("hex");
    const result = await run(
      ["up", "--fake-model"],
      {
        AGENT_PLATFORM_STATE_DIR: state,
        COMPOSE_PROJECT_NAME: "ap-traced",
        POSTGRES_APP_PASSWORD: given,
        STUB_API: "127.0.0.1:43123",
      },
      undefined,
      ["-x"],
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("+ compose up -d --build");
    const made = await Promise.all(
      ["ap-traced.secret-key", "ap-traced.EGRESS_AUTHORIZER_TOKEN"].map(
        async (name) => (await readFile(join(state, name), "utf8")).trim(),
      ),
    );
    for (const value of [given, ...made])
      expect(result.stderr).not.toContain(value);
  });

  test.each(["up", "reset"])(
    "%s makes no master key for a stack whose api names a key file, and exports the variable empty",
    async (command) => {
      const stack = JSON.parse(rendered("local"));
      stack.services.api.environment = {
        PLATFORM_SECRET_KEY_FILE: "/run/secrets/platform_secret_key",
      };
      await writeFile(config, JSON.stringify(stack));
      const state = join(dir, "file-key-state");
      // Unset, not empty: docker sees it empty only if local.sh exported it.
      const env = {
        AGENT_PLATFORM_STATE_DIR: state,
        COMPOSE_PROJECT_NAME: "ap-file",
        PLATFORM_SECRET_KEY: undefined,
        STUB_API: "127.0.0.1:43123",
      };
      // The key length docker saw on the last `up -d`.
      const upKey = async () => {
        const docker = await calls("docker-calls");
        const up = docker
          .map((call) => / up -d\b/.test(call))
          .lastIndexOf(true);
        expect(up).toBeGreaterThan(-1);
        return (await calls("key-env"))[up];
      };
      expect((await run([command, "--fake-model"], env)).exitCode).toBe(0);
      expect(
        await stat(join(state, "ap-file.secret-key")).catch(() => null),
      ).toBeNull();
      expect(await upKey()).toBe("0");

      await writeFile(config, rendered("local"));
      expect((await run([command, "--fake-model"], env)).exitCode).toBe(0);
      expect(await upKey()).toBe("64");
    },
  );

  // One render that fails, whichever it is, never ends in a key of
  // local.sh's own beside the key file.
  test("up makes no master key for a key-file stack when one render fails", async () => {
    const stack = JSON.parse(rendered("local"));
    stack.services.api.environment = {
      PLATFORM_SECRET_KEY_FILE: "/run/secrets/platform_secret_key",
    };
    await writeFile(config, JSON.stringify(stack));
    const state = join(dir, "flaky-render-state");
    const env = {
      AGENT_PLATFORM_STATE_DIR: state,
      COMPOSE_PROJECT_NAME: "ap-flaky",
      PLATFORM_SECRET_KEY: undefined,
      STUB_API: "127.0.0.1:43123",
    };
    const count = join(dir, "config-count");
    expect((await run(["up", "--fake-model"], env)).exitCode).toBe(0);
    const renders = Number(await readFile(count, "utf8"));
    expect(renders).toBeGreaterThan(1);
    for (let at = 1; at <= renders; at++) {
      await rm(count, { force: true });
      await run(["up", "--fake-model"], {
        ...env,
        STUB_CONFIG_FAIL_AT: String(at),
      });
      expect({
        at,
        key: await stat(join(state, "ap-flaky.secret-key")).catch(() => null),
      }).toEqual({
        at,
        key: null,
      });
    }
  });

  describe("a project whose database volume exists but whose key file does not", () => {
    const keyEnv = () => {
      const state = join(dir, "lost-key-state");
      return {
        state,
        env: {
          AGENT_PLATFORM_STATE_DIR: state,
          COMPOSE_PROJECT_NAME: "ap-lost",
          PLATFORM_SECRET_KEY: "",
          STUB_API: "127.0.0.1:43123",
        },
      };
    };

    test.each(["up", "dev", "reset"])(
      "%s makes no key and starts nothing",
      async (command) => {
        await writeFile(config, rendered("local"));
        const { state, env } = keyEnv();
        const result = await run([command, "--fake-model"], {
          ...env,
          STUB_PG_VOLUME: "ap-lost_postgres-data",
        });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(
          "the volume ap-lost_postgres-data exists",
        );
        expect(result.stderr).toContain("nothing was started");
        expect(await stat(state).catch(() => null)).toBeNull();
        // reset must stop before its down deletes the volume.
        const docker = await calls("docker-calls");
        expect(docker.at(-1)).toBe(
          "volume ls -q --filter name=^ap-lost_postgres-data$",
        );
        expect(docker.filter((call) => / (up|down)\b/.test(call))).toEqual([]);
      },
    );

    test("an existing key file or a given key goes on, and the default project is werft", async () => {
      await writeFile(config, rendered("local"));
      const { state, env } = keyEnv();
      await mkdir(state, { recursive: true });
      await writeFile(join(state, "ap-lost.secret-key"), `${"3".repeat(64)}\n`);
      const withFile = await run(["up", "--fake-model"], {
        ...env,
        STUB_PG_VOLUME: "ap-lost_postgres-data",
      });
      expect(withFile.exitCode).toBe(0);

      const given = await run(["up", "--fake-model"], {
        ...env,
        COMPOSE_PROJECT_NAME: "ap-other",
        PLATFORM_SECRET_KEY: "4".repeat(64),
        STUB_PG_VOLUME: "ap-other_postgres-data",
      });
      expect(given.exitCode).toBe(0);

      const fresh = await run(["up", "--fake-model"], {
        ...env,
        COMPOSE_PROJECT_NAME: "",
      });
      expect(fresh.exitCode).toBe(0);
      expect(await readFile(join(state, "werft.secret-key"), "utf8")).toMatch(
        /^[0-9a-f]{64}\n$/,
      );
      expect(await calls("docker-calls")).toContain(
        "volume ls -q --filter name=^werft_postgres-data$",
      );
    });

    test("the project is the one compose renders, not the shell's variable", async () => {
      await writeFile(config, rendered("local"));
      const { state, env } = keyEnv();
      const result = await run(["up", "--fake-model"], {
        ...env,
        COMPOSE_PROJECT_NAME: "",
        STUB_PROJECT: "from-dotenv",
        STUB_PG_VOLUME: "from-dotenv_postgres-data",
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(join(state, "from-dotenv.secret-key"));
      expect(await stat(state).catch(() => null)).toBeNull();
    });

    test("a volume listing that fails makes no key", async () => {
      await writeFile(config, rendered("local"));
      const { state, env } = keyEnv();
      const result = await run(["up", "--fake-model"], {
        ...env,
        STUB_VOLUME_LS_EXIT: "1",
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("cannot check for the volume");
      expect(await stat(state).catch(() => null)).toBeNull();
    });
  });

  test("up refuses a rendered port another listener holds, not one its stack does", async () => {
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    });
    try {
      const port = String(listener.port);
      await writeFile(config, rendered("local", [port]));
      const busy = await run(["up"], { ...key, STUB_API: `127.0.0.1:${port}` });
      expect(busy.exitCode).toBe(1);
      expect(busy.stderr).toContain(`port(s) 127.0.0.1:${port} already in use`);
      expect(await calls("docker-calls")).not.toContainEqual(realUp);

      const elsewhere = await run(["up"], {
        ...key,
        STUB_API: `127.0.0.1:${port}`,
        STUB_OURS: `0.0.0.0:${port}->3000/tcp`,
      });
      expect(elsewhere.exitCode).toBe(1);

      const ours = await run(["up"], {
        ...key,
        STUB_API: `127.0.0.1:${port}`,
        STUB_OURS: `127.0.0.1:${port}->3000/tcp`,
      });
      expect(ours.exitCode).toBe(0);
    } finally {
      listener.stop(true);
    }
  });
});

/**
 * scripts/k8s-api.sh against a kubectl stand-in: the Deployment it execs into
 * follows the chart's fullname rule, and only the settings CLI runs.
 * It shares this file with local.sh, the other operator wrapper, because the
 * CI integration matrix assigns test files by name.
 */

const k8sApiScript = join(import.meta.dir, "..", "scripts/k8s-api.sh");

describe("scripts/k8s-api.sh", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "k8s-api-sh-"));
    await mkdir(join(dir, "bin"));
    await writeFile(
      join(dir, "bin", "kubectl"),
      `#!/bin/sh
printf '%s\\n' "$@" > "${dir}/kubectl-args"
`,
      { mode: 0o755 },
    );
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const run = (args: string[], env: Record<string, string> = {}) =>
    Bun.spawnSync([k8sApiScript, ...args], {
      env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, ...env },
      stderr: "pipe",
    });
  const kubectlArgs = async () =>
    (await readFile(join(dir, "kubectl-args"), "utf8")).trimEnd().split("\n");

  test("execs the CLI in the default release's api Deployment", async () => {
    const result = run(["settings", "seed", "--document", "team a.json"]);
    expect(result.exitCode).toBe(0);
    expect(await kubectlArgs()).toEqual([
      "-n",
      "werft",
      "exec",
      "deploy/werft-api",
      "-i",
      "-c",
      "api",
      "--",
      "bun",
      "run",
      "apps/control-host/src/cli/settings.ts",
      "seed",
      "--document",
      "team a.json",
    ]);
  });

  test("follows the chart's fullname for another release and namespace", async () => {
    expect(
      run(["settings", "seed", "--document", "-"], {
        NAMESPACE: "ap",
        RELEASE: "prod",
      }).exitCode,
    ).toBe(0);
    const args = await kubectlArgs();
    expect(args.slice(0, 5)).toEqual([
      "-n",
      "ap",
      "exec",
      "deploy/prod-werft-api",
      "-i",
    ]);
    expect(args).toContain("apps/control-host/src/cli/settings.ts");

    run(["settings", "seed"], { RELEASE: "werft-blue" });
    expect((await kubectlArgs())[3]).toBe("deploy/werft-blue-api");
  });

  test("truncates the fullname to 50 characters like the chart", async () => {
    // 45 + "-werft" = 51, one over.
    run(["settings", "seed"], { RELEASE: "r".repeat(45) });
    expect((await kubectlArgs())[3]).toBe(`deploy/${"r".repeat(45)}-werf-api`);

    run(["settings", "seed"], { RELEASE: "r".repeat(44) });
    expect((await kubectlArgs())[3]).toBe(`deploy/${"r".repeat(44)}-werft-api`);

    run(["settings", "seed"], { RELEASE: `${"r".repeat(49)}-x` });
    expect((await kubectlArgs())[3]).toBe(`deploy/${"r".repeat(49)}-api`);
  });

  test("refuses any other CLI without calling kubectl", async () => {
    for (const args of [[], ["checkpoint-gc"], ["grants"], ["../keys"]]) {
      const result = run(args);
      expect(result.exitCode).toBe(2);
      expect(result.stderr.toString()).toContain("usage:");
    }
    expect(await Bun.file(join(dir, "kubectl-args")).exists()).toBe(false);
  });
});

/**
 * The verify-werft skill's down.sh, which tears its run's stack
 * down through local.sh, against the same kind of docker stand-in.
 */
describe("verify-werft down.sh", () => {
  const repo = join(import.meta.dir, "..");
  const downSh = join(repo, "scripts/verify/down.sh");
  const project = "verify-ap-20261025-000000-1";
  let dir: string;
  let runDir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "down-sh-"));
    runDir = join(dir, "runs", "20261025-000000-1");
    await mkdir(join(dir, "bin"));
    await mkdir(join(runDir, "evidence"), { recursive: true });
    await writeFile(join(runDir, "ports.yml"), "services: {}\n");
    await writeFile(
      join(runDir, "state.env"),
      [
        `VERIFY_REPO=${repo}`,
        `export COMPOSE_PROJECT_NAME=${project}`,
        `export EXECUTION_INSTALLATION_ID=${project}`,
        `export COMPOSE_FILE=${repo}/compose.yaml:${runDir}/ports.yml`,
        `export API_IMAGE=werft-control-host:${project}`,
        `export WORKER_IMAGE=werft-worker:${project}`,
        `export EGRESS_PROXY_IMAGE=werft-egress-proxy:${project}`,
        "",
      ].join("\n"),
    );
    await writeFile(
      join(dir, "bin", "docker"),
      `#!/bin/sh
echo "$*" >> "${dir}/docker-calls"
case "$*" in
  *" config --format json") echo '{"services":{"scheduler":{"environment":{"EXECUTION_INSTALLATION_ID":"${project}"}}}}' ;;
  "ps -aq --filter label="*) [ -e "${dir}/worker-gone" ] || echo "worker-1" ;;
  "rm "*) touch "${dir}/worker-gone" ;;
  "network ls -q --filter label="*) echo "net-1" ;;
  "image ls -q werft-control-host:"*|"image ls -q werft-worker:"*|"image ls -q "*"-fake-git:latest"|"image ls -q "*"-fake-mcp:latest") echo "img-1" ;;
  "volume ls -q --filter label="*) [ -e "${dir}/ws-gone" ] || echo "ws-1" ;;
  "volume rm ws-1") touch "${dir}/ws-gone" ;;
  "network ls --filter label=werft.installation="*)
    echo "$STUB_LEFT_NETWORK"
    exit "\${STUB_LEFT_EXIT:-0}" ;;
esac
`,
      { mode: 0o755 },
    );
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  async function down(
    args: string[],
    env: Record<string, string> = {},
    target = runDir,
  ) {
    const handle = Bun.spawn(["bash", downSh, target, ...args], {
      env: {
        ...process.env,
        PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
        STUB_LEFT_NETWORK: "",
        ...env,
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    const [exitCode, stderr] = await Promise.all([
      handle.exited,
      new Response(handle.stderr).text(),
    ]);
    const calls = (
      await readFile(join(dir, "docker-calls"), "utf8").catch(() => "")
    )
      .split("\n")
      .filter(Boolean);
    return { exitCode, stderr, calls };
  }

  const composeDowns = (calls: string[]) =>
    calls.filter((call) => / down( |$)/.test(call));

  test("deletes the workers and their networks, keeps named volumes and the run", async () => {
    const { exitCode, calls } = await down([]);

    expect(exitCode).toBe(0);
    // Containers and their anonymous volumes go before the first down.
    const composeRm = calls.indexOf(
      "compose --profile apps --profile fake-model rm -s -f -v",
    );
    expect(composeRm).toBeGreaterThanOrEqual(0);
    expect(composeRm).toBeLessThan(
      calls.findIndex((call) => / down( |$)/.test(call)),
    );
    expect(composeDowns(calls)).toEqual([
      "compose --profile apps --profile fake-model down --remove-orphans",
      `compose --profile apps --profile fake-model -f compose.yaml -f ${runDir}/ports.yml -f infra/compose.fake-model.yml down --remove-orphans`,
    ]);
    // --rmi local deletes by image id and takes other tags on that id with it.
    expect(calls.filter((call) => call.includes("--rmi"))).toEqual([]);
    expect(calls).toContain("rm -f worker-1");
    expect(calls).toContain("network rm net-1");
    // The run's images go by the names teardown_images lists (the stand-in
    // knows four of the eight), each without -f.
    expect(calls.filter((call) => call.startsWith("image rm"))).toEqual([
      `image rm werft-control-host:${project}`,
      `image rm werft-worker:${project}`,
      `image rm ${project}-fake-git:latest`,
      `image rm ${project}-fake-mcp:latest`,
    ]);
    // Anonymous volumes go with their containers (compose rm -v above); no
    // volume is removed by name here.
    expect(calls.filter((call) => call.startsWith("volume rm"))).toEqual([]);
    expect(calls.filter((call) => /^rm -v/.test(call))).toEqual([]);
    expect(await Bun.file(join(runDir, "ports.yml")).exists()).toBe(true);
  });

  test("every image a verify stack's compose files build is one the teardown lists", async () => {
    const root = join(import.meta.dir, "..");
    type Services = Record<string, { build?: unknown; image?: string }>;
    const layer = async (file: string) =>
      (
        Bun.YAML.parse(await readFile(join(root, file), "utf8")) as {
          services?: Services;
        }
      ).services ?? {};
    // up.sh takes any overlay as an argument, so every file it could be given
    // is read rather than a list that the next overlay would be missing from.
    const files = ["infra/compose*.yml", "scripts/verify/**/*.yml"].flatMap(
      (pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: root })],
    );
    const base = await Promise.all(
      ["infra/compose.core.yml", "infra/compose.local.yml"].map(layer),
    );
    const tags = {
      API: "werft-control-host",
      WORKER: "werft-worker",
      EGRESS_PROXY: "werft-egress-proxy",
    };
    const built = new Set<string>();
    for (const overlay of await Promise.all(files.map(layer))) {
      const layers = [...base, overlay];
      for (const name of new Set(layers.flatMap(Object.keys))) {
        if (!layers.some((services) => services[name]?.build)) continue;
        const image = layers
          .map((services) => services[name]?.image)
          .filter((value) => value !== undefined)
          .at(-1);
        // With no image: line compose names the image <project>-<service>;
        // otherwise the variable resolves to what up.sh sets for the run.
        built.add(
          image === undefined
            ? `$1-${name}:latest`
            : image
                .replace(
                  /^\$\{(API|WORKER|EGRESS_PROXY)_IMAGE\b.*\}$/,
                  (_, variable: keyof typeof tags) => `${tags[variable]}:$1`,
                )
                .replace(/\$\{COMPOSE_PROJECT_NAME\}/, "$$1"),
        );
      }
    }
    // One that compose names and one that up.sh tags: the read found both kinds.
    expect(built).toContain("$1-fake-mcp:latest");
    expect(built).toContain("werft-worker:$1");
    const lib = await readFile(
      join(root, "scripts/verify/teardown-lib.sh"),
      "utf8",
    );
    expect([...built].filter((tag) => !lib.includes(`"${tag}"`))).toEqual([]);
  });

  test("a network left behind fails the teardown and keeps the run", async () => {
    const left = `ap-net-${project}-exec-1-g1`;
    const { exitCode, stderr } = await down([], {
      STUB_LEFT_NETWORK: left,
    });

    expect(exitCode).toBe(1);
    expect(stderr).toContain(
      `containers or networks left (above); ports.yml kept, rerun down.sh ${runDir}\n`,
    );
    expect(
      await readFile(join(runDir, "evidence/leftovers.txt"), "utf8"),
    ).toContain(left);
    expect(await Bun.file(join(runDir, "ports.yml")).exists()).toBe(true);
  });

  test("a failed leftover check keeps the run and asks for a rerun", async () => {
    const { exitCode, stderr } = await down([], {
      STUB_LEFT_EXIT: "1",
    });

    expect(exitCode).toBe(1);
    expect(stderr).toContain(`rerun down.sh ${runDir}\n`);
    expect(await Bun.file(join(runDir, "ports.yml")).exists()).toBe(true);
  });

  test("refuses a stack on the keep list before any docker command", async () => {
    const demoId = "20260101-000000-90";
    const demo = `verify-ap-${demoId}`;
    await mkdir(join(dir, ".config", "werft-verify"), { recursive: true });
    await writeFile(join(dir, ".config/werft-verify/keep"), `${demoId}\n`);
    const demoRun = join(dir, "runs", demoId);
    const state = (path: string) =>
      writeFile(
        join(path, "state.env"),
        `VERIFY_REPO=${repo}\nexport COMPOSE_PROJECT_NAME=${demo}\nexport EXECUTION_INSTALLATION_ID=${demo}\n`,
      );
    await mkdir(demoRun);
    await state(demoRun);
    // Another run's directory whose state names the demo project.
    await state(runDir);

    for (const target of [
      demoRun,
      demo,
      join(dir, "no-state", demoId),
      runDir,
    ]) {
      const { exitCode, stderr, calls } = await down([], { HOME: dir }, target);

      expect(exitCode).toBe(1);
      expect(stderr).toContain(
        "is on this machine's keep list; no docker command ran",
      );
      expect(calls).toEqual([]);
    }
  });

  test("refuses any other or extra argument without calling docker", async () => {
    for (const args of [["-v"], ["--keep-volumes"], ["--keep-volumes", "-v"]]) {
      const { exitCode, calls } = await down(args);

      expect(exitCode).toBe(2);
      expect(calls).toEqual([]);
    }
  });
});

describe("scripts/local-demo-key.ts", () => {
  type Seen = {
    method: string;
    path: string;
    headers: Record<string, string>;
    body: unknown;
  };

  // The program as local.sh runs it, `bun -e` with its text, against a
  // stand-in API that answers as told and records what it was sent.
  async function demoKey(answer: { status: number; body: unknown }) {
    const seen: Seen[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        seen.push({
          method: req.method,
          path: new URL(req.url).pathname,
          headers: Object.fromEntries(req.headers),
          body: await req.json().catch(() => null),
        });
        return Response.json(answer.body, { status: answer.status });
      },
    });
    const cookie = `__Host-werft_session=${randomBytes(12).toString("hex")}`;
    try {
      // The API's in-stack address appears once in the program; swapping it
      // for the stand-in's pins that address too.
      const parts = (await readFile(demoKeyProgram, "utf8"))
        .trimEnd()
        .split(`"http://api:3000"`);
      expect(parts).toHaveLength(2);
      const program = parts.join(
        JSON.stringify(`http://127.0.0.1:${server.port}`),
      );
      const handle = Bun.spawn(["bun", "-e", program], {
        stdin: new Blob([`${cookie}\n`]),
        stdout: "pipe",
        stderr: "pipe",
        env: {
          PATH: process.env.PATH ?? "",
          DEMO_KEY_SCOPES: " sessions:read, sessions:write ,",
        },
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(handle.stdout).text(),
        new Response(handle.stderr).text(),
        handle.exited,
      ]);
      return { cookie, seen, stdout, stderr, exitCode };
    } finally {
      server.stop(true);
    }
  }

  test("posts a personal key with the stdin cookie and the web header, and prints the key alone on stdout", async () => {
    const secret = `csp_${randomBytes(16).toString("hex")}`;
    const id = crypto.randomUUID();
    const { cookie, seen, stdout, stderr, exitCode } = await demoKey({
      status: 201,
      body: { secret, key: { id, expires_at: "2027-03-20T00:00:00.000Z" } },
    });

    expect(exitCode).toBe(0);
    expect(stdout).toBe(`${secret}\n`);
    expect(stderr).toBe(`key_id ${id}\nexpires_at 2027-03-20T00:00:00.000Z\n`);
    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request?.method).toBe("POST");
    expect(request?.path).toBe("/v1/api-keys");
    expect(request?.headers.cookie).toBe(cookie);
    expect(request?.headers["x-requested-with"]).toBe("werft-web");
    expect(request?.headers["content-type"]).toBe("application/json");
    expect(request?.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(request?.body).toEqual({
      kind: "personal",
      scopes: ["sessions:read", "sessions:write"],
    });
  });

  test("any answer but a 201 with a secret is a failure naming the status and code, with nothing on stdout", async () => {
    const secret = `csp_${randomBytes(16).toString("hex")}`;
    const key = { id: crypto.randomUUID(), expires_at: null };
    for (const [answer, said] of [
      [{ status: 200, body: { secret, key } }, "(200 )"],
      [{ status: 201, body: { key } }, "(201 )"],
      [
        { status: 401, body: { error: { code: "UNAUTHENTICATED" } } },
        "(401 UNAUTHENTICATED)",
      ],
    ] as const) {
      const { stdout, stderr, exitCode } = await demoKey(answer);
      expect(exitCode).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toBe(`the demo owner could not make a key ${said}\n`);
      expect(stderr).not.toContain(secret);
    }
  });
});
