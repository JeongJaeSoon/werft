import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildManifest,
  type ReleaseManifest,
} from "../.github/scripts/release-manifest.ts";

// The manifest a tag's GitHub Release carries, and the script that attaches it.

const MANIFEST_ASSET = "release-manifest.json";

const root = join(import.meta.dir, "..");
const sha = "0123456789abcdef0123456789abcdef01234567";
// The tag's commit is the one on top of the commit the images are of.
const released = "fedcba9876543210fedcba9876543210fedcba98";
const tag = "v0.1.0";
const ref = `refs/tags/${tag}`;
const hex = (c: string) => `sha256:${c.repeat(64)}`;
const runtime = {
  engine: "claude",
  sdkVersion: "0.3.280",
  cliVersion: "2.1.280",
  profileDigestScheme: 1,
};
const APPS = ["control-host", "worker", "egress-proxy"] as const;
const DIGEST_CHAR = {
  "control-host": "a",
  worker: "b",
  "egress-proxy": "c",
};
const RUNTIME = { worker: runtime } as Record<string, object>;
const RELEASED_AT = "2026-11-10T01:02:03Z";
const isWorker = (app: string) => app === "worker";

const records = (): Record<string, unknown>[] =>
  APPS.map((app) => ({
    app,
    image: `ghcr.io/octo/werft-${app}`,
    digest: hex(DIGEST_CHAR[app]),
    promoted: true,
    commit: sha,
    ref,
    ...(isWorker(app) ? { releasedAt: RELEASED_AT } : {}),
    runtime: RUNTIME[app] ?? null,
    platforms: {
      amd64: { digest: hex("1"), imageId: hex("2") },
      arm64: { digest: hex("3"), imageId: hex("4") },
    },
  }));

const SAME_TIME = { worker: RELEASED_AT };
const workerEntries = (at = SAME_TIME) =>
  (["worker"] as const).map((app) => ({
    repository: `ghcr.io/octo/werft-${app}`,
    digest: hex(DIGEST_CHAR[app]),
    runtime: RUNTIME[app],
    releasedAt: at[app],
  }));
const releaseImages = (at = SAME_TIME) =>
  `${JSON.stringify(workerEntries(at), null, 2)}\n`;

// What bakeValues writes: the two digests and a list entry per line.
const valuesYaml = (workers: object[]) =>
  `images:\n  controlHost:\n    digest: ${hex("a")}\n  egressProxy:\n    digest: ${hex("c")}\n  worker:\n    digest: ""\n  workers:\n${workers
    .map((entry) => `    - ${JSON.stringify(entry)}\n`)
    .join("")}`;

const chart = (version = "0.1.0", workers: object[] = workerEntries()) => ({
  tgzName: `werft-${version}.tgz`,
  chartYaml: `apiVersion: v2\nname: werft\nversion: ${version}\nappVersion: ${tag}\n`,
  valuesYaml: valuesYaml(workers),
  releaseImages: releaseImages(),
});

const build = (
  over: Partial<Parameters<typeof buildManifest>[0]> = {},
): ReleaseManifest =>
  buildManifest({
    ref,
    commit: released,
    sha,
    owner: "Octo",
    records: records(),
    chart: chart(),
    ...over,
  });

describe("buildManifest", () => {
  test("holds the three digests, the worker runtime and the chart version", () => {
    expect(build()).toEqual({
      schema: 1,
      tag,
      commit: released,
      imagesCommit: sha,
      images: {
        "control-host": {
          image: "ghcr.io/octo/werft-control-host",
          digest: hex("a"),
          platforms: { amd64: hex("1"), arm64: hex("3") },
        },
        worker: {
          image: "ghcr.io/octo/werft-worker",
          digest: hex("b"),
          platforms: { amd64: hex("1"), arm64: hex("3") },
        },
        "egress-proxy": {
          image: "ghcr.io/octo/werft-egress-proxy",
          digest: hex("c"),
          platforms: { amd64: hex("1"), arm64: hex("3") },
        },
      },
      workerRuntime: runtime,
      workerReleasedAt: RELEASED_AT,
      chart: {
        name: "werft",
        version: "0.1.0",
        appVersion: tag,
        ref: "oci://ghcr.io/octo/werft",
      },
    });
  });

  test("a prerelease tag keeps its prerelease in the chart version", () => {
    const pre = "v0.2.0-rc.1";
    const manifest = buildManifest({
      ref: `refs/tags/${pre}`,
      commit: released,
      sha,
      owner: "octo",
      records: records().map((r) => ({ ...r, ref: `refs/tags/${pre}` })),
      chart: {
        ...chart("0.2.0-rc.1"),
        chartYaml: `name: werft\nversion: 0.2.0-rc.1\nappVersion: ${pre}\n`,
      },
    });
    expect(manifest.chart.version).toBe("0.2.0-rc.1");
  });

  test("of a commit of main it names that commit's images and chart", () => {
    const main = `main-${sha.slice(0, 12)}`;
    const manifest = build({
      ref: "refs/heads/main",
      commit: sha,
      records: records().map((r) => ({ ...r, ref: "refs/heads/main" })),
      chart: {
        ...chart(`0.0.0-${main}`),
        chartYaml: `name: werft\nversion: 0.0.0-${main}\nappVersion: ${main}\n`,
      },
    });
    expect(manifest).toMatchObject({
      tag: main,
      commit: sha,
      imagesCommit: sha,
      images: build().images,
      chart: { version: `0.0.0-${main}`, appVersion: main },
    });
  });

  test.each([
    [
      "main's ref for a release's chart",
      { ref: "refs/heads/main" },
      /chart package werft-0\.1\.0\.tgz, expected werft-0\.0\.0-main-/,
    ],
    [
      "another tag's chart",
      { chart: chart("0.1.1") },
      /expected werft-0\.1\.0/,
    ],
    [
      "a Chart.yaml of another version",
      {
        chart: {
          ...chart(),
          chartYaml: `version: 0.1.1\nappVersion: ${tag}\n`,
        },
      },
      /Chart.yaml version/,
    ],
    [
      "a values.yaml without a digest",
      { chart: { ...chart(), valuesYaml: "images: {}\n" } },
      /images\.controlHost\.digest is undefined/,
    ],
    [
      "a values.yaml of another egress proxy",
      {
        chart: {
          ...chart(),
          valuesYaml: valuesYaml(workerEntries()).replace(
            `digest: ${hex("c")}`,
            `digest: ${hex("f")}`,
          ),
        },
      },
      /images\.egressProxy\.digest is sha256:f{64}/,
    ],
    [
      "a record of another ref",
      { records: records().map((r) => ({ ...r, ref: "refs/tags/v0.0.9" })) },
      /was published from/,
    ],
    [
      "one platform only",
      {
        records: records().map((r) => ({
          ...r,
          platforms: { amd64: { digest: hex("1") } },
        })),
      },
      /platforms are not exactly/,
    ],
    [
      "a short platform digest",
      {
        records: records().map((r) => ({
          ...r,
          platforms: {
            amd64: { digest: "sha256:1" },
            arm64: { digest: hex("3") },
          },
        })),
      },
      /has digest/,
    ],
    [
      "an unpromoted image",
      { records: records().map((r) => ({ ...r, promoted: false })) },
      /was not promoted/,
    ],
    [
      "a worker record without releasedAt",
      {
        records: records().map(({ releasedAt: _, ...r }) => r),
      },
      /has releasedAt undefined/,
    ],
    [
      "a values.yaml whose worker holds another time",
      {
        chart: chart(
          "0.1.0",
          workerEntries({ worker: "2026-11-10T01:02:04Z" }),
        ),
      },
      /images\.workers is not the published worker images/,
    ],
    [
      "a values.yaml listing the worker image twice",
      { chart: chart("0.1.0", [...workerEntries(), ...workerEntries()]) },
      /images\.workers is not the published worker images/,
    ],
    [
      "a release-images.json of other times",
      {
        chart: {
          ...chart(),
          releaseImages: releaseImages({ worker: "2026-11-10T01:02:04Z" }),
        },
      },
      /files\/release-images\.json is not the published worker images/,
    ],
    [
      "a release-images.json that still lists the Codex image",
      {
        chart: {
          ...chart(),
          releaseImages: `${JSON.stringify(
            [
              ...workerEntries(),
              {
                repository: "ghcr.io/octo/werft-worker-codex",
                digest: hex("e"),
                runtime: {
                  engine: "codex",
                  sdkVersion: "0.167.0",
                  cliVersion: "0.167.0",
                  profileDigestScheme: 1,
                },
                releasedAt: RELEASED_AT,
              },
            ],
            null,
            2,
          )}\n`,
        },
      },
      /files\/release-images\.json is not the published worker images/,
    ],
  ] as const)("refuses %s", (_name, over, message) => {
    expect(() => build(over as never)).toThrow(message);
  });
});

describe("release-manifest.ts", () => {
  test("reads the published records and the chart package, and writes the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-manifest-"));
    try {
      mkdirSync(join(dir, "published"));
      mkdirSync(join(dir, "chart-out"));
      mkdirSync(join(dir, "pack/werft"), { recursive: true });
      for (const record of records()) {
        writeFileSync(
          join(dir, "published", `${record.app}.json`),
          JSON.stringify(record),
        );
      }
      const c = chart();
      writeFileSync(join(dir, "pack/werft/Chart.yaml"), c.chartYaml);
      writeFileSync(join(dir, "pack/werft/values.yaml"), c.valuesYaml);
      mkdirSync(join(dir, "pack/werft/files"));
      writeFileSync(
        join(dir, "pack/werft/files/release-images.json"),
        c.releaseImages,
      );
      const tar = Bun.spawnSync([
        "tar",
        "-czf",
        join(dir, "chart-out", c.tgzName),
        "-C",
        join(dir, "pack"),
        "werft",
      ]);
      expect(tar.exitCode).toBe(0);
      const out = join(dir, MANIFEST_ASSET);
      const write = (env: Record<string, string>) =>
        Bun.spawnSync(
          [
            "bun",
            join(root, ".github/scripts/release-manifest.ts"),
            join(dir, "published"),
            join(dir, "chart-out"),
            out,
          ],
          {
            env: {
              ...Bun.env,
              // A release's run is of main, on neither of its two commits.
              GITHUB_REF: "refs/heads/main",
              GITHUB_SHA: "b".repeat(40),
              GITHUB_REPOSITORY_OWNER: "Octo",
              RELEASE_REF: ref,
              ...env,
            },
          },
        );
      for (const env of [
        {},
        { RELEASE_COMMIT: released },
        { RELEASE_BASE: sha },
      ] as Record<string, string>[]) {
        expect(write(env).exitCode).toBe(1);
      }
      const run = write({ RELEASE_COMMIT: released, RELEASE_BASE: sha });
      expect(run.stderr.toString()).toBe("");
      expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(build());
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

// A fake `gh` over a JSON file holding the releases of one repository, so the
// script's states (nothing, a draft, a published release, a stub asset) can be
// set up and read back. jq answers the --jq expressions as the real gh does.
const FAKE_GH = `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
const file = process.env.FAKE_STATE;
const state = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const save = () => writeFileSync(file, JSON.stringify(state));
const jq = (value, expr) => {
  const out = Bun.spawnSync(["jq", "-r", expr], { stdin: new TextEncoder().encode(JSON.stringify(value)) });
  process.stdout.write(out.stdout.toString());
};
const path = args.find((a) => a.startsWith("repos/")) ?? "";
const expr = args[args.indexOf("--jq") + 1];
const release = (id) => state.releases.find((r) => String(r.id) === id);
const find = (re) => path.match(re);
// An immutable release takes no new file and gives none up.
const locked = () => { state.refused = true; save(); console.error("HTTP 422: Cannot modify an immutable release"); process.exit(1); };
if (args[0] === "api") {
  let m;
  if (args.includes("-X") && args[args.indexOf("-X") + 1] === "DELETE" && (m = find(/assets\\/(\\d+)/))) {
    if (state.releases.some((r) => !r.draft && r.assets.some((a) => String(a.id) === m[1]))) locked();
    for (const r of state.releases) r.assets = r.assets.filter((a) => String(a.id) !== m[1]);
    save();
  } else if (args.includes("-X") && (m = find(/releases\\/(\\d+)$/))) {
    const fields = Object.fromEntries(args.flatMap((a, i) => (a === "-f" || a === "-F" ? [args[i + 1].split("=")] : [])));
    const r = release(m[1]);
    if (fields.draft === "false") r.draft = false;
    // As GitHub: publishing marks the release Latest unless told otherwise,
    // and the mark is refused on a draft or a prerelease.
    if (fields.make_latest === "true" && (r.draft || r.prerelease)) { console.error("HTTP 422"); process.exit(1); }
    if ((fields.make_latest ?? (fields.draft === "false" ? "true" : "false")) === "true" && !r.prerelease) state.latest = r.tag_name;
    const lost = state.answerLost;
    delete state.answerLost;
    save();
    if (lost) { console.error("HTTP 502"); process.exit(1); }
  } else if ((m = find(/releases\\/assets\\/(\\d+)/))) {
    const a = state.releases.flatMap((r) => r.assets).find((a) => String(a.id) === m[1]);
    process.stdout.write(a.content);
  } else if ((m = find(/releases\\/(\\d+)\\/assets/))) {
    jq(release(m[1]).assets, expr.startsWith(".[]") ? expr.replace(/^\\.\\[\\]/, ".[]") : expr);
  } else if ((m = find(/releases\\/(\\d+)$/))) {
    jq(release(m[1]), expr);
  } else if (path.endsWith("/releases/latest")) {
    if (!state.latest) { console.error("HTTP 404"); process.exit(1); }
    jq(state.releases.find((r) => r.tag_name === state.latest), expr);
  } else if (path.includes("/releases?")) {
    if (state.listFails) { console.error("HTTP 502"); process.exit(1); }
    jq(state.releases, expr);
  } else { console.error("unexpected api call " + args.join(" ")); process.exit(9); }
} else if (args[0] === "release" && args[1] === "create") {
  state.createArgs = args;
  const notes = readFileSync(args[args.indexOf("--notes-file") + 1], "utf8");
  const body = (state.changesBody ? notes.replace(state.changesBody, "***") : notes) + "\\n\\n## What's Changed\\n";
  state.releases.push({ id: 100 + state.releases.length, tag_name: args[2], draft: args.includes("--draft"), prerelease: args.includes("--prerelease"), body: body.replaceAll("\\n", "\\r\\n"), assets: [] });
  save();
} else if (args[0] === "release" && args[1] === "upload") {
  const r = state.releases.find((r) => r.tag_name === args[2]);
  if (!r.draft) locked();
  const asset = { id: 500 + r.assets.length, name: args[3].split("/").pop(), state: "uploaded", content: readFileSync(args[3], "utf8") };
  if (state.uploadFails && (state.uploadFails === true || state.uploadFails === asset.name)) { asset.state = "starter"; r.assets.push(asset); save(); process.exit(1); }
  r.assets.push(asset);
  save();
} else { console.error("unexpected gh call " + args.join(" ")); process.exit(9); }
`;

type Fake = {
  releases: {
    id: number;
    tag_name: string;
    draft: boolean;
    prerelease?: boolean;
    body?: string;
    assets: { id: number; name: string; state: string; content: string }[];
  }[];
  latest?: string;
  listFails?: boolean;
  uploadFails?: boolean | string;
  createArgs?: string[];
  /** The next edit of a release is made and its answer never arrives. */
  answerLost?: boolean;
  /** Something tried to change the files of a published release. */
  refused?: boolean;
  /** What GitHub, or a filter before it, takes out of a text it saves. */
  changesBody?: string;
};

function publish(
  initial: Fake,
  manifest: object,
  name = tag,
  extra: Record<string, string> = {},
  notes?: string,
) {
  const dir = mkdtempSync(join(tmpdir(), "release-publish-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), FAKE_GH);
    chmodSync(join(bin, "gh"), 0o755);
    const stateFile = join(dir, "state.json");
    writeFileSync(stateFile, JSON.stringify(initial));
    const file = join(dir, MANIFEST_ASSET);
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    const extraFiles = Object.entries(extra).map(([asset, content]) => {
      const path = join(dir, asset);
      writeFileSync(path, content);
      return path;
    });
    const notesFile = join(dir, "notes.md");
    if (notes !== undefined) writeFileSync(notesFile, notes);
    const run = Bun.spawnSync(
      [
        join(root, ".github/scripts/release-publish.sh"),
        name,
        file,
        ...extraFiles,
      ],
      {
        env: {
          ...Bun.env,
          GH_REPO: "octo/repo",
          FAKE_STATE: stateFile,
          PATH: `${bin}:${Bun.env.PATH}`,
          RELEASE_NOTES: notes === undefined ? "" : notesFile,
        },
      },
    );
    return {
      exitCode: run.exitCode,
      stderr: run.stderr.toString(),
      state: JSON.parse(readFileSync(stateFile, "utf8")) as Fake,
    };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

describe("release-publish.sh", () => {
  const manifest = build();
  const asset = (content: object, state = "uploaded") => ({
    id: 7,
    name: MANIFEST_ASSET,
    state,
    // Another key order and indentation: only the content counts.
    content: JSON.stringify(content),
  });
  const release = (
    draft: boolean,
    assets: Fake["releases"][number]["assets"],
  ) => ({
    id: 1,
    tag_name: tag,
    draft,
    body: "The manifest (release-manifest.json) holds the image digests, the worker runtime and the chart version.\n\n## What's Changed\n",
    assets,
  });

  test("creates the release as a draft, uploads, reads back and publishes", () => {
    const { exitCode, state } = publish({ releases: [] }, manifest);
    expect(exitCode).toBe(0);
    expect(state.releases).toHaveLength(1);
    expect(state.releases[0]?.draft).toBe(false);
    expect(state.releases[0]?.prerelease).toBe(false);
    expect(JSON.parse(state.releases[0]?.assets[0]?.content ?? "")).toEqual(
      manifest,
    );
  });

  test("the body is the generated notes plus the manifest line", () => {
    const { state } = publish({ releases: [] }, manifest);
    expect(state.createArgs).toContain("--generate-notes");
    const body = state.releases[0]?.body ?? "";
    expect(body.startsWith("The manifest")).toBe(true);
    expect(body).toContain(MANIFEST_ASSET);
    expect(body).toContain("image digests");
  });

  const text = "## 올리기 전에 할 일\n\n- 첫 줄\n- 둘째 줄\n";

  test("the body opens with the release's text, as written", () => {
    const { exitCode, state } = publish(
      { releases: [] },
      manifest,
      tag,
      {},
      text,
    );
    expect(exitCode).toBe(0);
    expect(
      state.releases[0]?.body
        ?.replaceAll("\r\n", "\n")
        .startsWith(`${text}\nThe manifest`),
    ).toBe(true);
  });

  test("a text saved with anything cut or masked keeps the release a draft", () => {
    const { exitCode, stderr, state } = publish(
      { releases: [], changesBody: "둘째 줄" },
      manifest,
      tag,
      {},
      text,
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("not the one written");
    expect(state.releases[0]?.draft).toBe(true);
    // A rerun does not publish it either.
    const again = publish(state, manifest, tag, {}, text);
    expect(again.exitCode).toBe(1);
    expect(again.state.releases[0]?.draft).toBe(true);
  });

  test("a prerelease tag makes a prerelease", () => {
    const { state } = publish({ releases: [] }, manifest, "v0.2.0-rc.1");
    expect(state.releases[0]?.prerelease).toBe(true);
  });

  test("a rerun with the same content passes and changes nothing", () => {
    const initial = { releases: [release(false, [asset(manifest)])] };
    const { exitCode, state } = publish(initial, manifest);
    expect(exitCode).toBe(0);
    expect(state).toEqual(initial);
  });

  test("a rerun with other digests fails and leaves the manifest as it was", () => {
    const other = build({
      records: records().map((r) => ({ ...r, digest: hex("d") })),
      chart: Object.fromEntries(
        Object.entries(chart()).map(([key, text]) => [
          key,
          key === "tgzName" || key === "chartYaml"
            ? text
            : text.replace(/sha256:[0-9a-f]{64}/g, hex("d")),
        ]),
      ) as ReturnType<typeof chart>,
    });
    const initial = { releases: [release(false, [asset(manifest)])] };
    const { exitCode, stderr, state } = publish(initial, other);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("different");
    expect(state).toEqual(initial);
  });

  test("a remote manifest with trailing garbage is not the same manifest", () => {
    const damaged = {
      releases: [
        release(true, [
          { ...asset(manifest), content: `${JSON.stringify(manifest)}BROKEN` },
        ]),
      ],
    };
    const { exitCode, state } = publish(damaged, manifest);
    expect(exitCode).toBe(1);
    expect(state.releases[0]?.draft).toBe(true);
  });

  test("completes a draft that has no manifest yet", () => {
    const { exitCode, state } = publish(
      { releases: [release(true, [])] },
      manifest,
    );
    expect(exitCode).toBe(0);
    expect(state.releases).toHaveLength(1);
    expect(state.releases[0]?.draft).toBe(false);
    expect(state.releases[0]?.assets).toHaveLength(1);
  });

  test("publishes a draft whose manifest is already there", () => {
    const { exitCode, state } = publish(
      { releases: [release(true, [asset(manifest)])] },
      manifest,
    );
    expect(exitCode).toBe(0);
    expect(state.releases[0]?.draft).toBe(false);
  });

  test("replaces an unfinished upload, which holds no manifest", () => {
    const { exitCode, state } = publish(
      { releases: [release(true, [asset({}, "starter")])] },
      manifest,
    );
    expect(exitCode).toBe(0);
    expect(state.releases[0]?.assets).toHaveLength(1);
    expect(state.releases[0]?.assets[0]?.state).toBe("uploaded");
  });

  test("a failed upload keeps the release a draft", () => {
    const { exitCode, state } = publish(
      { releases: [], uploadFails: true },
      manifest,
    );
    expect(exitCode).toBe(1);
    expect(state.releases[0]?.draft).toBe(true);
  });

  describe("with more files than the manifest", () => {
    const bundle = {
      "bundle.tar.gz": "bytes-1",
      "bundle.tar.gz.sha256": "sum-1\n",
    };
    const names = (s: Fake) => s.releases[0]?.assets.map((a) => a.name).sort();

    test("uploads every file and publishes only afterwards", () => {
      const { exitCode, state } = publish(
        { releases: [] },
        manifest,
        tag,
        bundle,
      );
      expect(exitCode).toBe(0);
      expect(state.releases[0]?.draft).toBe(false);
      expect(names(state)).toEqual(
        [MANIFEST_ASSET, "bundle.tar.gz", "bundle.tar.gz.sha256"].sort(),
      );
    });

    test("a file that fails to upload keeps the release a draft", () => {
      const { exitCode, state } = publish(
        { releases: [], uploadFails: "bundle.tar.gz" },
        manifest,
        tag,
        bundle,
      );
      expect(exitCode).toBe(1);
      expect(state.releases[0]?.draft).toBe(true);
    });

    test("a run cut off after the tag, in the middle of the uploads, is finished by a rerun", () => {
      const first = publish(
        { releases: [], uploadFails: "bundle.tar.gz" },
        manifest,
        tag,
        bundle,
      );
      expect(first.exitCode).toBe(1);
      expect(first.state.releases[0]?.draft).toBe(true);
      const again = publish(
        { ...first.state, uploadFails: false },
        manifest,
        tag,
        bundle,
      );
      expect(again.exitCode).toBe(0);
      expect(again.state.releases).toHaveLength(1);
      expect(again.state.releases[0]?.draft).toBe(false);
      expect(again.state.releases[0]?.assets.map((a) => a.state)).toEqual([
        "uploaded",
        "uploaded",
        "uploaded",
      ]);
    }, 30_000);

    test("a run cut off right after the release is published is finished by a rerun that changes nothing", () => {
      const first = publish(
        { releases: [], answerLost: true },
        manifest,
        tag,
        bundle,
      );
      expect(first.exitCode).toBe(1);
      expect(first.state.releases[0]?.draft).toBe(false);
      expect(names(first.state)).toHaveLength(3);
      const again = publish(first.state, manifest, tag, bundle);
      expect(again.exitCode).toBe(0);
      expect(again.state).toEqual(first.state);
    });

    test.each(["missing", "unfinished"])(
      "a published release with a file %s is not touched",
      (what) => {
        const initial = {
          releases: [
            release(false, [
              asset(manifest),
              ...(what === "missing"
                ? []
                : [
                    {
                      id: 8,
                      name: "bundle.tar.gz",
                      state: "starter",
                      content: "",
                    },
                  ]),
            ]),
          ],
        };
        const { exitCode, stderr, state } = publish(
          initial,
          manifest,
          tag,
          bundle,
        );
        expect(exitCode).toBe(1);
        expect(stderr).toContain("release the next version");
        // Not even tried: `refused` would be set.
        expect(state).toEqual(initial);
      },
    );

    test("a rerun with the same bytes passes and other bytes fail unchanged", () => {
      const first = publish({ releases: [] }, manifest, tag, bundle);
      const same = publish(first.state, manifest, tag, bundle);
      expect(same.exitCode).toBe(0);
      expect(same.state).toEqual(first.state);
      const other = publish(first.state, manifest, tag, {
        ...bundle,
        "bundle.tar.gz": "bytes-2",
      });
      expect(other.exitCode).toBe(1);
      expect(other.stderr).toContain("different bundle.tar.gz");
      expect(other.state).toEqual(first.state);
    });
  });

  test("a lookup that fails is not an absent release", () => {
    const { exitCode, state } = publish(
      { releases: [], listFails: true },
      manifest,
    );
    expect(exitCode).not.toBe(0);
    expect(state.releases).toHaveLength(0);
  });
});

// The one thing every release shares is GitHub's "Latest" mark. Publishing a
// release never takes it; one job, in a group shared by all releases, gives it
// to the highest stable version of all that are published. GitHub drops all
// but one waiting job of a group, so what these tests hold is that any single
// run of the script, for whichever release, ends in the same state.
describe("release-latest.sh", () => {
  const manifest = build();
  const published = (id: number, name: string) => ({
    id,
    tag_name: name,
    draft: false,
    prerelease: name.includes("-"),
    assets: [],
  });
  const start = (): Fake => ({
    releases: [published(1, "v0.3.0"), published(2, "v0.4.0")],
    latest: "v0.4.0",
  });
  const tags = (state: Fake) =>
    state.releases.filter((r) => !r.draft).map((r) => r.tag_name);

  function markLatest(initial: Fake) {
    const dir = mkdtempSync(join(tmpdir(), "release-latest-"));
    try {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      writeFileSync(join(bin, "gh"), FAKE_GH);
      chmodSync(join(bin, "gh"), 0o755);
      const stateFile = join(dir, "state.json");
      writeFileSync(stateFile, JSON.stringify(initial));
      const run = Bun.spawnSync(
        [join(root, ".github/scripts/release-latest.sh")],
        {
          env: {
            ...Bun.env,
            GH_REPO: "octo/repo",
            FAKE_STATE: stateFile,
            PATH: `${bin}:${Bun.env.PATH}`,
          },
        },
      );
      return {
        exitCode: run.exitCode,
        stderr: run.stderr.toString(),
        state: JSON.parse(readFileSync(stateFile, "utf8")) as Fake,
      };
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }

  test("publishing a release does not take the Latest mark", () => {
    const { exitCode, state } = publish(start(), manifest, "v0.5.0");
    expect(exitCode).toBe(0);
    expect(tags(state)).toContain("v0.5.0");
    expect(state.latest).toBe("v0.4.0");
  });

  // Each run spawns the fake gh a dozen times; the default 5s is too tight.
  test.each([
    ["v0.5.0", "v0.5.1"],
    ["v0.5.1", "v0.5.0"],
  ])(
    "two tags released close together (%s, then %s), one run dropped: both releases stay and Latest is the higher",
    (one, other) => {
      // Each release publishes in a group of its own, so both get through.
      const first = publish(start(), manifest, one);
      const second = publish(first.state, manifest, other);
      expect(second.exitCode).toBe(0);
      // Only one of the two `latest` jobs runs; it is not told which.
      const { exitCode, state } = markLatest(second.state);
      expect(exitCode).toBe(0);
      expect(tags(state)).toEqual(
        expect.arrayContaining(["v0.4.0", "v0.5.0", "v0.5.1"]),
      );
      expect(state.latest).toBe("v0.5.1");
    },
    30_000,
  );

  test("a lower hotfix after a higher version leaves Latest where it is", () => {
    const hotfix = publish(start(), manifest, "v0.3.5");
    expect(hotfix.state.latest).toBe("v0.4.0");
    const { exitCode, state } = markLatest(hotfix.state);
    expect(exitCode).toBe(0);
    expect(tags(state)).toContain("v0.3.5");
    expect(state.latest).toBe("v0.4.0");
  });

  test("a prerelease or a draft of a higher version is never Latest", () => {
    const rc = publish(start(), manifest, "v0.5.0-rc.1");
    const draft = {
      ...rc.state,
      releases: [
        ...rc.state.releases,
        { ...published(9, "v0.6.0"), draft: true },
      ],
    };
    const { exitCode, state } = markLatest(draft);
    expect(exitCode).toBe(0);
    expect(state.latest).toBe("v0.4.0");
  });

  test("a mark left on a lower release is moved to the highest", () => {
    const { exitCode, state } = markLatest({ ...start(), latest: "v0.3.0" });
    expect(exitCode).toBe(0);
    expect(state.latest).toBe("v0.4.0");
  });

  test("with no stable release it marks nothing and passes", () => {
    const { exitCode, state } = markLatest({
      releases: [published(1, "v0.1.0-rc.1")],
    });
    expect(exitCode).toBe(0);
    expect(state.latest).toBeUndefined();
  });

  test("a listing that fails is not an empty list", () => {
    const { exitCode, state } = markLatest({ ...start(), listFails: true });
    expect(exitCode).not.toBe(0);
    expect(state.latest).toBe("v0.4.0");
  });
});

describe("images.yml release job", () => {
  type Job = {
    if?: string;
    needs?: string | string[];
    environment?: string;
    permissions?: Record<string, string>;
    steps: { run?: string; env?: Record<string, string> }[];
  };
  const { jobs, permissions } = Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows/images.yml"), "utf8"),
  ) as { jobs: Record<string, Job>; permissions: Record<string, string> };

  test("only the release job may write contents, and only after the chart is published", () => {
    expect(permissions).toEqual({ contents: "read" });
    const writers = Object.entries(jobs)
      .filter(([, job]) => job.permissions?.contents === "write")
      .map(([name]) => name);
    // `latest-release` marks the Latest release, after this one is published.
    expect(writers).toEqual([
      "release-tag",
      "release-publish",
      "latest-release",
    ]);
    expect(jobs["release-publish"]?.needs).toEqual([
      "release-detect",
      "chart-publish-release",
    ]);
    expect(jobs["release-publish"]?.permissions).toEqual({ contents: "write" });
  });

  test("the bundle is built before it is attached, and only the release job attaches it", () => {
    const text = (jobs["release-publish"]?.steps ?? [])
      .map((step) => step.run ?? "")
      .join("\n");
    expect(text.indexOf("test-ops-bundle.sh")).toBeGreaterThan(-1);
    expect(text.indexOf("test-ops-bundle.sh")).toBeLessThan(
      text.indexOf("release-publish.sh"),
    );
    expect(text).toContain("werft-test-ops-$" + "{TAG}.tar.gz.sha256");
    expect(text).toContain('"$TAG" ../release-manifest.json ../bundle-out');
    // The Release's text is the version's own section, after the note on old
    // sessions.
    expect(text).toMatch(
      /cd release && .*release-pr\.ts notes "\$TAG"\) >section\.md\n.*cat note\.md; echo; cat section\.md/,
    );
    // Product plans build and check it without attaching a release. A main
    // push that changes none of its inputs leaves it out
    // (test-ops-bundle-plan.sh); every other plan that builds keeps it.
    const other = jobs["test-ops-bundle"];
    expect(other?.needs).toBe("plan");
    expect(other?.if).toBe("needs.plan.outputs.ops_bundle == 'build'");
    expect(other?.permissions).toBeUndefined();
    const otherRuns = (other?.steps ?? [])
      .map((step) => step.run ?? "")
      .join("\n");
    expect(otherRuns).toContain("test-ops-bundle.sh");
    expect(otherRuns).not.toContain("release-publish");
    expect(otherRuns).not.toContain("gh ");
  });
});
