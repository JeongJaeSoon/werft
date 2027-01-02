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
 * same bytes came again a week later. Its hash never changes. What an install
 * says of a file counts for as long as none of its packages is known to be
 * malicious. What could not be done is in `failed` of GITHUB_OUTPUT, and the
 * rest is written all the same.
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
/** The packages are picked by then, or without those not read yet. */
const PICKED_WITHIN_MS = 20 * 60_000;
/** What is not downloaded again by then waits for the next run. */
const AGAIN_WITHIN_MS = 40 * 60_000;
const ONE_WITHIN_MS = 5 * 60_000;
const AGAIN_AT_ONCE = 8;
/** Of those, how many from one host. */
const OF_A_HOST = 4;
const MAX_LIST_BYTES = 16 * 1024 * 1024;
const MAX_SEEN_BYTES = 256 * 1024 * 1024;
/**
 * Nothing is added to a list this long. The rest is for what its lines still
 * become, and for what is said against them.
 */
export const FULL_CHARS = 12 * 1024 * 1024;
/** What the installs of one package may add to the list, over all its time. */
export const OF_A_PACKAGE = { files: 5_000, chars: 2 * 1024 * 1024 };
/** About what each takes, beside the names and the address in it. */
const CHARS = { line: 220, evidence: 35, install: 5, place: 7, tried: 40 };

const FORMAT = 1;
const STATES = [
  /** Written down, to be downloaded again a week later. */
  "waiting",
  "listed",
  /** Other bytes came from the address before it was listed. */
  "changed",
  /** The checksum in the one package that downloads it is of other bytes. */
  "disowned",
  /**
   * The same, in some of the packages that download it, or in one there was no
   * room to write down.
   */
  "disputed",
  /** A malicious package was in every install it came from. */
  "withdrawn",
] as const;

export type FetchedFile = {
  sha256: string;
  bytes: number;
  /** When it was written down, or came back after it was withdrawn. */
  at: string;
  state: (typeof STATES)[number];
  /** When it became what `state` says. */
  since: string;
  /** How often it could not be downloaded again. */
  missed?: number;
  /** A checksum differs, in an install there was no room to write down. */
  doubted?: true;
  /** The installs it came from, by their place in the list. */
  from: Evidence[];
};

export type Evidence = {
  install: number;
  /**
   * What the checksum in the package, or beside the file, says of it. Words of
   * an install, for people to read: nothing is listed because of them.
   */
  maker?: "same" | "other";
};

export type FetchedFileList = {
  generated_at: string;
  files: Record<string, FetchedFile>;
  /** The packages of the installs, as `name@version`. */
  packages: string[];
  /**
   * The installs that downloaded a file, each as its packages by their place:
   * the one that was asked for, then those that came with it.
   */
  installs: number[][];
  /** Installs so far: 0 for one that went well, else how many failed. */
  tried: Record<string, Partial<Record<ToolPlatform, number>>>;
};

/** What one runner's installs asked for. */
export type Seen = {
  platform: ToolPlatform;
  /** `with` are the packages that came with it. */
  installs: { from: string; ok: boolean; with: string[] }[];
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
  /** What came of the week-old files; null for one that could not be had. */
  again: { url: string; got: Bytes | null }[];
};
export type Bytes = { sha256: string; bytes: number };

// The oldest packages have capital letters.
const NAME = /^(?:@[\w~][\w.~-]*\/)?[\w~][\w.~-]*$/;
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

export const isPackage = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 300 &&
  NAME.test(nameOf(value)) &&
  VERSION.test(versionOf(value));

/** Whether an address can be a line: one file, over HTTPS, of a named host. */
export function isFileUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2_048) return false;
  const url = URL.parse(value);
  return (
    url !== null &&
    value === `https://${url.hostname}${url.pathname}${url.search}` &&
    HOST.test(url.hostname) &&
    !PACKAGE_HOSTS.includes(url.hostname)
  );
}

const isHashed = (value: Record<string, unknown>) =>
  typeof value.sha256 === "string" &&
  SHA256.test(value.sha256) &&
  Number.isSafeInteger(value.bytes) &&
  (value.bytes as number) > 0;

const isMaker = (value: unknown) =>
  [undefined, "same", "other"].includes(value as string | undefined);

const isPlaceIn = (list: unknown, value: unknown) =>
  Number.isSafeInteger(value) &&
  (value as number) >= 0 &&
  (value as number) < (list as unknown[]).length;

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
      isRecord(one) &&
      isPackage(one.from) &&
      typeof one.ok === "boolean" &&
      Array.isArray(one.with) &&
      one.with.every(isPackage),
  );
  const files = value.files.filter(
    (one) =>
      isRecord(one) &&
      isFileUrl(one.url) &&
      isHashed(one) &&
      isPackage(one.from) &&
      isMaker(one.maker),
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
  packages: [],
  installs: [],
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
    !isRecord(value.tried) ||
    !Array.isArray(value.packages) ||
    !value.packages.every(isPackage) ||
    !Array.isArray(value.installs) ||
    !value.installs.every(
      (one) =>
        Array.isArray(one) &&
        one.length > 0 &&
        one.every((place) => isPlaceIn(value.packages, place)),
    )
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
      !(line.missed === undefined || Number.isSafeInteger(line.missed)) ||
      !(line.doubted === undefined || line.doubted === true) ||
      !Array.isArray(line.from) ||
      !line.from.every(
        (one) =>
          isRecord(one) &&
          isPlaceIn(value.installs, one.install) &&
          isMaker(one.maker),
      )
    ) {
      throw new Error(`not a line of the list: ${url}`);
    }
  }
  const { generated_at, files, packages, installs, tried } = value;
  return { generated_at, files, packages, installs, tried } as FetchedFileList;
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

/** The package an install was asked for, as `name@version`. */
const askedFor = ({ packages, installs }: FetchedFileList, install: number) =>
  packages[installs[install]?.[0] ?? -1] as string;

/** How much each package's installs have added, and room for more. */
function roomIn(list: FetchedFileList, tell: (why: string) => void) {
  let size = JSON.stringify(list).length;
  const taken = new Map<string, { files: number; chars: number }>();
  const add = (name: string, files: number, chars: number) => {
    const own = taken.get(name) ?? { files: 0, chars: 0 };
    taken.set(name, { files: own.files + files, chars: own.chars + chars });
  };
  const ofInstall = (places: readonly unknown[], names: readonly string[]) =>
    CHARS.install +
    places.length * CHARS.place +
    names.reduce((sum, name) => sum + name.length + 3, 0);

  // A name is on the account of the first install it came with.
  const met = new Set<number>();
  list.installs.forEach((places, install) => {
    const names = places
      .filter((place) => !met.has(place))
      .map((place) => list.packages[place] as string);
    for (const place of places) met.add(place);
    add(nameOf(askedFor(list, install)), 0, ofInstall(places, names));
  });
  for (const [url, { from }] of Object.entries(list.files)) {
    from.forEach(({ install }, order) => {
      const line = order === 0 ? CHARS.line + url.length : 0;
      add(nameOf(askedFor(list, install)), 1, CHARS.evidence + line);
    });
  }

  const isFull = (chars: number) => {
    if (size + chars <= FULL_CHARS) return false;
    tell("the list is full");
    return true;
  };
  return {
    forTried(from: string): boolean {
      const chars = CHARS.tried + from.length;
      if (isFull(chars)) return false;
      size += chars;
      return true;
    },
    forFile(
      name: string,
      { url, install }: { url?: string; install?: [string[], string[]] },
    ): boolean {
      const chars =
        CHARS.evidence +
        (url === undefined ? 0 : CHARS.line + url.length) +
        (install === undefined ? 0 : ofInstall(...install));
      if (isFull(chars)) return false;
      const own = taken.get(name) ?? { files: 0, chars: 0 };
      if (
        own.files >= OF_A_PACKAGE.files ||
        own.chars + chars > OF_A_PACKAGE.chars
      ) {
        tell(`${name} downloads more than the list takes of one package`);
        return false;
      }
      add(name, 1, chars);
      size += chars;
      return true;
    },
  };
}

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
  const list = structuredClone(held);
  const { files, packages, installs, tried } = list;
  const failed = new Set<string>();
  const now = new Date(found.now).toISOString();
  const become = (line: FetchedFile, state: FetchedFile["state"]) => {
    line.state = state;
    line.since = now;
  };
  const differs = (url: string, line: FetchedFile) => {
    if (line.state === "changed" || line.state === "withdrawn") return;
    failed.add(`${url} is not what it was written down as`);
    if (line.state !== "listed") become(line, "changed");
  };
  const contradicted = (url: string, from: string) =>
    failed.add(`${url} is not what a checksum in ${from} says`);
  const isMalicious = (one: string) =>
    found.advisories.malicious("npm", nameOf(one), versionOf(one)) !== null;

  const room = roomIn(list, (why) => failed.add(why));
  const places = new Map(packages.map((one, place) => [one, place]));
  const known = new Map(installs.map((one, install) => [one.join(), install]));
  const placeOf = (one: string) => {
    const place = places.get(one) ?? packages.push(one) - 1;
    places.set(one, place);
    return place;
  };

  for (const { platform, installs: ran, files: fetched } of found.seen) {
    const asked = new Set(
      found.plan.installs[platform].flatMap(({ name, versions }) =>
        versions.map((version) => `${name}@${version}`),
      ),
    );
    const packagesOf = new Map(
      ran
        .filter(({ from }) => asked.has(from))
        .map((one) => [
          one.from,
          [one.from, ...new Set([...one.with].sort())].filter(
            (name, order) => order === 0 || name !== one.from,
          ),
        ]),
    );
    const unwell = new Set(
      [...packagesOf].flatMap(([from, all]) =>
        all.some(isMalicious) ? [from] : [],
      ),
    );
    const cut = new Set<string>();
    for (const { url, sha256, bytes, from, maker } of fetched) {
      const all = packagesOf.get(from);
      if (all === undefined) continue;
      const line = files[url];
      if (line !== undefined && line.sha256 !== sha256) {
        if (!unwell.has(from)) differs(url, line);
        continue;
      }
      const fresh = all.filter((one) => !places.has(one));
      const at =
        fresh.length > 0 ? undefined : known.get(all.map(placeOf).join());
      let evidence = line?.from.find(({ install }) => install === at);
      if (evidence === undefined) {
        const fits = room.forFile(nameOf(from), {
          ...(line === undefined ? { url } : {}),
          ...(at === undefined ? { install: [all, fresh] } : {}),
        });
        if (!fits) {
          cut.add(from);
          if (line === undefined || maker !== "other" || unwell.has(from)) {
            continue;
          }
          line.doubted = true;
          if (line.state === "listed") contradicted(url, from);
          continue;
        }
        const own = all.map(placeOf);
        const install = at ?? installs.push(own) - 1;
        known.set(own.join(), install);
        evidence = { install };
        if (line !== undefined) line.from.push(evidence);
        else {
          files[url] = {
            sha256,
            bytes,
            at: now,
            state: "waiting",
            since: now,
            from: [evidence],
          };
        }
      }
      if (maker !== undefined && evidence.maker !== "other") {
        evidence.maker = maker;
        if (maker === "other" && line?.state === "listed") {
          contradicted(url, from);
        }
      }
    }
    for (const { from, ok } of ran) {
      if (!asked.has(from)) continue;
      const before = tried[from]?.[platform];
      if (before === undefined && !room.forTried(from)) continue;
      const count =
        ok && !unwell.has(from) && !cut.has(from) ? 0 : (before ?? 0) + 1;
      tried[from] = { ...tried[from], [platform]: count };
    }
  }

  const sound = installs.map(
    (one) => !one.some((place) => isMalicious(packages[place] as string)),
  );
  for (const [url, line] of Object.entries(files)) {
    if (line.state === "changed") continue;
    const from = line.from.filter(({ install }) => sound[install]);
    if (from.length === 0) {
      if (line.state === "withdrawn") continue;
      become(line, "withdrawn");
      // What is not malicious itself may come without the one that is.
      for (const { install } of line.from) {
        const one = askedFor(list, install);
        if (!isMalicious(one)) delete tried[one];
      }
      continue;
    }
    if (line.state === "listed") continue;
    const names = new Set(
      from.map(({ install }) => nameOf(askedFor(list, install))),
    );
    const state = line.doubted
      ? "disputed"
      : !from.some(({ maker }) => maker === "other")
        ? "waiting"
        : names.size === 1
          ? "disowned"
          : "disputed";
    if (state === line.state) continue;
    if (line.state === "withdrawn") line.at = now;
    become(line, state);
    if (state !== "waiting") {
      failed.add(`${url} is not what its maker's checksum says`);
    }
  }

  for (const { url, got } of found.plan.again) {
    const line = files[url];
    if (line === undefined || !isDue(line, found.now)) continue;
    if (got === null) line.missed = (line.missed ?? 0) + 1;
    else if (got.sha256 !== line.sha256) differs(url, line);
    else {
      if (got.bytes !== line.bytes) {
        failed.add(`${url} is ${got.bytes} bytes, not ${line.bytes}`);
        line.bytes = got.bytes;
      }
      become(line, "listed");
    }
  }

  return {
    // Nothing new: the file stays as it was, and so does its branch.
    list: Bun.deepEquals(list, held) ? held : { ...list, generated_at: now },
    failed: [...failed],
  };
}

/** When a host that said "later" may be asked again, by anyone here. */
const quietUntil = new Map<string, number>();

/**
 * An answer other than "later" (408, 425, 429) and the server's own failures
 * (5xx), which are asked again. One 429 holds back every question to its
 * host. Throws at `until`, or as soon as the host says it is later than that.
 */
export async function asked(
  url: string,
  {
    headers = {},
    timeoutMs = 60_000,
    pauseMs = 1_000,
    until = Date.now() + PICKED_WITHIN_MS,
  }: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    pauseMs?: number;
    until?: number;
  } = {},
): Promise<Response> {
  const { host } = new URL(url);
  let next = 0;
  for (let tried = 1; ; tried += 1) {
    for (;;) {
      const at = Math.max(next, quietUntil.get(host) ?? 0);
      if (Math.max(at, Date.now()) >= until) {
        throw new Error(`no answer in time for ${url}`);
      }
      if (at <= Date.now()) break;
      await sleep(at - Date.now());
    }
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(Math.min(timeoutMs, until - Date.now())),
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
    next = Date.now() + pause;
    if (said === 429) {
      console.error(`${url} says later: ${pause / 1_000} s`);
      quietUntil.set(host, Math.max(quietUntil.get(host) ?? 0, next));
    }
  }
}

/** An answer that says nothing of what was asked for. */
export const isLater = (status: number) =>
  status >= 500 || [408, 425, 429].includes(status);

/** A file's bytes as they are, not as a server compresses them on the way. */
export const AS_IT_IS = { "accept-encoding": "identity" };

/** What an address gives now; null when it gives no file. */
export async function bytesAt(
  url: string,
  until = Date.now() + ONE_WITHIN_MS,
): Promise<Bytes | null> {
  const response = await asked(url, {
    headers: AS_IT_IS,
    timeoutMs: ONE_WITHIN_MS,
    until,
  });
  if (!response.ok || response.body === null) return null;
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const piece of response.body) {
    hash.update(piece);
    bytes += piece.byteLength;
  }
  return { sha256: hash.digest("hex"), bytes };
}

/** The week-old files of a list, those that could not be had before last. */
export const dueIn = ({ files }: FetchedFileList, now: number): string[] =>
  Object.entries(files)
    .filter(([, line]) => isDue(line, now))
    .sort(
      ([, a], [, b]) =>
        (a.missed ?? 0) - (b.missed ?? 0) ||
        Date.parse(a.at) - Date.parse(b.at),
    )
    .map(([url]) => url);

/** Downloads them again, in turn, until the time is over. */
export async function again(
  due: readonly string[],
  { withinMs = AGAIN_WITHIN_MS, oneMs = ONE_WITHIN_MS } = {},
): Promise<Plan["again"]> {
  const until = Date.now() + withinMs;
  const queue = [...due];
  const busy = new Map<string, number>();
  const came: Plan["again"] = [];
  const next = () =>
    queue.findIndex((url) => (busy.get(new URL(url).host) ?? 0) < OF_A_HOST);
  await Promise.all(
    Array.from({ length: AGAIN_AT_ONCE }, async () => {
      // What is left when none is next is for those busy with its host.
      for (let at = next(); at >= 0 && Date.now() < until; at = next()) {
        const [url = ""] = queue.splice(at, 1);
        const { host } = new URL(url);
        busy.set(host, (busy.get(host) ?? 0) + 1);
        const got = await bytesAt(
          url,
          Math.min(until, Date.now() + oneMs),
        ).catch((error: unknown) => {
          console.error(`${url}: ${error}`);
          return null;
        });
        came.push({ url, got });
        busy.set(host, (busy.get(host) ?? 0) - 1);
      }
    }),
  );
  return came;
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
    held.installs.some(
      (_, install) => nameOf(askedFor(held, install)) === name,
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
async function mostUsed(until: number): Promise<string[]> {
  const about = (await (
    await asked(`${REGISTRY}/npm-high-impact/latest`, { until })
  ).json()) as { dist: { tarball: string } };
  const archive = new Bun.Archive(
    await (await asked(about.dist.tarball, { until })).bytes(),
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

export async function pick(
  held: FetchedFileList,
  advisories: Pick<AdvisoryList, "malicious">,
  newestOnly: boolean,
): Promise<{ plan: Plan; failed: string[] }> {
  const failed: string[] = [];
  const installs: Plan["installs"] = { "linux-x64": [], "linux-arm64": [] };
  const chosen: string[] = [];
  const unread: string[] = [];
  const until = Date.now() + PICKED_WITHIN_MS;
  const used = await mostUsed(until).catch((error: unknown) => {
    failed.push(`no list of the most used packages: ${error}`);
    return [];
  });
  const names = new Set([...Object.keys(COMMANDS), ...used]);
  await atMost(24, [...names], async (name) => {
    try {
      let response = await asked(`${COPIES}/${name}/package.json`, { until });
      // It keeps no copy of the largest.
      if (!response.ok)
        response = await asked(`${addressOf(name)}/latest`, { until });
      // Unpublished since it was counted.
      if (response.status === 404) return;
      if (!response.ok) throw new Error(`${response.status} for ${name}`);
      const manifest = (await response.json()) as Manifest;
      if (!(name in COMMANDS) && !runsOnInstall(manifest)) return;
      const packument = (await (
        await asked(addressOf(name), { until })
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

  const due = dueIn(held, Date.now());
  const came = await again(due);
  const had = came.filter(({ got }) => got !== null).length;
  console.log(`Downloaded again: ${had} of ${due.length} files due\n`);
  return { plan: { installs, again: came }, failed };
}

function described(list: FetchedFileList): string {
  const { files, generated_at } = list;
  const packages = new Map<string, FetchedFile[]>();
  for (const line of Object.values(files)) {
    for (const name of new Set(
      line.from.map(({ install }) => nameOf(askedFor(list, install))),
    )) {
      packages.set(name, [...(packages.get(name) ?? []), line]);
    }
  }
  const row = (name: string, lines: readonly FetchedFile[]) =>
    `| ${[
      name,
      lines.length,
      Math.round(lines.reduce((sum, { bytes }) => sum + bytes, 0) / 1e6),
      lines.filter(({ from }) => from.some(({ maker }) => maker === "same"))
        .length,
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
    `${list.installs.length} installs of ${list.packages.length} packages, ${Math.round(JSON.stringify(list).length / 1_000)} KB`,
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
      (await readdir(folder)).map(async (name) => {
        const file = Bun.file(join(folder, name));
        return readSeen(
          file.size > MAX_SEEN_BYTES
            ? null
            : await file.json().catch(() => null),
        );
      }),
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
    for (const [url, { state }] of Object.entries(next.list.files)) {
      if (state === "disputed") {
        console.error(`::warning::${url} waits: its checksums differ`);
      }
    }
  } else throw new Error("pick or settle");

  for (const one of failed) console.error(`::error::${one}`);
  const output = process.env.GITHUB_OUTPUT;
  // Counted, not named: an address is somebody else's words.
  if (output !== undefined) {
    await appendFile(output, `failed=${failed.length || ""}\n`);
  }
}
