#!/usr/bin/env bun
/**
 * Installs what a plan (fetched-files.ts) names for this machine's platform
 * and writes down what the installs download beside the registry.
 *
 *   bun .github/scripts/fetched-files-install.ts --plan <file> --image <worker image> --out <file>
 *
 * It runs strangers' install scripts, so only on a runner that holds nothing
 * and is thrown away: each in a container of the worker image on a network of
 * its own, whose one way out is fetched-files-proxy.ts.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { $ } from "bun";
import type { Plan, Seen } from "./fetched-files.ts";
import type { Note } from "./fetched-files-proxy.ts";
import { atMost, sleep } from "./tool-versions.ts";

const AT_ONCE = 4;
const INSTALL_WITHIN = "600";
/** No install starts after this; the rest is the next run's. */
const WITHIN_MS = 70 * 60_000;

const HASH =
  "(?:[0-9a-f]{128}|[0-9a-f]{64}|[A-Za-z0-9+/]{86}==|[A-Za-z0-9+/]{43}=)";

/**
 * What the maker's words say of a file: whether its hash is in them, or
 * another is given for its name; undefined when they say nothing of it.
 */
export function saidOf(
  file: { url: string; sha256: string; sha512: string },
  words: string,
  /** The short files that came with it, by address. */
  beside: ReadonlyMap<string, string>,
): "same" | "other" | undefined {
  const all = [words, ...beside.values()].join("\n");
  const own = [file.sha256, file.sha512].flatMap((hex) => [
    hex,
    Buffer.from(hex, "hex").toString("base64"),
  ]);
  if (own.some((hash) => all.includes(hash))) return "same";
  const name = RegExp.escape(nameOf(file.url));
  const given = new RegExp(
    `(?<![\\w.-])${name}["')\\s:=*,]{1,12}(?:sha(?:256|512)[-:])?${HASH}(?![\\w+/])|(?<![\\w+/])${HASH}["'\\s*,:]{1,12}(?:\\./)?${name}(?![\\w.-])`,
  ).test(all);
  // A file of its own may hold the hash and nothing else.
  const alone = [...beside].some(
    ([url, text]) =>
      url.startsWith(`${file.url}.`) &&
      new RegExp(`^${HASH}$`).test(text.trim()),
  );
  return given || alone ? "other" : undefined;
}

const nameOf = (url: string) =>
  decodeURIComponent(new URL(url).pathname.split("/").at(-1) ?? "");

/** Runs in the container: $1 is the package, $2 the command after it. */
const INSTALL = `
cd /workspace && npm init -y >/dev/null || exit 1
npm install "$1" --ignore-scripts=false --foreground-scripts --no-audit --no-fund || exit 1
[ -z "$2" ] || sh -c "$2"
`;

async function install(
  id: string,
  from: string,
  command: string,
  { image, ca }: { image: string; ca: string },
): Promise<Pick<Seen, "files"> & { ok: boolean; log: string }> {
  const inside =
    `--user 1000:1000 --cap-drop ALL --security-opt no-new-privileges --memory 3g --pids-limit 1024 --volume ${id}:/workspace`.split(
      " ",
    );
  try {
    await $`docker network create --internal ${id}`.quiet();
    await $`docker create --name ${id}-proxy --volume ${resolve(import.meta.dir, "../..")}:/repo:ro --volume ${ca}:/ca:ro --workdir /repo --entrypoint bun ${image} .github/scripts/fetched-files-proxy.ts /ca 8080`.quiet();
    await $`docker network connect --alias proxy ${id} ${id}-proxy`.quiet();
    await $`docker start ${id}-proxy`.quiet();
    for (let tried = 0; tried < 50; tried += 1) {
      const up =
        await $`docker exec ${id}-proxy bash -c ${"exec 3<>/dev/tcp/127.0.0.1/8080"}`
          .quiet()
          .nothrow();
      if (up.exitCode === 0) break;
      await sleep(200);
    }

    const proxy = "http://proxy:8080";
    const env = Object.entries({
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      http_proxy: proxy,
      https_proxy: proxy,
      NODE_USE_ENV_PROXY: "1",
      ELECTRON_GET_USE_PROXY: "1",
      NODE_EXTRA_CA_CERTS: "/ca.crt",
      SSL_CERT_FILE: "/ca.crt",
      GIT_SSL_CAINFO: "/ca.crt",
      REQUESTS_CA_BUNDLE: "/ca.crt",
      npm_config_update_notifier: "false",
    }).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
    const ran =
      await $`timeout --kill-after 10 ${INSTALL_WITHIN} docker run --rm --name ${id} --network ${id} ${inside} --volume ${ca}/ca.crt:/ca.crt:ro ${env} --entrypoint sh ${image} -c ${INSTALL} install ${from} ${command} 2>&1`
        .quiet()
        .nothrow();
    await $`docker rm --force ${id}`.quiet().nothrow();
    await $`docker stop --time 2 ${id}-proxy`.quiet();
    const said = await $`docker logs ${id}-proxy`.quiet();
    const notes = said
      .text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Note);
    const files = notes.filter((note) => "sha256" in note);
    const unanswered = notes.filter((note) => "unanswered" in note);

    let words = "";
    if (files.length > 0) {
      const near = files.flatMap(({ url, sha256, sha512 }) => [
        sha256,
        sha512,
        ...[sha256, sha512].map((hex) =>
          RegExp.escape(Buffer.from(hex, "hex").toString("base64")),
        ),
        ...(nameOf(url) === ""
          ? []
          : [`.{0,160}${nameOf(url).replace(/[^\w-]/g, "\\$&")}.{0,160}`]),
      ]);
      // In a container of its own: what the install left may not touch it.
      words =
        await $`docker run --rm --network none ${inside}:ro --entrypoint sh ${image} -c ${'grep -rhIoE "$1" /workspace/node_modules | head -c 4000000'} words ${near.join("|")}`
          .quiet()
          .nothrow()
          .text();
    }
    const beside = new Map(
      files.flatMap(({ url, text }) =>
        text === undefined ? [] : [[url, text] as const],
      ),
    );
    return {
      ok: ran.exitCode === 0 && unanswered.length === 0,
      log: [
        ran.exitCode === 0
          ? ""
          : `exit ${ran.exitCode}: ${ran.text().slice(-2_000)}`,
        said.stderr.toString().slice(-2_000),
        ...unanswered.map(({ url, unanswered }) => `${url}: ${unanswered}`),
      ].join("\n"),
      files: files.map((file) => ({
        url: file.url,
        sha256: file.sha256,
        bytes: file.bytes,
        from,
        maker: saidOf(file, words, beside),
      })),
    };
  } finally {
    await $`docker rm --force --volumes ${id} ${id}-proxy`.quiet().nothrow();
    await $`docker volume rm ${id}`.quiet().nothrow();
    await $`docker network rm ${id}`.quiet().nothrow();
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      plan: { type: "string" },
      image: { type: "string" },
      out: { type: "string" },
    },
  });
  const { plan, image, out } = values;
  if (!plan || !image || !out) throw new Error("--plan, --image and --out");
  const platform = process.arch === "arm64" ? "linux-arm64" : "linux-x64";
  const asks = ((await Bun.file(plan).json()) as Plan).installs[platform];

  const ca = await mkdtemp(join(tmpdir(), "ca-"));
  await $`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=fetched-files-ca -addext basicConstraints=critical,CA:TRUE -keyout ${ca}/ca.key -out ${ca}/ca.crt`.quiet();
  // The proxy's user is not this one. The installs are handed ca.crt alone.
  await $`chmod -R a+rX ${ca}`;

  const seen: Seen = { platform, installs: [], files: [] };
  const downloads = new Set(
    asks.filter((ask) => ask.downloads).map(({ name }) => name),
  );
  const until = Date.now() + WITHIN_MS;
  let started = 0;
  const run = async (
    { name, command }: Plan["installs"]["linux-x64"][number],
    version: string,
  ) => {
    if (Date.now() > until) return;
    const from = `${name}@${version}`;
    started += 1;
    const begun = Date.now();
    const { ok, log, files } = await install(
      `fetched-files-${started}`,
      from,
      command ?? "",
      { image, ca },
    );
    seen.installs.push({ from, ok });
    seen.files.push(...files);
    if (files.length > 0) downloads.add(name);
    // A stranger's words: the runner is not to take them for its own commands.
    const word = crypto.randomUUID();
    console.log(
      [
        `::stop-commands::${word}`,
        `${from} ${ok ? "ok" : "FAILED"} in ${Math.round((Date.now() - begun) / 1_000)} s`,
        ...files.map(
          ({ url, bytes, maker }) =>
            `  ${url} ${bytes} bytes${maker === undefined ? "" : `, maker: ${maker}`}`,
        ),
        log.replace(/^/gm, "  | "),
        `::${word}::`,
      ].join("\n"),
    );
  };
  // The newest of each says whether the older ones are worth it.
  await atMost(AT_ONCE, asks, (ask) => run(ask, ask.versions[0] as string));
  const older = asks
    .filter(({ name }) => downloads.has(name))
    .flatMap((ask) =>
      ask.versions.slice(1).map((version, age) => ({ ask, version, age })),
    )
    .sort((a, b) => a.age - b.age);
  await atMost(AT_ONCE, older, ({ ask, version }) => run(ask, version));
  await Bun.write(out, JSON.stringify(seen));
  const left = older.length + asks.length - started;
  console.log(
    `${started} installs, ${seen.files.length} files, ${left} installs left for the next run`,
  );
}
