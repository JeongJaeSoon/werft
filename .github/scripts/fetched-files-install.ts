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
import { isPackage, type Plan, type Seen } from "./fetched-files.ts";
import type { Note } from "./fetched-files-proxy.ts";
import { atMost, sleep } from "./tool-versions.ts";

const AT_ONCE = 4;
const INSTALL_WITHIN = "600";
/** No install starts after this; the rest is the next run's. */
const WITHIN_MS = 70 * 60_000;

const HASH =
  "(?:[0-9a-f]{128}|[0-9a-f]{64}|[A-Za-z0-9+/]{86}==|[A-Za-z0-9+/]{43}=)";
/** What is between a file's name and its hash, in a list or a table. */
const BETWEEN = `["'\\x60()\\s:=*,{]{1,80}`;
const HASH_KEY = "(?:sha|hash|check|digest|integrity)[\\w-]{0,20}";
const NAME_KEY = "(?:file|name|path|url|src)[\\w-]{0,20}";

/**
 * What the maker's words say of a file: whether its hash is in them, or
 * another is given for its name; undefined when they say nothing of it. The
 * files that came with it are asked only when the packages say nothing.
 */
export function saidOf(
  file: { url: string; sha256: string; sha512: string },
  /** From the packages. */
  words: string,
  /** The short files that came with it, by address. */
  beside: ReadonlyMap<string, string>,
): "same" | "other" | undefined {
  const hex = [file.sha256, file.sha512];
  const base64 = hex.map((one) => Buffer.from(one, "hex").toString("base64"));
  const name = nameOf(file.url);
  const named = `${RegExp.escape(name)}(?![\\w.-])`;
  const given = new RegExp(
    [
      `(?<![\\w.-])${named}${BETWEEN}(?:${HASH_KEY}${BETWEEN})?(?:sha(?:256|512)[-:])?${HASH}(?![\\w+/])`,
      `(?<![\\w+/])${HASH}${BETWEEN}(?:${NAME_KEY}${BETWEEN})?(?:[^\\s"']{0,200}/)?${named}`,
    ].join("|"),
    "i",
  );
  const saidIn = (text: string) => {
    const lower = text.toLowerCase();
    if (
      hex.some((one) => lower.includes(one)) ||
      base64.some((one) => text.includes(one))
    ) {
      return "same";
    }
    return name !== "" && given.test(text) ? "other" : undefined;
  };
  const said = saidIn(words) ?? saidIn([...beside.values()].join("\n"));
  if (said !== undefined) return said;
  // A file of its own may hold the hash and nothing else.
  const alone = [...beside].some(
    ([url, text]) =>
      url.startsWith(`${file.url}.`) &&
      new RegExp(`^${HASH}$`).test(text.trim()),
  );
  return alone ? "other" : undefined;
}

function nameOf(url: string): string {
  const name = new URL(url).pathname.split("/").at(-1) ?? "";
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

type Locked = {
  name?: string;
  version?: string;
  os?: string[];
  cpu?: string[];
  libc?: string[];
};

/** The packages a lock file installs on a platform, as `name@version`. */
export function packagesIn(
  lock: { packages: Record<string, Locked> },
  arch: string,
): string[] {
  const suits = (named: string[] | undefined, own: string) =>
    named === undefined ||
    named.includes(own) ||
    (named.some((one) => one.startsWith("!")) && !named.includes(`!${own}`));
  const all = Object.entries(lock.packages).flatMap(([folder, one]) =>
    folder !== "" &&
    suits(one.os, "linux") &&
    suits(one.cpu, arch) &&
    suits(one.libc, "glibc")
      ? [`${one.name ?? folder.split("node_modules/").at(-1)}@${one.version}`]
      : [],
  );
  const odd = all.find((one) => !isPackage(one));
  if (odd !== undefined) throw new Error(`not a package: ${odd}`);
  return [...new Set(all)];
}

/** Runs in the container: $1 is the package. Nothing of a package runs. */
const LOCK = `
cd /workspace && npm init -y >/dev/null || exit 1
npm install "$1" --ignore-scripts --allow-git=none --no-audit --no-fund >&2 || exit 1
head -c 16000000 package-lock.json
`;

const MOST_WORDS = 64_000_000;
/**
 * Runs in the container: every text file under $2 that has one of the lines
 * of $1 in it, whole. Nothing found is no failure; a file that cannot be read
 * is.
 */
export const WORDS = `
set -o pipefail
{ LC_ALL=C grep -rlIiF --null -e "$1" "$2" || [ $? = 1 ]; } |
  xargs -0 sh -c 'for one in "$@"; do cat "$one" && printf "\\n;\\n" || exit 1; done' all |
  head -c ${MOST_WORDS + 1}
`;

/** What is in a text that says something of one of the files, a line each. */
export const lookedFor = (
  files: readonly { url: string; sha256: string; sha512: string }[],
): string =>
  files
    .flatMap(({ url, sha256, sha512 }) => [
      nameOf(url),
      ...[sha256, sha512].flatMap((hex) => [
        hex,
        Buffer.from(hex, "hex").toString("base64"),
      ]),
    ])
    .filter((one) => one !== "")
    .join("\n");

/** Runs in the container: $1 is the package, $2 the command after it. */
const INSTALL = `
cd /workspace || exit 1
npm install "$1" --ignore-scripts=false --foreground-scripts --no-audit --no-fund || exit 1
[ -z "$2" ] || sh -c "$2"
`;

async function install(
  id: string,
  from: string,
  command: string,
  { image, ca }: { image: string; ca: string },
): Promise<Pick<Seen, "files"> & { ok: boolean; with: string[]; log: string }> {
  const inside =
    `--user 1000:1000 --cap-drop ALL --security-opt no-new-privileges --memory 3g --pids-limit 1024`.split(
      " ",
    );
  // The packages as they came, where no install script gets to.
  const asTheyCame = `${id}-packages:/workspace`;
  try {
    await $`docker network create --internal ${id}`.quiet();
    await $`docker create --name ${id}-proxy --memory 1g --pids-limit 1024 --volume ${resolve(import.meta.dir, "../..")}:/repo:ro --volume ${ca}:/ca:ro --workdir /repo --entrypoint bun ${image} .github/scripts/fetched-files-proxy.ts /ca 8080`.quiet();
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
    const run = [
      ...`docker run --rm --name ${id} --network ${id} --log-driver none`.split(
        " ",
      ),
      ...inside,
      ...`--volume ${ca}/ca.crt:/ca.crt:ro`.split(" "),
      ...env,
    ];
    const shell = ["--entrypoint", "sh", image, "-c"];
    // Read before any of them runs, which could write what it likes.
    const lock =
      await $`timeout --kill-after 10 120 ${run} --volume ${asTheyCame} ${shell} ${LOCK} lock ${from}`.quiet();
    const packages = packagesIn(
      lock.json(),
      process.arch === "arm64" ? "arm64" : "x64",
    ).filter((one) => one !== from);
    const ran =
      await $`bash -c ${'set -o pipefail; "$@" 2>&1 | tail -c 2000'} run timeout --kill-after 10 ${INSTALL_WITHIN} ${run} --volume ${id}:/workspace ${shell} ${INSTALL} install ${from} ${command}`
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
      const found =
        await $`timeout --kill-after 10 120 docker run --rm --name ${id} --network none ${inside} --volume ${asTheyCame}:ro --entrypoint bash ${image} -c ${WORDS} words ${lookedFor(files)} /workspace/node_modules`.quiet();
      if (found.stdout.byteLength > MOST_WORDS) {
        throw new Error("the packages say too much of the files to be read");
      }
      words = found.text();
    }
    const beside = new Map(
      files.flatMap(({ url, text }) =>
        text === undefined ? [] : [[url, text] as const],
      ),
    );
    return {
      ok: ran.exitCode === 0 && unanswered.length === 0,
      with: packages,
      log: [
        ran.exitCode === 0 ? "" : `exit ${ran.exitCode}: ${ran.text()}`,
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
    await $`docker volume rm ${id} ${id}-packages`.quiet().nothrow();
    await $`docker network rm ${id}`.quiet().nothrow();
  }
}

/** Whatever it was, it is this install's alone, and counts as its failure. */
export const failedInstall = (error: unknown) => ({
  ok: false,
  with: [],
  files: [],
  log: [
    String(error),
    String((error as { stderr?: unknown }).stderr ?? "").slice(-2_000),
  ].join("\n"),
});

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
    const {
      ok,
      log,
      files,
      with: others,
    } = await install(`fetched-files-${started}`, from, command ?? "", {
      image,
      ca,
    }).catch(failedInstall);
    seen.installs.push({ from, ok, with: others });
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
