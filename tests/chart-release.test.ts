import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chartDifferences,
  renderDifferences,
} from "../.github/scripts/chart-release.ts";

// A release's chart is the one the rehearsal of main installed and upgraded
// to, under another version. Here a small chart stands in for it; `helm` is the
// real one where there is one.

const root = join(import.meta.dir, "..");
const MAIN = {
  version: "0.0.0-main-0123456789ab",
  appVersion: "main-0123456789ab",
};
const RELEASE = { version: "1.2.3", appVersion: "v1.2.3" };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "chart-release-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const TEMPLATE = `apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .Release.Name }}
  labels:
    helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
data:
  version: {{ .Chart.AppVersion | quote }}
  replicas: {{ .Values.replicas | quote }}
  random: {{ randAlphaNum 64 | quote }}
`;

/** An unpacked chart `<dir>/<name>`, with files over it or taken from it. */
function chart(
  name: string,
  versions = MAIN,
  change: Record<string, string | null> = {},
): string {
  const at = join(dir, name);
  mkdirSync(join(at, "templates"), { recursive: true });
  const files: Record<string, string | null> = {
    "Chart.yaml": `apiVersion: v2\nappVersion: ${versions.appVersion}\nname: werft\nversion: ${versions.version}\n`,
    "values.yaml": "replicas: 1\n",
    "templates/config.yaml": TEMPLATE,
    ...change,
  };
  for (const [path, text] of Object.entries(files)) {
    if (text !== null) writeFileSync(join(at, path), text);
  }
  return at;
}

describe("the release's chart against main's", () => {
  test("only its version may differ", () => {
    expect(chartDifferences(chart("a"), chart("b", RELEASE))).toEqual([]);
  });

  test.each([
    ["a changed setting", { "values.yaml": "replicas: 2\n" }, "values.yaml"],
    [
      "a changed template",
      { "templates/config.yaml": `${TEMPLATE}  more: "1"\n` },
      "templates/config.yaml",
    ],
    ["one file more", { "templates/new.yaml": "" }, "templates/new.yaml"],
    ["one file less", { "values.yaml": null }, "values.yaml"],
    [
      "another line of Chart.yaml",
      {
        "Chart.yaml":
          "apiVersion: v2\nappVersion: v1.2.3\nname: werft\nversion: 1.2.3\nkubeVersion: '>=1.30'\n",
      },
      "Chart.yaml",
    ],
  ])("%s is named", (_name, change, file) => {
    expect(chartDifferences(chart("a"), chart("b", RELEASE, change))).toEqual([
      file,
    ]);
  });

  test("a rendered line that says more than the new version is named", () => {
    const text = (versions: typeof MAIN, replicas: number) =>
      `chart: werft-${versions.version}\nversion: ${versions.appVersion}\nreplicas: ${replicas}`;
    const against = (after: string) =>
      renderDifferences(text(MAIN, 1), text(MAIN, 1), after, MAIN, RELEASE);
    expect(against(text(RELEASE, 1))).toEqual([]);
    expect(against(text(RELEASE, 2))).toEqual(["3: replicas: 2"]);
    expect(against(`${text(RELEASE, 1)}\nmore: 1`)).toEqual(["4: more: 1"]);
    expect(against(text(MAIN, 1))).toHaveLength(2);
  });

  test("a line main's own chart never renders twice alike is not compared, and the rest is", () => {
    const text = (random: string, replicas = 1) =>
      `key: ${random}\nreplicas: ${replicas}`;
    const against = (after: string) =>
      renderDifferences(text("a"), text("b"), after, MAIN, RELEASE);
    expect(against(text("c"))).toEqual([]);
    expect(against(text("c", 2))).toEqual(["2: replicas: 2"]);
    expect(against("")).toEqual(["2: (no line)"]);
  });
});

// GitHub's runners carry a helm, so CI never skips this.
const helm = Bun.which("helm");

describe.skipIf(helm === null && !process.env.CI)("chart-release.ts", () => {
  /** `broken` changes what `helm package` is given, as a faulty helm would. */
  const release = (broken = "") => {
    const packed = join(dir, "chart");
    mkdirSync(packed);
    chart("werft");
    const tgz = `werft-${MAIN.version}.tgz`;
    Bun.spawnSync(["tar", "-czf", join(packed, tgz), "werft"], { cwd: dir });
    writeFileSync(
      join(packed, `werft-${MAIN.version}.values.yaml`),
      "images: {}\n",
    );
    writeFileSync(join(dir, "install.yaml"), "replicas: 3\n");
    mkdirSync(join(dir, "bin"));
    writeFileSync(
      join(dir, "bin/helm"),
      `#!/usr/bin/env bash
set -eu
if [ "$1" = package ]; then
  cp -R "$2" "${dir}/given"
  cd "${dir}/given"
  ${broken || ":"}
  cd - >/dev/null
  shift 2
  exec "${helm}" package "${dir}/given" "$@"
fi
exec "${helm}" "$@"
`,
      { mode: 0o755 },
    );
    const out = join(dir, "out");
    const run = Bun.spawnSync(
      [
        "bun",
        join(root, ".github/scripts/chart-release.ts"),
        packed,
        out,
        join(dir, "install.yaml"),
      ],
      {
        env: {
          ...process.env,
          PATH: `${join(dir, "bin")}:${process.env.PATH}`,
          RELEASE_REF: "refs/tags/v1.2.3",
        },
      },
    );
    return { code: run.exitCode, err: run.stderr.toString(), out };
  };

  test("the release's package is main's under the release's version", () => {
    const { code, err, out } = release();
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(readdirSync(out).sort()).toEqual([
      "werft-1.2.3.tgz",
      "werft-1.2.3.values.yaml",
    ]);
    const unpacked = join(dir, "unpacked");
    mkdirSync(unpacked);
    Bun.spawnSync([
      "tar",
      "-xzf",
      join(out, "werft-1.2.3.tgz"),
      "-C",
      unpacked,
    ]);
    expect(readFileSync(join(unpacked, "werft/Chart.yaml"), "utf8")).toContain(
      "version: 1.2.3\n",
    );
    expect(
      readFileSync(join(unpacked, "werft/templates/config.yaml"), "utf8"),
    ).toBe(TEMPLATE);
    expect(readFileSync(join(out, "werft-1.2.3.values.yaml"), "utf8")).toBe(
      "images: {}\n",
    );
  });

  test.each([
    ["a setting", "echo 'replicas: 2' >values.yaml", "values.yaml"],
    ["a file", "echo x >NOTES.md", "NOTES.md"],
  ])("a package with %s changed stops the release", (_name, broken, file) => {
    const { code, err } = release(broken);
    expect(code).toBe(1);
    expect(err).toContain(`::error::the release's chart differs in ${file}`);
  });

  test("two packages, or a ref that is no tag, stop it", () => {
    const packed = join(dir, "two");
    mkdirSync(packed);
    for (const name of ["a.tgz", "b.tgz"])
      cpSync(import.meta.path, join(packed, name));
    const run = (ref: string) =>
      Bun.spawnSync(
        [
          "bun",
          join(root, ".github/scripts/chart-release.ts"),
          packed,
          join(dir, "out"),
          "values.yaml",
        ],
        { env: { ...process.env, RELEASE_REF: ref } },
      );
    expect(run("refs/tags/v1.2.3").stderr.toString()).toContain(
      "does not hold one chart package",
    );
    expect(run("refs/heads/main").exitCode).toBe(2);
    expect(existsSync(join(dir, "out"))).toBe(false);
  });
});
