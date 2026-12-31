import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerUpstreamOf } from "@werft-ai/platform";
import { runtimeProviderOf } from "@werft-ai/platform/testing/catalog";
import { egressProxyConfigFromEnv } from "../../apps/egress-proxy/src/config.ts";
import {
  proxyReads,
  publicMarked,
} from "../../packages/platform/src/workers/private-upstream.ts";
import {
  FAKE_MODEL,
  LOCAL_LAYERS,
  layeredServices,
  REAL_MODEL as OVERLAY,
} from "../compose-layers.ts";
import { fixtureCatalog } from "./settings-fixture.ts";

/**
 * The plumbing of `tests/e2e/run.sh --real-model` and `scripts/local.sh up`,
 * without Docker or a key: the real-model settings migrate imports, the seed
 * step that stores the key through stdin alone, the overlay's cost limits, and
 * both scripts run against stand-ins for docker, bun and curl. The paid run
 * is the user's.
 */
const ROOT = join(import.meta.dir, "../..");
const RUN = join(ROOT, "tests/e2e/run.sh");
const LOCAL = join(ROOT, "scripts/local.sh");
const KEY_VARIABLE = "ANTHROPIC_API_KEY";
const PROBE = `leak-probe-${crypto.randomUUID()}`;

type Service = { environment?: Record<string, string | null> };
type Compose = { services: Record<string, Service> };

const compose = async (path: string) =>
  Bun.YAML.parse(await Bun.file(join(ROOT, path)).text()) as Compose;

/** A service's environment as compose resolves it with nothing set. */
function defaults(...layers: Array<Service | undefined>) {
  const env: Record<string, string> = {};
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer?.environment ?? {})) {
      if (typeof value === "string") {
        env[key] = value.replace(/\$\{[A-Z_]+:-([^}]*)\}/g, "$1");
      }
    }
  }
  return env;
}

describe("real-model settings", () => {
  test("its connection calls api.anthropic.com with the key the seed step stores", async () => {
    const catalog = await fixtureCatalog("real-model", {
      "connection:anthropic": PROBE,
    });
    expect(Object.keys(catalog.connections)).toEqual(["anthropic"]);
    expect(Object.keys(catalog.repositories)).toEqual(["sample-app"]);
    const connection = catalog.connections.anthropic;
    if (connection === undefined) throw new Error("no connection");
    expect(connection.models).toContain("claude-sonnet-5");
    expect(providerUpstreamOf(connection.provider)).toEqual({
      url: "https://api.anthropic.com",
      headers: [["x-api-key", PROBE]],
    });
    // What a worker is handed: the route and its egress token, no key.
    const worker = runtimeProviderOf(connection.provider, "egress-token");
    expect(worker.auth).toEqual({
      kind: "egress_token",
      token: "egress-token",
    });
    expect(JSON.stringify(worker)).not.toContain(PROBE);
  });

  test("without the key the connection does not resolve", async () => {
    for (const values of [{}, { "connection:anthropic": "" }]) {
      await expect(fixtureCatalog("real-model", values)).rejects.toThrow(
        "stored: connection:anthropic is not set",
      );
    }
  });
});

describe("real-model compose layers", () => {
  test("no service is given the key: it reaches the API through the seed step alone", async () => {
    const files = [...LOCAL_LAYERS, "tests/e2e/compose.yml", OVERLAY];
    for (const file of files) {
      for (const service of Object.values((await compose(file)).services)) {
        expect(Object.hasOwn(service.environment ?? {}, KEY_VARIABLE)).toBe(
          false,
        );
      }
    }
  });

  test("migrate imports the real-model settings the overlay names", () => {
    const { migrate } = layeredServices<Service>([...LOCAL_LAYERS, OVERLAY]);
    expect(migrate?.environment?.SETTINGS_DOCUMENT).toBe(
      "${SETTINGS_DOCUMENT-/settings/real-model.json}",
    );
  });

  test("the proxy allows the connection's endpoint and the limits cap one run", async () => {
    const base = layeredServices<Service>(LOCAL_LAYERS);
    const overlay = (await compose(OVERLAY)).services;
    const proxy = egressProxyConfigFromEnv(defaults(base["egress-proxy"]));
    // The proxy holds no list of upstreams: the credential route is its
    // authorizer alone, and each grant says which upstream it opens.
    expect(proxy.credential).not.toBeNull();
    expect(Object.keys(proxy.credential ?? {}).sort()).toEqual([
      "authorizerToken",
      "authorizerUrl",
      "port",
    ]);
    // The connection's endpoint opens by the mark its grant carries, from the
    // provider route's upstream, never the forward proxy's.
    const catalog = await fixtureCatalog("real-model", {
      "connection:anthropic": "grant-mark-probe",
    });
    const connection = catalog.connections.anthropic;
    if (connection === undefined) throw new Error("no connection");
    const granted = publicMarked(
      providerUpstreamOf(connection.provider),
      proxyReads({ registeredUpstreamRoutes: true }),
    );
    expect(granted.allow).toBe("public_https");
    expect(new URL(granted.url).origin).toBe("https://api.anthropic.com");
    expect(proxy.allowPrivate).not.toContainEqual({
      host: "api.anthropic.com",
      port: 443,
    });
    expect(overlay["egress-proxy"]).toBeUndefined();
    for (const name of ["api", "scheduler"]) {
      const env = defaults(base[name], overlay[name]);
      expect(env.MAX_TURN_SECONDS).toBeUndefined();
      expect(env.SESSION_COST_LIMIT_USD).toBeUndefined();
    }
    // Both are the console's: run.sh and local.sh save them as the owner,
    // and the overlay hands migrate neither.
    expect(Object.keys(overlay.migrate?.environment ?? {})).toEqual([
      "SETTINGS_DOCUMENT",
    ]);
  });
});

describe("run.sh --real-model", () => {
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "real-model-run-"));
    const stubs = join(dir, "bin");
    Bun.spawnSync(["mkdir", "-p", stubs]);
    // Answers what run.sh asks of docker, writing every argument list down.
    const docker = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$STUB_ARGV"
case "$*" in
  "version --format"*) echo 28.1.0 ;;
  *" exec -T api "*) echo e2e-platform-key ;;
  *" exec -T -e SEED_COOKIE fake-git bun run packages/testkit/src/seed-credentials-main.ts")
    printf 'cookie=%s ' "\${SEED_COOKIE:+present}" >>"$STUB_ARGV.seed"
    cat >>"$STUB_ARGV.seed" ;;
  *" logs --no-color worker") echo "worker-1  | 2.1.334 (Claude Code)" ;;
  *" logs --no-color --timestamps")
    echo "api-1  | listening"
    if [ -n "\${STUB_LEAK:-}" ]; then echo "api-1  | \${${KEY_VARIABLE}}"; fi ;;
  *" port api 3000") echo 127.0.0.1:40000 ;;
  *" port fake-messages 4011") echo 127.0.0.1:40001 ;;
  "image inspect"*) echo sha256:0000 ;;
  # Two passes more at each read: the wait returns at its first look.
  *" exec -T scheduler cat /tmp/scheduler-status.json")
    passes=$(cat "$STUB_ARGV.passes" 2>/dev/null || echo 0)
    echo $((passes + 2)) >"$STUB_ARGV.passes"
    echo "{\\"passes\\":$passes}" ;;
esac
`;
    // The settings step reads the owner's cookie on its stdin, as the
    // script does: left unread, the cookie step dies of a closed pipe.
    const bun = `#!/usr/bin/env bash
printf 'bun %s limit=%s key=%s\\n' "$*" "\${SESSION_COST_LIMIT_USD:-}" "\${${KEY_VARIABLE}:+present}" >>"$STUB_ARGV"
case "$1 $2" in
  "run scripts/lib/execution-settings.ts") cat >"$STUB_ARGV.cookie" ;;
esac
echo " 1 pass"
echo " 0 fail"
`;
    // The API answers at the first look, or with STUB_SILENT_API never, which
    // is waited out without the seconds between two looks.
    const curl = `#!/usr/bin/env bash
[ -z "\${STUB_SILENT_API:-}" ] || exit 7
`;
    const sleep = `#!/usr/bin/env bash
[ -n "\${STUB_SILENT_API:-}" ] || exec /bin/sleep "$@"
`;
    for (const [name, text] of [
      ["docker", docker],
      ["bun", bun],
      ["curl", curl],
      ["sleep", sleep],
    ] as const) {
      await Bun.write(join(stubs, name), text);
      chmodSync(join(stubs, name), 0o755);
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function run(
    name: string,
    env: Record<string, string>,
    args = ["--real-model"],
    bashArgs: string[] = [],
  ) {
    const out = join(dir, name);
    const argv = join(dir, `${name}.argv`);
    const result = Bun.spawnSync(["bash", ...bashArgs, RUN, ...args], {
      cwd: ROOT,
      env: {
        PATH: `${join(dir, "bin")}:${process.env.PATH}`,
        HOME: dir,
        TMPDIR: dir,
        E2E_OUT: out,
        STUB_ARGV: argv,
        AGENT_PLATFORM_DOTENV: join(dir, "no-dotenv"),
        ...env,
      },
    });
    const read = (path: string) => {
      const file = Bun.file(path);
      return file.size > 0 ? file.text() : Promise.resolve("");
    };
    return {
      status: result.exitCode,
      stderr: result.stderr.toString(),
      argv: read(argv),
      out,
    };
  }

  async function recordText(out: string): Promise<string> {
    const texts: string[] = [];
    const walk = (path: string) => {
      for (const item of readdirSync(path, { withFileTypes: true })) {
        if (item.isDirectory()) walk(join(path, item.name));
        else if (item.isFile()) texts.push(join(path, item.name));
      }
    };
    walk(out);
    return (await Promise.all(texts.map((path) => Bun.file(path).text()))).join(
      "\n",
    );
  }

  test("stops before Docker when the key is unset or empty", async () => {
    for (const [name, env] of [
      ["unset", {}],
      ["empty", { [KEY_VARIABLE]: "" }],
    ] as const) {
      const result = run(`no-key-${name}`, env);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(`${KEY_VARIABLE} is unset or empty`);
      expect(await result.argv).toBe("");
    }
    const unknown = run("bad-arg", { [KEY_VARIABLE]: PROBE }, ["--real"]);
    expect(unknown.status).toBe(2);
    expect(await unknown.argv).toBe("");
  });

  test("an API that never answers fails the run before the setup link and any suite", async () => {
    const result = run("silent-api", {
      [KEY_VARIABLE]: PROBE,
      STUB_SILENT_API: "1",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("e2e: the API does not listen");
    const argv = await result.argv;
    expect(argv).toContain(" logs --no-color --tail 50 api");
    expect(argv).not.toContain(" exec -T api ");
    expect(argv).not.toContain("bun test");
  });

  test("runs the real-model suite on the overlay without the key in any argument or record", async () => {
    const result = run("clean", { [KEY_VARIABLE]: PROBE });
    expect(result.status).toBe(0);
    const argv = await result.argv;
    expect(argv).toContain(`-f ${OVERLAY}`);
    expect(argv).toContain(
      "bun test ./tests/e2e/real-model.e2e.ts --timeout 900000",
    );
    // The suite gets no key: it drives the public API only.
    expect(argv).toMatch(/^bun test .* key=$/m);
    expect(argv).not.toContain(PROBE);
    // The key reaches the stored connection on the seed step's stdin, with
    // the owner's session by name.
    expect(await Bun.file(join(dir, "clean.argv.seed")).text()).toBe(
      `cookie=present {"connections":{"anthropic":"${PROBE}"},"repositories":["sample-app"]}\n`,
    );
    const record = await Bun.file(join(result.out, "record.txt")).text();
    expect(record).toContain("command: tests/e2e/run.sh --real-model");
    expect(record).toContain("model: claude-sonnet-5");
    expect(record).toContain("provider_endpoint: https://api.anthropic.com");
    expect(record).toContain("session_cost_limit_usd: 3");
    // The suite compares the session's limit with the one the stack got.
    expect(argv).toMatch(/^bun test .* limit=3 key=$/m);
    expect(record).toMatch(/^tested_sha: [0-9a-f]{40} /m);
    expect(await recordText(result.out)).not.toContain(PROBE);
    expect(result.stderr).not.toContain(PROBE);
  });

  test("saves the worker idle time and the session cost as the owner, without the key, then waits for a scheduler pass begun after it, before any suite", async () => {
    for (const [name, env, settings] of [
      ["settings", {}, '{"worker_idle_sec":120,"session_cost_limit_usd":3}'],
      [
        "settings-shell",
        {
          WORKER_IDLE_TIMEOUT_SEC: "300",
          SESSION_COST_LIMIT_USD: "4",
        },
        '{"worker_idle_sec":300,"session_cost_limit_usd":4}',
      ],
    ] as const) {
      const result = run(name, { [KEY_VARIABLE]: PROBE, ...env });
      expect(result.status).toBe(0);
      const lines = (await result.argv).split("\n");
      const saved = lines.findIndex((line) =>
        line.startsWith(
          `bun run scripts/lib/execution-settings.ts http://127.0.0.1:40000 ${settings} `,
        ),
      );
      expect(saved).toBeGreaterThan(-1);
      expect(lines[saved]).toEndWith(" key=");
      const reads = lines.flatMap((line, at) =>
        line.endsWith(" exec -T scheduler cat /tmp/scheduler-status.json")
          ? [at]
          : [],
      );
      expect(reads).toHaveLength(2);
      const suite = lines.findIndex((line) => line.startsWith("bun test "));
      expect(saved < (reads[0] ?? -1) && (reads[1] ?? -1) < suite).toBe(true);
      // What the owner-cookie step printed, on stdin and in no argument.
      expect(await Bun.file(join(dir, `${name}.argv.cookie`)).text()).toBe(
        " 1 pass\n 0 fail\n",
      );
    }
  });

  test("the conformance stack saves its cost and approval wait, and a shard only the worker idle time", async () => {
    for (const [name, args, settings] of [
      [
        "conformance",
        ["--conformance", "claude_agent_sdk"],
        '{"worker_idle_sec":120,"session_cost_limit_usd":8,"pending_request_ttl_sec":90}',
      ],
      ["shard", ["--shard", "1"], '{"worker_idle_sec":120}'],
    ] as const) {
      // The stubs write no junit file, so only the steps up to the suite
      // are read here.
      const lines = (await run(name, {}, [...args]).argv).split("\n");
      const saved = lines.findIndex((line) =>
        line.startsWith(
          `bun run scripts/lib/execution-settings.ts http://127.0.0.1:40000 ${settings} `,
        ),
      );
      const suite = lines.findIndex((line) => line.startsWith("bun test "));
      expect({ name, saved: saved > -1, first: saved < suite }).toEqual({
        name,
        saved: true,
        first: true,
      });
    }
  });

  test("a limit from the shell reaches the stack, the record and the suite alike", async () => {
    const result = run("shell-limit", {
      [KEY_VARIABLE]: PROBE,
      SESSION_COST_LIMIT_USD: "4",
    });
    expect(result.status).toBe(0);
    expect(await result.argv).toMatch(/^bun test .* limit=4 key=$/m);
    const record = await Bun.file(join(result.out, "record.txt")).text();
    expect(record).toContain("session_cost_limit_usd: 4");
  });

  test("an up-only stack hands the suite its limit through vars.sh", async () => {
    const result = run("up-only", { [KEY_VARIABLE]: PROBE, E2E_UP_ONLY: "1" });
    expect(result.status).toBe(0);
    expect(await result.argv).not.toContain("bun test");
    const vars = await Bun.file(join(result.out, "vars.sh")).text();
    expect(vars).toMatch(/ SESSION_COST_LIMIT_USD="3"$/m);
    expect(vars).toMatch(/ E2E_MODEL_MODE="real"$/m);
  });

  test("takes the key from .env when the shell has none, and the shell's over it", async () => {
    const dotenv = join(dir, "dotenv-run");
    await Bun.write(dotenv, `POSTGRES_DB=other\n${KEY_VARIABLE}="${PROBE}"\n`);
    const result = run("dotenv", { AGENT_PLATFORM_DOTENV: dotenv });
    expect(result.status).toBe(0);
    expect(await result.argv).not.toContain(PROBE);
    expect(await recordText(result.out)).not.toContain(PROBE);
    expect(result.stderr).not.toContain(PROBE);
    // The leak check reads the key the run used, wherever it came from.
    const leak = run("dotenv-leak", {
      AGENT_PLATFORM_DOTENV: dotenv,
      STUB_LEAK: "1",
    });
    expect(leak.status).not.toBe(0);
    expect(leak.stderr).toContain("value is in the record");
    const empty = join(dir, "dotenv-empty");
    await Bun.write(empty, `${KEY_VARIABLE}=\n`);
    const none = run("dotenv-empty", { AGENT_PLATFORM_DOTENV: empty });
    expect(none.status).toBe(2);
    expect(await none.argv).toBe("");
  });

  test.each([
    ["crlf", `${KEY_VARIABLE}=${PROBE}\r\n`],
    ["single-quoted", `${KEY_VARIABLE}='${PROBE}'\n`],
    ["exported", `export ${KEY_VARIABLE}=${PROBE}\n`],
  ])("accepts %s dotenv syntax", async (name, contents) => {
    const dotenv = join(dir, `dotenv-run-${name}`);
    await Bun.write(dotenv, contents);
    const result = run(`dotenv-${name}`, { AGENT_PLATFORM_DOTENV: dotenv });
    expect(result.status).toBe(0);
    expect(await result.argv).not.toContain(PROBE);
    expect(result.stderr).not.toContain(PROBE);
  });

  test.each([
    ["opening", `${KEY_VARIABLE}='${PROBE}\n`],
    ["closing", `${KEY_VARIABLE}=${PROBE}'\n`],
  ])("rejects a dotenv value with only a %s quote", async (name, contents) => {
    const dotenv = join(dir, `dotenv-run-unmatched-${name}`);
    await Bun.write(dotenv, contents);
    const result = run(`dotenv-unmatched-${name}`, {
      AGENT_PLATFORM_DOTENV: dotenv,
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("invalid ANTHROPIC_API_KEY quoting");
    expect(result.stderr).not.toContain(PROBE);
    expect(await result.argv).toBe("");
  });

  test("does not expose shell or dotenv keys under xtrace", async () => {
    const dotenv = join(dir, "dotenv-run-xtrace");
    await Bun.write(dotenv, `${KEY_VARIABLE}='${PROBE}'\n`);
    for (const [name, env] of [
      ["shell", { [KEY_VARIABLE]: PROBE }],
      ["dotenv", { AGENT_PLATFORM_DOTENV: dotenv }],
    ] as const) {
      const result = run(`xtrace-${name}`, env, ["--real-model"], ["-x"]);
      expect(result.status).toBe(0);
      expect(result.stderr).not.toContain(PROBE);
    }
  });

  test("fails, naming the file but not the value, when the key reaches the record", async () => {
    const result = run("leak", { [KEY_VARIABLE]: PROBE, STUB_LEAK: "1" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("value is in the record");
    expect(result.stderr).toContain(join(result.out, "compose.log"));
    expect(result.stderr).not.toContain(PROBE);
  });

  test("CI's shards run each scripted suite exactly once", async () => {
    const suites = async (name: string, args: string[]) => {
      const result = run(name, {}, args);
      expect(result.status).toBe(0);
      const argv = await result.argv;
      const command = /^bun test (.*) --timeout /m.exec(argv)?.[1];
      const record = await Bun.file(join(result.out, "record.txt")).text();
      expect(record).toContain(
        `command: tests/e2e/run.sh${args.map((arg) => ` ${arg}`).join("")}\n`,
      );
      return (command ?? "").split(" ").sort();
    };
    const shards = await Promise.all(
      ["1", "2", "3"].map((n) => suites(`shard-${n}`, ["--shard", n])),
    );
    // Every file of tests/e2e but the paid run's, so a new one needs a shard.
    const files = [...new Bun.Glob("tests/e2e/*.e2e.ts").scanSync(ROOT)]
      .filter((file) => file !== "tests/e2e/real-model.e2e.ts")
      .map((file) => `./${file}`)
      .sort();
    expect(shards.flat().sort()).toEqual(files);
    expect(await suites("unsharded", [])).toEqual(files);
    for (const shard of shards) expect(shard).not.toEqual([""]);
    for (const args of [["--shard", "0"], ["--shard", "4"], ["--shard"]]) {
      const refused = run(`bad-shard-${args.join("")}`, {}, args);
      expect(refused.status).toBe(2);
      expect(await refused.argv).toBe("");
    }
  });

  test("the scripted run keeps its suites on the fake overlay", async () => {
    const result = run("fake", { [KEY_VARIABLE]: PROBE }, []);
    expect(result.status).toBe(0);
    const argv = await result.argv;
    expect(argv).not.toContain(OVERLAY);
    expect(argv).toContain(`-f ${FAKE_MODEL}`);
    expect(argv).toContain(
      "bun test ./tests/e2e/workspace-mcp.e2e.ts ./tests/e2e/alpha-path.e2e.ts ./tests/e2e/db-outage.e2e.ts ./tests/e2e/pause-coverage.e2e.ts ./tests/e2e/workspace-loss.e2e.ts ./tests/e2e/skill-repository.e2e.ts ./tests/e2e/judgment-usage.e2e.ts --timeout 900000",
    );
    const record = await Bun.file(join(result.out, "record.txt")).text();
    expect(record).toContain("command: tests/e2e/run.sh\n");
    expect(record).not.toContain("model:");
    const seed = await Bun.file(join(dir, "fake.argv.seed")).text();
    expect(seed).toContain('"fake-messages":"local-placeholder-key"');
    expect(seed).toContain('"fake-decisions":"local-placeholder-key"');
    expect(seed).not.toContain("mcp_servers");
    expect(seed).not.toContain(PROBE);
  });

  test("every suite path run.sh lists names one file", async () => {
    const script = await Bun.file(RUN).text();
    const paths = script.match(/\.\/tests\/[^\s()"`*]+\.ts\b[^\s()"`]*/g) ?? [];
    expect(paths.length).toBeGreaterThan(5);
    for (const path of paths) {
      expect(await Bun.file(join(ROOT, path)).exists()).toBe(true);
    }
  });
});

describe("local.sh up", () => {
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "real-model-local-"));
    const stubs = join(dir, "bin");
    Bun.spawnSync(["mkdir", "-p", stubs]);
    // Answers what local.sh asks of docker, writing every argument list
    // down. The stack "already publishes" every port, so the port check
    // passes whatever this machine listens on.
    const docker = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$STUB_ARGV"
case "$*" in
  "version --format"*) echo 28.1.0 ;;
  "compose version --short") echo "\${STUB_COMPOSE:-2.39.1}" ;;
  *" config --format json") echo '{"name":"werft","services":{"scheduler":{"environment":{"EXECUTION_INSTALLATION_ID":"local"}}}}' ;;
  *" port api 3000") echo 127.0.0.1:3000 ;;
  "volume ls -q --filter name="*) ;;
  *" ps --format "*)
    for p in 3000 5432 4566 4567 3001; do printf '127.0.0.1:%s->%s/tcp, ' "$p" "$p"; done; echo ;;
esac
`;
    const curl = `#!/usr/bin/env bash
echo '{"status":"ready"}'
`;
    for (const [name, text] of [
      ["docker", docker],
      ["curl", curl],
    ] as const) {
      await Bun.write(join(stubs, name), text);
      chmodSync(join(stubs, name), 0o755);
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function local(
    name: string,
    args: string[],
    env: Record<string, string> = {},
    bashArgs: string[] = [],
  ) {
    const argv = join(dir, `${name}.argv`);
    const result = Bun.spawnSync(["bash", ...bashArgs, LOCAL, ...args], {
      env: {
        PATH: `${join(dir, "bin")}:${process.env.PATH}`,
        HOME: dir,
        STUB_ARGV: argv,
        AGENT_PLATFORM_DOTENV: join(dir, "no-dotenv"),
        ...env,
      },
    });
    const file = Bun.file(argv);
    return {
      status: result.exitCode,
      stderr: result.stderr.toString(),
      argv: file.size > 0 ? await file.text() : "",
    };
  }

  test("starts on the real-model overlay with its connection waiting for a key when the key is unset or empty", async () => {
    for (const [name, env] of [
      ["unset", {}],
      ["empty", { [KEY_VARIABLE]: "" }],
    ] as const) {
      const result = await local(`no-key-up-${name}`, ["up"], env);
      expect(result.status).toBe(0);
      expect(result.stderr).toContain(
        "the stack starts with the anthropic connection waiting for its key",
      );
      expect(result.argv).toContain(`-f ${OVERLAY} up -d --build`);
      expect(result.argv).not.toContain("compose.fake-model.yml");
    }
  });

  test("stops before Docker on an unknown argument", async () => {
    const unknown = await local("bad-arg", ["up", "--real"], {
      [KEY_VARIABLE]: PROBE,
    });
    expect(unknown.status).toBe(2);
    expect(unknown.argv).toBe("");
  });

  test("starts the default project with the overlay, the key in no argument", async () => {
    const result = await local("clean", ["up"], {
      [KEY_VARIABLE]: PROBE,
    });
    expect(result.stderr).not.toContain(PROBE);
    expect(result.status).toBe(0);
    expect(result.argv).toContain(
      `compose --profile apps -f compose.yaml -f ${OVERLAY} up -d --build`,
    );
    expect(result.argv).not.toContain(PROBE);
    expect(result.argv).not.toContain(" -p ");
  });

  test("takes the key from .env when the shell has none", async () => {
    const dotenv = join(dir, "dotenv-local");
    await Bun.write(dotenv, `${KEY_VARIABLE}=${PROBE}\n`);
    const result = await local("dotenv", ["up"], {
      AGENT_PLATFORM_DOTENV: dotenv,
    });
    expect(result.status).toBe(0);
    expect(result.argv).toContain(`-f ${OVERLAY} up -d --build`);
    expect(result.argv).not.toContain(PROBE);
    expect(result.stderr).not.toContain(PROBE);
  });

  test.each([
    ["crlf", `${KEY_VARIABLE}=${PROBE}\r\n`],
    ["single-quoted", `${KEY_VARIABLE}='${PROBE}'\n`],
    ["exported", `export ${KEY_VARIABLE}=${PROBE}\n`],
  ])("accepts %s dotenv syntax", async (name, contents) => {
    const dotenv = join(dir, `dotenv-local-${name}`);
    await Bun.write(dotenv, contents);
    const result = await local(`dotenv-${name}`, ["up"], {
      AGENT_PLATFORM_DOTENV: dotenv,
    });
    expect(result.status).toBe(0);
    expect(result.argv).not.toContain(PROBE);
    expect(result.stderr).not.toContain(PROBE);
  });

  test.each([
    ["opening", `${KEY_VARIABLE}="${PROBE}\n`],
    ["closing", `${KEY_VARIABLE}=${PROBE}"\n`],
  ])("rejects a dotenv value with only a %s quote", async (name, contents) => {
    const dotenv = join(dir, `dotenv-local-unmatched-${name}`);
    await Bun.write(dotenv, contents);
    const result = await local(`dotenv-unmatched-${name}`, ["up"], {
      AGENT_PLATFORM_DOTENV: dotenv,
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("invalid ANTHROPIC_API_KEY quoting");
    expect(result.stderr).not.toContain(PROBE);
    expect(result.argv).toBe("");
  });

  test("does not expose shell or dotenv keys under xtrace", async () => {
    const dotenv = join(dir, "dotenv-local-xtrace");
    await Bun.write(dotenv, `${KEY_VARIABLE}="${PROBE}"\n`);
    for (const [name, env] of [
      ["shell", { [KEY_VARIABLE]: PROBE }],
      ["dotenv", { AGENT_PLATFORM_DOTENV: dotenv }],
    ] as const) {
      const result = await local(`xtrace-${name}`, ["up"], env, ["-x"]);
      expect(result.status).toBe(0);
      expect(result.stderr).not.toContain(PROBE);
    }
  });

  test("refuses a compose that cannot put an overlay on the include", async () => {
    for (const verb of ["up", "reset"]) {
      const result = await local(`old-compose-${verb}`, [verb], {
        [KEY_VARIABLE]: PROBE,
        STUB_COMPOSE: "2.24.5",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        `too old; ${OVERLAY} is an overlay on compose.yaml's include`,
      );
      // A reset that cannot start deletes nothing either.
      expect(result.argv).not.toMatch(/ (up -d|down)/);
    }
  });

  test("--fake-model and down add no real-model overlay", async () => {
    for (const args of [["up", "--fake-model"], ["down"]]) {
      const result = await local(`fake-${args.join("-")}`, args);
      expect(result.status).toBe(0);
      expect(result.argv).toContain("compose --profile apps ");
      expect(result.argv).not.toContain(OVERLAY);
    }
  });
});
