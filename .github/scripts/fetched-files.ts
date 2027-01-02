#!/usr/bin/env bun
/**
 * Keeps the list of files that npm packages download beside the registry when
 * they are installed (a browser, an engine): the address asked for, and the
 * SHA-256 and size of what came.
 *
 *   bun .github/scripts/fetched-files.ts pick --out <plan> --advisories <file>
 *     [--previous <list>] [--newest-only]
 *
 * says what fetched-files-install.ts installs next, and downloads the files
 * written down a week ago once more.
 *
 *   bun .github/scripts/fetched-files.ts settle --out <list> --plan <plan>
 *     --seen <folder> --advisories <file> [--previous <list>]
 *
 * writes the list anew. A line starts as `waiting` and is `listed` once the
 * same bytes came again a week later. Its hash never changes. What could not
 * be done is in `failed` of GITHUB_OUTPUT, and the rest is written all the
 * same.
 */
import { createHash } from "node:crypto";
import { appendFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import {
  type AdvisoryList,
  unpackAdvisoryList,
} from "../../packages/system/src/package-advisories.ts";
import {
  TOOL_PLATFORMS,
  type ToolPlatform,
} from "../../packages/system/src/tools.ts";
import { atMost, sleep } from "./tool-versions.ts";

/**
 * The packages that download nothing when they are installed but have a
 * command that does. One line each: nothing else here knows a tool.
 */
export const COMMANDS: Readonly<Record<string, string>> = {
  playwright: "node_modules/.bin/playwright install",
  electron: "node node_modules/electron/install.js",
};

const REGISTRY = "https://registry.npmjs.org";
/** Copies of what the packages hold: thousands of questions are too many for the registry. */
const COPIES = "https://cdn.jsdelivr.net/npm";
/** A package from here is judged as a package, so it is no line here. */
export const PACKAGE_HOSTS: readonly string[] = [
  "registry.npmjs.org",
  "registry.npmjs.com",
  "registry.yarnpkg.com",
];
/** How many of the most used packages are looked at. */
const MOST_USED = 6_000;
const DAY_MS = 86_400_000;
export const WAIT_MS = 7 * DAY_MS;
const PUBLISHED_WITHIN_MS = 365 * DAY_MS;
/** An install that keeps failing is given up after this many runs. */
const TRIES = 3;
/** What is not downloaded again by then waits for the next run. */
const AGAIN_WITHIN_MS = 40 * 60_000;
const MAX_LIST_BYTES = 16 * 1024 * 1024;

const FORMAT = 1;
const STATES = [
  /** Written down, to be downloaded again a week later. */
  "waiting",
  "listed",
  /** Other bytes came from the address before it was listed. */
  "changed",
  /** The maker's own checksum is of other bytes. */
  "disowned",
  /** Every package it came from is known to be malicious. */
  "withdrawn",
] as const;

export type FetchedFile = {
  sha256: string;
  bytes: number;
  /** When it was written down. */
  at: string;
  state: (typeof STATES)[number];
  /** When it became what `state` says. */
  since: string;
  /** Its maker publishes this hash, in the package or beside the file. */
  vouched: boolean;
  /** The packages that asked for it, as `name@version`. */
  from: string[];
};

export type FetchedFileList = {
  generated_at: string;
  files: Record<string, FetchedFile>;
  /** Installs so far: 0 for one that went well, else how many failed. */
  tried: Record<string, Partial<Record<ToolPlatform, number>>>;
};

/** What one runner's installs asked for. */
export type Seen = {
  platform: ToolPlatform;
  installs: { from: string; ok: boolean }[];
  files: {
    url: string;
    sha256: string;
    bytes: number;
    from: string;
    /** What the maker's checksum says of it; absent without one. */
    maker?: "same" | "other" | undefined;
  }[];
};

export type Ask = {
  name: string;
  /** Run in the folder of the install, after it. */
  command?: string;
  /** Older versions are installed only for a package that downloads. */
  downloads: boolean;
  /** The newest first. */
  versions: string[];
};
export type Plan = {
  installs: Record<ToolPlatform, Ask[]>;
  again: { url: string; sha256: string }[];
};

const NAME = /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/;
const VERSION = /^\d+\.\d+\.\d+[0-9A-Za-z.+-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const HOST = /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isDate = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

/** The two halves of `name@version`, whose name may start with an @. */
const nameOf = (from: string) => from.slice(0, from.lastIndexOf("@"));
const versionOf = (from: string) => from.slice(from.lastIndexOf("@") + 1);

const isPackage = (value: unknown) =>
  typeof value === "string" &&
  NAME.test(nameOf(value)) &&
  VERSION.test(versionOf(value));

/** Whether an address can be a line: one file, over HTTPS, of a named host. */
export function isFileUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2_048) return false;
  const url = URL.parse(value);
  return (
    url !== null &&
    url.href === value &&
    url.origin === `https://${url.hostname}` &&
    url.username === "" &&
    url.password === "" &&
    !value.includes("#") &&
    HOST.test(url.hostname) &&
    !PACKAGE_HOSTS.includes(url.hostname)
  );
}

const isHashed = (value: Record<string, unknown>) =>
  typeof value.sha256 === "string" &&
  SHA256.test(value.sha256) &&
  Number.isSafeInteger(value.bytes) &&
  (value.bytes as number) > 0;

/** What a runner says it saw, without the lines that are not what they have to be. */
export function readSeen(value: unknown): { seen: Seen[]; refused: number } {
  if (
    !isRecord(value) ||
    !TOOL_PLATFORMS.includes(value.platform as ToolPlatform) ||
    !Array.isArray(value.installs) ||
    !Array.isArray(value.files)
  ) {
    return { seen: [], refused: 1 };
  }
  const installs = value.installs.filter(
    (one) =>
      isRecord(one) && isPackage(one.from) && typeof one.ok === "boolean",
  );
  const files = value.files.filter(
    (one) =>
      isRecord(one) &&
      isFileUrl(one.url) &&
      isHashed(one) &&
      isPackage(one.from) &&
      [undefined, "same", "other"].includes(one.maker as string | undefined),
  );
  const given = value.installs.length + value.files.length;
  return {
    seen: [{ platform: value.platform as ToolPlatform, installs, files }],
    refused: given - installs.length - files.length,
  };
}

export const NO_LIST: FetchedFileList = {
  generated_at: new Date(0).toISOString(),
  files: {},
  tried: {},
};

/**
 * The list in a compressed file's bytes. Throws when any of it is not what it
 * has to be: a line left out would be free to come back with another hash.
 */
export function unpackFetchedFiles(packed: Uint8Array): FetchedFileList {
  const value: unknown = JSON.parse(
    gunzipSync(packed, { maxOutputLength: MAX_LIST_BYTES }).toString("utf8"),
  );
  if (
    !isRecord(value) ||
    value.format !== FORMAT ||
    !isDate(value.generated_at) ||
    !isRecord(value.files) ||
    !isRecord(value.tried)
  ) {
    throw new Error("not a list of fetched files");
  }
  for (const [url, line] of Object.entries(value.files)) {
    if (
      !isFileUrl(url) ||
      !isRecord(line) ||
      !isHashed(line) ||
      !isDate(line.at) ||
      !isDate(line.since) ||
      !STATES.includes(line.state as FetchedFile["state"]) ||
      typeof line.vouched !== "boolean" ||
      !Array.isArray(line.from) ||
      !line.from.every(isPackage)
    ) {
      throw new Error(`not a line of the list: ${url}`);
    }
  }
  const { generated_at, files, tried } = value;
  return { generated_at, files, tried } as FetchedFileList;
}

export function packFetchedFiles(
  list: FetchedFileList,
): Uint8Array<ArrayBuffer> {
  const text = new TextEncoder().encode(
    JSON.stringify({ format: FORMAT, ...list }),
  );
  if (text.byteLength > MAX_LIST_BYTES) {
    throw new Error("the list is too large to be read again");
  }
  return Bun.gzipSync(text, { level: 9 });
}

const isDue = ({ state, at }: FetchedFile, now: number) =>
  state === "waiting" && now - Date.parse(at) >= WAIT_MS;

/**
 * The list with what was seen since. A hash that was written down stays,
 * whatever comes from its address later. `failed` says what a person should
 * look at.
 */
export function settled(
  held: FetchedFileList,
  found: {
    plan: Plan;
    seen: readonly Seen[];
    advisories: Pick<AdvisoryList, "malicious">;
    now: number;
  },
): { list: FetchedFileList; failed: string[] } {
  const { files, tried } = structuredClone(held);
  const failed: string[] = [];
  const now = new Date(found.now).toISOString();
  const become = (line: FetchedFile, state: FetchedFile["state"]) => {
    line.state = state;
    line.since = now;
  };
  const differs = (url: string, line: FetchedFile) => {
    if (line.state !== "waiting" && line.state !== "listed") return;
    failed.push(`${url} is not what it was written down as`);
    if (line.state === "waiting") become(line, "changed");
  };

  for (const { platform, installs, files: fetched } of found.seen) {
    const asked = new Set(
      found.plan.installs[platform].flatMap(({ name, versions }) =>
        versions.map((version) => `${name}@${version}`),
      ),
    );
    for (const { from, ok } of installs) {
      if (!asked.has(from)) continue;
      const before = tried[from]?.[platform] ?? 0;
      tried[from] = { ...tried[from], [platform]: ok ? 0 : before + 1 };
    }
    for (const { url, sha256, bytes, from, maker } of fetched) {
      if (!asked.has(from)) continue;
      const line = files[url] ?? {
        sha256,
        bytes,
        at: now,
        state: "waiting",
        since: now,
        vouched: false,
        from: [],
      };
      files[url] = line;
      if (line.sha256 !== sha256) {
        differs(url, line);
        continue;
      }
      if (!line.from.includes(from)) line.from.push(from);
      if (maker === "same") line.vouched = true;
      if (maker === "other" && line.state === "waiting") {
        failed.push(`${url} is not what its maker's checksum says`);
        become(line, "disowned");
      }
    }
  }

  for (const { url, sha256 } of found.plan.again) {
    const line = files[url];
    if (line === undefined || !isDue(line, found.now)) continue;
    if (line.sha256 === sha256) become(line, "listed");
    else differs(url, line);
  }

  const isMalicious = (from: string) =>
    found.advisories.malicious("npm", nameOf(from), versionOf(from)) !== null;
  for (const line of Object.values(files)) {
    if (line.state !== "withdrawn" && line.from.every(isMalicious)) {
      become(line, "withdrawn");
    }
  }

  const same =
    JSON.stringify([held.files, held.tried]) === JSON.stringify([files, tried]);
  return {
    // Nothing new: the file stays as it was, and so does its branch.
    list: same ? held : { generated_at: now, files, tried },
    failed,
  };
}

/** When a registry that said "later" may be asked again, by anyone here. */
let quietUntil = 0;

/**
 * An answer other than "later" (408, 425, 429) and the server's own failures
 * (5xx), which are asked again. One 429 holds every question back.
 */
export async function asked(
  url: string,
  {
    headers = {},
    timeoutMs = 60_000,
    pauseMs = 1_000,
  }: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    pauseMs?: number;
  } = {},
): Promise<Response> {
  for (let tried = 1; ; tried += 1) {
    while (quietUntil > Date.now()) await sleep(quietUntil - Date.now());
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((error: unknown) => String(error));
    if (typeof response !== "string" && !isLater(response.status)) {
      return response;
    }
    const said = typeof response === "string" ? response : response.status;
    if (tried === 10) throw new Error(`${said} for ${url}`);
    const told =
      typeof response === "string"
        ? 0
        : Number(response.headers.get("retry-after") ?? 0) * 1_000;
    const pause = told > 0 ? told : Math.min(pauseMs * 2 ** tried, 120_000);
    if (said === 429) {
      console.error(`${url} says later: ${pause / 1_000} s`);
      quietUntil = Math.max(quietUntil, Date.now() + pause);
    } else await sleep(pause);
  }
}

/** An answer that says nothing of what was asked for. */
export const isLater = (status: number) =>
  status >= 500 || [408, 425, 429].includes(status);

/** A file's bytes as they are, not as a server compresses them on the way. */
export const AS_IT_IS = { "accept-encoding": "identity" };

/** The SHA-256 an address gives now; null when it gives no file. */
export async function sha256At(url: string): Promise<string | null> {
  const response = await asked(url, {
    headers: AS_IT_IS,
    timeoutMs: 10 * 60_000,
  });
  if (!response.ok || response.body === null) return null;
  const hash = createHash("sha256");
  for await (const piece of response.body) hash.update(piece);
  return hash.digest("hex");
}

export type Manifest = {
  name: string;
  version: string;
  scripts?: Record<string, string>;
  gypfile?: boolean | null;
};

/** Whether npm runs anything of the package's own when it installs it. */
export const runsOnInstall = ({ scripts, gypfile }: Manifest): boolean =>
  gypfile === true ||
  ["preinstall", "install", "postinstall"].some((name) => scripts?.[name]);

export type Packument = {
  "dist-tags": { latest?: string };
  versions: Record<string, unknown>;
  time: Record<string, string>;
};

/** The latest version, then the releases of the last year, the newest first. */
export function versionsToTry(
  { "dist-tags": tags, versions, time }: Packument,
  now: number,
): string[] {
  const at = (version: string) => Date.parse(time[version] ?? "");
  const recent = Object.keys(versions)
    .filter(
      (version) =>
        /^\d+\.\d+\.\d+$/.test(version) &&
        now - at(version) < PUBLISHED_WITHIN_MS,
    )
    .sort((a, b) => at(b) - at(a));
  const { latest } = tags;
  return latest === undefined || !VERSION.test(latest)
    ? recent
    : [latest, ...recent.filter((version) => version !== latest)];
}

/** What is left to install of a package on a platform; null for nothing. */
export function askOf(
  name: string,
  versions: readonly string[],
  held: FetchedFileList,
  platform: ToolPlatform,
): Ask | null {
  const left = (version: string | undefined) => {
    const failures = held.tried[`${name}@${version}`]?.[platform];
    return failures === undefined || (failures > 0 && failures < TRIES);
  };
  const downloads =
    name in COMMANDS ||
    Object.values(held.files).some(({ from }) =>
      from.some((one) => nameOf(one) === name),
    );
  const command = COMMANDS[name];
  const asks = downloads || left(versions[0]) ? versions.filter(left) : [];
  return asks.length === 0
    ? null
    : {
        name,
        ...(command === undefined ? {} : { command }),
        downloads,
        versions: asks,
      };
}

const addressOf = (name: string) =>
  `${REGISTRY}/${name.replaceAll("/", "%2f")}`;

/** The names of the most used packages, as `npm-high-impact` orders them. */
async function mostUsed(): Promise<string[]> {
  const about = (await (
    await asked(`${REGISTRY}/npm-high-impact/latest`)
  ).json()) as { dist: { tarball: string } };
  const archive = new Bun.Archive(
    await (await asked(about.dist.tarball)).bytes(),
  );
  const top = await (await archive.files()).get("package/lib/top.js")?.text();
  // Read as text: nothing of a package runs here.
  const names = [...(top ?? "").matchAll(/^\s*'([^']+)',?$/gm)]
    .map(([, name]) => name as string)
    .filter((name) => NAME.test(name));
  if (names.length < MOST_USED) {
    throw new Error(`npm-high-impact names ${names.length} packages`);
  }
  return names.slice(0, MOST_USED);
}

async function pick(
  held: FetchedFileList,
  advisories: AdvisoryList,
  newestOnly: boolean,
): Promise<{ plan: Plan; failed: string[] }> {
  const failed: string[] = [];
  const installs: Plan["installs"] = { "linux-x64": [], "linux-arm64": [] };
  const chosen: string[] = [];
  const unread: string[] = [];
  const names = new Set([...Object.keys(COMMANDS), ...(await mostUsed())]);
  await atMost(24, [...names], async (name) => {
    try {
      let response = await asked(`${COPIES}/${name}/package.json`);
      // It keeps no copy of the largest.
      if (!response.ok) response = await asked(`${addressOf(name)}/latest`);
      // Unpublished since it was counted.
      if (response.status === 404) return;
      if (!response.ok) throw new Error(`${response.status} for ${name}`);
      const manifest = (await response.json()) as Manifest;
      if (!(name in COMMANDS) && !runsOnInstall(manifest)) return;
      const packument = (await (
        await asked(addressOf(name))
      ).json()) as Packument;
      // Every version of it was unpublished.
      if (packument.versions === undefined) return;
      const all = versionsToTry(packument, Date.now()).filter(
        (version) => advisories.malicious("npm", name, version) === null,
      );
      const versions = newestOnly ? all.slice(0, 1) : all;
      for (const platform of TOOL_PLATFORMS) {
        const ask = askOf(name, versions, held, platform);
        if (ask !== null) installs[platform].push(ask);
      }
      chosen.push(
        `| ${name} | ${versions[0] ?? ""} | ${versions.length} | ${TOOL_PLATFORMS.map(
          (platform) =>
            installs[platform].find((ask) => ask.name === name)?.versions
              .length ?? 0,
        ).join(" | ")} |`,
      );
    } catch (error) {
      unread.push(`${name}: ${error}`);
    }
  });
  if (unread.length > 0) {
    failed.push(`${unread.length} packages could not be read`);
    console.error(unread.join("\n"));
  }
  console.log(
    [
      `Of ${names.size} packages, ${chosen.length} run something on install or have a command here`,
      "",
      "| Package | Newest | Versions | To install on x64 | on arm64 |",
      "| --- | --- | --- | --- | --- |",
      ...chosen.sort(),
      "",
    ].join("\n"),
  );

  const again: Plan["again"] = [];
  const until = Date.now() + AGAIN_WITHIN_MS;
  const due = Object.entries(held.files)
    .filter(([, line]) => isDue(line, Date.now()))
    .map(([url]) => url);
  await atMost(8, due, async (url) => {
    if (Date.now() > until) return;
    try {
      const sha256 = await sha256At(url);
      if (sha256 !== null) again.push({ url, sha256 });
    } catch (error) {
      console.error(String(error));
    }
  });
  console.log(`Downloaded again: ${again.length} of ${due.length} files due\n`);
  return { plan: { installs, again }, failed };
}

function described({ files, generated_at }: FetchedFileList): string {
  const packages = new Map<string, FetchedFile[]>();
  for (const line of Object.values(files)) {
    for (const name of new Set(line.from.map(nameOf))) {
      packages.set(name, [...(packages.get(name) ?? []), line]);
    }
  }
  const row = (name: string, lines: readonly FetchedFile[]) =>
    `| ${[
      name,
      lines.length,
      Math.round(lines.reduce((sum, { bytes }) => sum + bytes, 0) / 1e6),
      lines.filter(({ vouched }) => vouched).length,
      ...STATES.map(
        (state) => lines.filter((line) => line.state === state).length,
      ),
    ].join(" | ")} |`;
  return [
    `Fetched files as of ${generated_at}`,
    "",
    `| Package | Files | MB | Vouched for | ${STATES.join(" | ")} |`,
    `| --- |${" --- |".repeat(3 + STATES.length)}`,
    ...[...packages].map(([name, lines]) => row(name, lines)).sort(),
    row("All", Object.values(files)),
    "",
  ].join("\n");
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      previous: { type: "string" },
      advisories: { type: "string" },
      plan: { type: "string" },
      seen: { type: "string" },
      "newest-only": { type: "boolean", default: false },
    },
  });
  const { out, previous, advisories: known, plan, seen: folder } = values;
  if (out === undefined || known === undefined) {
    throw new Error("--out and --advisories are needed");
  }
  const held =
    previous === undefined
      ? NO_LIST
      : unpackFetchedFiles(await Bun.file(previous).bytes());
  const advisories = unpackAdvisoryList(await Bun.file(known).bytes());
  if (advisories === null) throw new Error(`${known} is no advisory list`);

  let failed: string[] = [];
  if (positionals[0] === "pick") {
    const picked = await pick(held, advisories, values["newest-only"]);
    failed = picked.failed;
    await Bun.write(out, JSON.stringify(picked.plan));
  } else if (positionals[0] === "settle" && plan && folder) {
    const given = await Promise.all(
      (await readdir(folder)).map(async (name) =>
        readSeen(
          await Bun.file(join(folder, name))
            .json()
            .catch(() => null),
        ),
      ),
    );
    const refused = given.reduce((sum, one) => sum + one.refused, 0);
    const next = settled(held, {
      plan: (await Bun.file(plan).json()) as Plan,
      seen: given.flatMap(({ seen }) => seen),
      advisories,
      now: Date.now(),
    });
    failed = next.failed;
    if (refused > 0) failed.push(`${refused} lines had another shape`);
    await Bun.write(out, packFetchedFiles(next.list));
    console.log(described(next.list));
  } else throw new Error("pick or settle");

  for (const one of failed) console.error(`::error::${one}`);
  const output = process.env.GITHUB_OUTPUT;
  // Counted, not named: an address is somebody else's words.
  if (output !== undefined) {
    await appendFile(output, `failed=${failed.length || ""}\n`);
  }
}
