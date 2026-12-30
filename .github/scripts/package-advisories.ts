#!/usr/bin/env bun
/**
 * Makes the list the packages route judges installs by, from OSV's exports:
 * every version known to be malicious (OpenSSF's malicious packages), and
 * the versions GitHub's reviewed critical and high advisories name as fixes.
 *
 *   bun .github/scripts/package-advisories.ts --out <file> [--previous <file>] [--take-smaller]
 *
 *   bun .github/scripts/package-advisories.ts --check <file>
 *
 * With `--previous`, a list that lost more than half of what that one held
 * is not written and the run fails; `--take-smaller` is a person saying the
 * loss is real.
 */
import { parseArgs } from "node:util";
import { inflateRawSync } from "node:zlib";
import {
  type AdvisoryLine,
  hasVersionSpans,
  PACKAGE_ECOSYSTEMS,
  type PackageEcosystem,
  packAdvisoryList,
  packageNameKey,
  packageVersionKey,
  packageVersionOrder,
  shrunkTooMuch,
  unpackAdvisoryList,
  writeAdvisoryList,
} from "../../packages/system/src/package-advisories.ts";

const EXPORTS = "https://osv-vulnerabilities.storage.googleapis.com";
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

export const ADVISORY_SOURCES = {
  "MAL-": {
    name: "OpenSSF Malicious Packages",
    license: "Apache-2.0",
    url: "https://github.com/ossf/malicious-packages",
  },
  "GHSA-": {
    name: "GitHub Advisory Database",
    license: "CC-BY-4.0",
    url: "https://github.com/github/advisory-database",
  },
};

/** The files of a zip archive whose names `wanted` takes, zip64 included. */
export function* zipEntries(
  archive: Uint8Array,
  wanted: (name: string) => boolean,
): Generator<{ name: string; body: Buffer }> {
  const zip = Buffer.from(
    archive.buffer,
    archive.byteOffset,
    archive.byteLength,
  );
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0) throw new Error("not a zip archive");
  let count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) {
    const zip64 = Number(zip.readBigUInt64LE(end - 20 + 8));
    count = Number(zip.readBigUInt64LE(zip64 + 32));
    at = Number(zip.readBigUInt64LE(zip64 + 48));
  }
  for (let read = 0; read < count; read++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) {
      throw new Error("the zip archive's directory is broken");
    }
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at +=
      46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (!wanted(name)) continue;
    if (size === 0xffffffff || local === 0xffffffff) {
      throw new Error(`${name} is too large to be an advisory`);
    }
    const start =
      local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const body = zip.subarray(start, start + size);
    yield { name, body: method === 0 ? body : inflateRawSync(body) };
  }
}

type OsvEvent = {
  introduced?: string;
  fixed?: string;
  last_affected?: string;
};
export type OsvAdvisory = {
  id: string;
  summary?: string;
  withdrawn?: string;
  affected?: Array<{
    package?: { ecosystem?: string; name?: string };
    versions?: string[];
    ranges?: Array<{ type?: string; events?: OsvEvent[] }>;
  }>;
  database_specific?: { github_reviewed?: boolean; severity?: string };
};

/** `[from, to)` pairs of a range's events; no `to` is everything after. */
function spansOf(events: readonly OsvEvent[]) {
  const spans: { from: string; before?: string; through?: string }[] = [];
  for (const { introduced, fixed, last_affected } of events) {
    if (introduced !== undefined) spans.push({ from: introduced });
    const last = spans.at(-1);
    if (last === undefined) continue;
    if (fixed !== undefined) last.before = fixed;
    if (last_affected !== undefined) last.through = last_affected;
  }
  return spans;
}

/** The list's lines an advisory gives for the packages of `ecosystem`. */
export function linesOf(
  advisory: OsvAdvisory,
  ecosystem: PackageEcosystem,
): AdvisoryLine[] {
  if (advisory.withdrawn !== undefined) return [];
  const malicious = advisory.id.startsWith("MAL-");
  const reviewedFix =
    advisory.id.startsWith("GHSA-") &&
    advisory.database_specific?.github_reviewed === true &&
    ["CRITICAL", "HIGH"].includes(advisory.database_specific.severity ?? "");
  if (!malicious && !reviewedFix) return [];
  const lines: AdvisoryLine[] = [];
  for (const {
    package: named,
    versions = [],
    ranges = [],
  } of advisory.affected ?? []) {
    if (named?.ecosystem !== ecosystem || !named.name) continue;
    const about = {
      ecosystem,
      name: packageNameKey(ecosystem, named.name),
      id: advisory.id,
    };
    const key = (version: string) => packageVersionKey(ecosystem, version);
    const spans = ranges
      .filter((range) => range.type !== "GIT")
      .flatMap((range) => spansOf(range.events ?? []));
    if (!malicious) {
      for (const span of spans) {
        if (span.before === undefined) continue;
        const [from, before] = [key(span.from), key(span.before)];
        lines.push({
          ...about,
          kind: "fix",
          version: before,
          flaw: {
            severity:
              advisory.database_specific?.severity === "CRITICAL"
                ? "critical"
                : "high",
            affected: hasVersionSpans(ecosystem)
              ? [`>=${span.from === "0" ? "0.0.0-0" : from} <${before}`]
              : [...new Set(versions.map(key))].filter(
                  (version) =>
                    (span.from === "0" ||
                      packageVersionOrder(ecosystem, version, from) >= 0) &&
                    packageVersionOrder(ecosystem, version, before) < 0,
                ),
            summary: (advisory.summary ?? "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 200),
          },
        });
      }
      continue;
    }
    const every = spans.some(
      (span) =>
        span.from === "0" &&
        span.before === undefined &&
        span.through === undefined,
    );
    const between = hasVersionSpans(ecosystem)
      ? spans.map(({ from, before, through }) => {
          const until =
            before !== undefined
              ? ` <${key(before)}`
              : through !== undefined
                ? ` <=${key(through)}`
                : "";
          return `>=${from === "0" ? "0.0.0-0" : key(from)}${until}`;
        })
      : [];
    lines.push({
      ...about,
      kind: "malicious",
      versions: every
        ? ["*"]
        : [...new Set([...versions.map(key), ...between])],
    });
  }
  return lines;
}

async function exportOf(ecosystem: PackageEcosystem): Promise<Uint8Array> {
  const url = `${EXPORTS}/${ecosystem}/all.zip`;
  for (let tried = 1; ; tried++) {
    try {
      const answer = await fetch(url, {
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
      return new Uint8Array(await answer.arrayBuffer());
    } catch (error) {
      if (tried === 3) throw error;
      await Bun.sleep(tried * 10_000);
    }
  }
}

export async function* advisoryLines(
  archiveOf: (ecosystem: PackageEcosystem) => Promise<Uint8Array>,
): AsyncGenerator<AdvisoryLine> {
  for (const ecosystem of PACKAGE_ECOSYSTEMS) {
    const wanted = (name: string) => /^(?:MAL|GHSA)-.*\.json$/.test(name);
    for (const { body } of zipEntries(await archiveOf(ecosystem), wanted)) {
      yield* linesOf(JSON.parse(body.toString("utf8")), ecosystem);
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      previous: { type: "string" },
      "take-smaller": { type: "boolean", default: false },
      check: { type: "string" },
    },
  });
  if (values.check !== undefined) {
    const list = unpackAdvisoryList(
      new Uint8Array(await Bun.file(values.check).arrayBuffer()),
    );
    if (list === null || list.header.malicious.npm === 0) {
      throw new Error(`${values.check} is not a package advisory list`);
    }
    console.log(JSON.stringify(list.header));
    process.exit(0);
  }
  if (values.out === undefined) throw new Error("--out <file> is needed");
  const lines: AdvisoryLine[] = [];
  for await (const line of advisoryLines(exportOf)) lines.push(line);
  const packed = packAdvisoryList(
    writeAdvisoryList(lines, {
      generated_at: new Date().toISOString(),
      sources: ADVISORY_SOURCES,
    }),
  );
  const made = unpackAdvisoryList(packed);
  if (made === null) throw new Error("the list made does not read back");
  const { malicious, fixes } = made.header;
  console.log(JSON.stringify({ bytes: packed.byteLength, malicious, fixes }));
  if (values.previous !== undefined) {
    const previous = unpackAdvisoryList(
      new Uint8Array(await Bun.file(values.previous).arrayBuffer()),
    );
    if (previous === null) throw new Error("the previous list does not read");
    if (
      !values["take-smaller"] &&
      shrunkTooMuch(previous.header.malicious, malicious)
    ) {
      throw new Error(
        `the list lost more than half of the previous one's: ${JSON.stringify(previous.header.malicious)}`,
      );
    }
  }
  await Bun.write(values.out, packed);
}
