/**
 * Gives the chart main published its release's version:
 * `bun .github/scripts/chart-release.ts <chart dir> <out dir> <values file>`,
 * with RELEASE_REF=refs/tags/vX.
 *
 * The chart was installed and upgraded to as it is, so only the two lines of
 * Chart.yaml that name a version may change. The package is read back and held
 * to that, file by file, and so is what each of the two renders with
 * <values file>. Anything else that differs fails.
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { must } from "../../scripts/lib/newest-release.ts";
import { chartVersion } from "./chart-package.ts";

const NAME = "werft";
type Versions = { version: string; appVersion: string };

/** The versions in Chart.yaml, and its other lines. */
function versionsIn(chartYaml: string): Versions & { rest: string } {
  const rest: string[] = [];
  const found: Partial<Versions> = {};
  for (const line of chartYaml.split("\n")) {
    const [, key, value] =
      /^(version|appVersion): "?([^"\s]+)"?$/.exec(line) ?? [];
    if (key === undefined || value === undefined) rest.push(line);
    else if (key in found) throw new Error(`Chart.yaml has two lines ${key}`);
    else found[key as keyof Versions] = value;
  }
  const { version, appVersion } = found;
  if (version === undefined || appVersion === undefined) {
    throw new Error("Chart.yaml does not name its versions");
  }
  return { version, appVersion, rest: rest.join("\n") };
}

const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((path) => !statSync(join(dir, path)).isDirectory())
    .sort();

/** Why `released` is not `main` under another version: nothing when it is. */
export function chartDifferences(main: string, released: string): string[] {
  const [before, after] = [filesIn(main), filesIn(released)];
  const read = (dir: string, path: string) => readFileSync(join(dir, path));
  return [
    ...before.filter((path) => !after.includes(path)),
    ...after.filter((path) => !before.includes(path)),
    ...before.filter((path) => {
      if (!after.includes(path)) return false;
      const [a, b] = [read(main, path), read(released, path)];
      return path === "Chart.yaml"
        ? versionsIn(`${a}`).rest !== versionsIn(`${b}`).rest
        : !a.equals(b);
    }),
  ];
}

/**
 * The lines `after` renders that `before` does not once it is renamed.
 * `again` is a second render of what rendered `before`: a line the two do not
 * share is made at random (audit-export-key.yaml's key), and no render of it
 * says anything of the chart.
 */
export function renderDifferences(
  before: string,
  again: string,
  after: string,
  from: Versions,
  to: Versions,
): string[] {
  // The version first: it holds the other one's text.
  const renamed = before
    .replaceAll(from.version, to.version)
    .replaceAll(from.appVersion, to.appVersion)
    .split("\n");
  const [steady, first] = [again.split("\n"), before.split("\n")];
  const lines = after.split("\n");
  return Array.from(
    { length: Math.max(renamed.length, lines.length) },
    (_, i) =>
      renamed[i] === lines[i] ||
      (steady[i] !== first[i] && lines[i] !== undefined)
        ? []
        : [`${i + 1}: ${lines[i] ?? "(no line)"}`],
  ).flat();
}

function main(chartDir: string, outDir: string, values: string, ref: string) {
  const [tgz, ...more] = readdirSync(chartDir).filter((name) =>
    name.endsWith(".tgz"),
  );
  if (tgz === undefined || more.length > 0) {
    throw new Error(`${chartDir} does not hold one chart package`);
  }
  const work = mkdtempSync(join(tmpdir(), "chart-release-"));
  const unpack = (file: string, name: string) => {
    const dir = join(work, name);
    mkdirSync(dir);
    must("tar", ["-xzf", file, "-C", dir], work);
    return join(dir, NAME);
  };
  const versionsOf = (dir: string) =>
    versionsIn(readFileSync(join(dir, "Chart.yaml"), "utf8"));
  const render = (dir: string) =>
    must("helm", ["template", NAME, dir, "-f", values], process.cwd());

  const before = unpack(join(chartDir, tgz), "main");
  const from = versionsOf(before);
  const to = chartVersion({
    ref,
    sha: "",
    chartYamlVersion: "0.0.0",
    chartName: NAME,
  });
  mkdirSync(outDir, { recursive: true });
  must(
    "helm",
    [
      ...["package", before, "--destination", outDir],
      ...["--version", to.version, "--app-version", to.appVersion],
    ],
    process.cwd(),
  );
  const made = join(outDir, `${NAME}-${to.version}.tgz`);
  const after = unpack(made, "release");
  const stamped = versionsOf(after);
  if (stamped.version !== to.version || stamped.appVersion !== to.appVersion) {
    throw new Error(`${made} names ${stamped.version}, ${stamped.appVersion}`);
  }
  const files = chartDifferences(before, after);
  if (files.length > 0) {
    throw new Error(`the release's chart differs in ${files.join(", ")}`);
  }
  const lines = renderDifferences(
    render(before),
    render(before),
    render(after),
    from,
    to,
  );
  if (lines.length > 0) {
    throw new Error(
      `the release's chart renders other lines:\n${lines.join("\n")}`,
    );
  }
  // The same values alone, as chart-package.ts puts them next to the package.
  cpSync(
    join(chartDir, tgz.replace(/\.tgz$/, ".values.yaml")),
    made.replace(/\.tgz$/, ".values.yaml"),
  );
  console.log(
    `${made} is ${tgz} under ${to.version}: ${filesIn(after).length} files and the render are the same`,
  );
}

if (import.meta.main) {
  const [chartDir, outDir, values] = process.argv.slice(2);
  const ref = process.env.RELEASE_REF;
  if (!chartDir || !outDir || !values || !ref?.startsWith("refs/tags/")) {
    console.error(
      "usage: chart-release.ts <chart dir> <out dir> <values file>, with RELEASE_REF=refs/tags/vX",
    );
    process.exit(2);
  }
  try {
    main(chartDir, outDir, values, ref);
  } catch (error) {
    console.error(`::error::${(error as Error).message}`);
    process.exit(1);
  }
}
