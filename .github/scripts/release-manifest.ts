/**
 * Writes the manifest a GitHub Release carries:
 * `bun .github/scripts/release-manifest.ts <published dir> <chart dir> <out file>`
 * with GITHUB_REF, GITHUB_SHA and GITHUB_REPOSITORY_OWNER set, or in a release
 * job RELEASE_REF, RELEASE_COMMIT and RELEASE_BASE.
 *
 * <published dir> holds the records image-promote.sh wrote, <chart dir> the
 * chart package. One JSON file holds the three image digests, the worker image's
 * runtime and the chart version, so an operator reads a release without a run
 * artifact. The rehearsal of main makes one of its commit by this too, and
 * upgrades an installation to what it says.
 */

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  chartVersion,
  effectiveRef,
  publishedImages,
  RELEASE_IMAGES_FILE,
  releaseImages,
} from "./chart-package.ts";

const MANIFEST_SCHEMA = 1;

const APPS = ["control-host", "worker", "egress-proxy"] as const;
const ARCHES = ["amd64", "arm64"] as const;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const CHART_NAME = "werft";

export type ReleaseManifest = {
  schema: typeof MANIFEST_SCHEMA;
  /** The release's tag; of a commit of main, its images' tag. */
  tag: string;
  /** The commit the tag is on. */
  commit: string;
  /** The commit of main the images were built of. */
  imagesCommit: string;
  images: Record<
    (typeof APPS)[number],
    {
      image: string;
      /** The multi-arch index, what a deployment pins. */
      digest: string;
      platforms: Record<(typeof ARCHES)[number], string>;
    }
  >;
  workerRuntime: Record<string, unknown>;
  /** The worker image's images.workers releasedAt, as the chart holds it. */
  workerReleasedAt: string;
  chart: {
    name: string;
    version: string;
    appVersion: string;
    ref: string;
  };
};

export type ChartFiles = {
  /** Name of the `werft-<version>.tgz` file. */
  tgzName: string;
  /** Chart.yaml and values.yaml of the package, read from inside it. */
  chartYaml: string;
  valuesYaml: string;
  /** files/release-images.json of the package. */
  releaseImages: string;
};

export function buildManifest(input: {
  ref: string;
  /** The commit `ref` is on. */
  commit: string;
  /** The commit the images were built of. */
  sha: string;
  owner: string;
  records: readonly unknown[];
  chart: ChartFiles;
}): ReleaseManifest {
  const { ref, commit, sha, owner, records, chart } = input;
  const expected = chartVersion({
    ref,
    sha,
    chartYamlVersion: "0.0.0",
    chartName: CHART_NAME,
  });
  // The package name is what chart-publish pushed.
  if (chart.tgzName !== `${CHART_NAME}-${expected.version}.tgz`) {
    throw new Error(
      `chart package ${chart.tgzName}, expected ${CHART_NAME}-${expected.version}.tgz`,
    );
  }
  const field = (name: string) =>
    chart.chartYaml.match(new RegExp(`^${name}: "?([^"\\s]+)"?$`, "m"))?.[1];
  if (field("version") !== expected.version) {
    throw new Error(`Chart.yaml version is ${field("version")}`);
  }
  if (field("appVersion") !== expected.appVersion) {
    throw new Error(`Chart.yaml appVersion is ${field("appVersion")}`);
  }

  const baked = publishedImages(records, sha);
  // The package must name the images this manifest does.
  const packaged = (
    Bun.YAML.parse(chart.valuesYaml) as {
      images?: Record<string, unknown>;
    }
  ).images;
  for (const key of ["controlHost", "egressProxy"] as const) {
    const digest = (packaged?.[key] as { digest?: unknown } | undefined)
      ?.digest;
    if (digest !== baked[key].digest) {
      throw new Error(
        `the chart's images.${key}.digest is ${digest}, not ${baked[key].digest}`,
      );
    }
  }
  const workers = JSON.stringify(releaseImages(baked));
  if (JSON.stringify(packaged?.workers) !== workers) {
    throw new Error(
      "the chart's images.workers is not the published worker images",
    );
  }
  if (JSON.stringify(JSON.parse(chart.releaseImages)) !== workers) {
    throw new Error(
      `the chart's ${RELEASE_IMAGES_FILE} is not the published worker images`,
    );
  }
  const byApp = new Map(
    records.map((record) => [(record as { app: string }).app, record]),
  );
  const images = {} as ReleaseManifest["images"];
  for (const app of APPS) {
    const record = byApp.get(app) as {
      ref?: unknown;
      platforms?: Record<string, { digest?: unknown }>;
    };
    if (record.ref !== ref) {
      throw new Error(`${app} was published from ${record.ref}, not ${ref}`);
    }
    const key =
      app === "control-host"
        ? "controlHost"
        : app === "worker"
          ? "worker"
          : "egressProxy";
    const { repository, digest } = baked[key];
    const platforms = {} as Record<(typeof ARCHES)[number], string>;
    if (
      Object.keys(record.platforms ?? {})
        .sort()
        .join() !== [...ARCHES].join()
    ) {
      throw new Error(`${app} platforms are not exactly ${ARCHES.join(", ")}`);
    }
    for (const arch of ARCHES) {
      const platformDigest = record.platforms?.[arch]?.digest;
      if (typeof platformDigest !== "string" || !DIGEST.test(platformDigest)) {
        throw new Error(`${app} ${arch} has digest ${platformDigest}`);
      }
      platforms[arch] = platformDigest;
    }
    images[app] = { image: repository, digest, platforms };
  }
  return {
    schema: MANIFEST_SCHEMA,
    tag: expected.appVersion,
    commit,
    imagesCommit: sha,
    images,
    workerRuntime: baked.worker.runtime,
    workerReleasedAt: baked.worker.releasedAt,
    chart: {
      name: CHART_NAME,
      version: expected.version,
      appVersion: expected.appVersion,
      ref: `oci://ghcr.io/${owner.toLowerCase()}/${CHART_NAME}`,
    },
  };
}

function readChart(dir: string): ChartFiles {
  const tgzs = readdirSync(dir).filter((file) => file.endsWith(".tgz"));
  const [tgzName] = tgzs;
  if (tgzs.length !== 1 || tgzName === undefined) {
    throw new Error(`${dir} holds ${tgzs.length} chart packages, not one`);
  }
  const inside = (file: string) => {
    const result = spawnSync(
      "tar",
      ["-xzOf", join(dir, tgzName), `${CHART_NAME}/${file}`],
      { encoding: "utf8" },
    );
    if (result.status !== 0) {
      throw new Error(`cannot read ${file} in ${tgzName}: ${result.stderr}`);
    }
    return result.stdout;
  };
  return {
    tgzName,
    chartYaml: inside("Chart.yaml"),
    valuesYaml: inside("values.yaml"),
    releaseImages: inside(RELEASE_IMAGES_FILE),
  };
}

if (import.meta.main) {
  const [publishedDir, chartDir, outFile] = process.argv.slice(2);
  const { env } = process;
  const owner = env.GITHUB_REPOSITORY_OWNER;
  const ref = effectiveRef(env);
  // A tag is never on the commit this run was started by: no stand-in for it.
  const release = ref?.startsWith("refs/tags/");
  const commit = release ? env.RELEASE_COMMIT : env.GITHUB_SHA;
  const sha = release ? env.RELEASE_BASE : env.GITHUB_SHA;
  if (
    !publishedDir ||
    !chartDir ||
    !outFile ||
    !ref ||
    !commit ||
    !sha ||
    !owner
  ) {
    console.error(
      "usage: release-manifest.ts <published dir> <chart dir> <out file>, with GITHUB_REF, GITHUB_SHA and GITHUB_REPOSITORY_OWNER, and for a tag RELEASE_COMMIT and RELEASE_BASE set",
    );
    process.exit(1);
  }
  const records = readdirSync(publishedDir)
    .filter((file) => file.endsWith(".json"))
    .map((file) =>
      JSON.parse(readFileSync(join(publishedDir, file), "utf8")),
    ) as unknown[];
  const manifest = buildManifest({
    ref,
    commit,
    sha,
    owner,
    records,
    chart: readChart(chartDir),
  });
  writeFileSync(outFile, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`wrote ${outFile}`);
}
