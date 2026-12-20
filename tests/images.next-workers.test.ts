import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { uninstalledImageEngines } from "@werft-ai/platform";
import { installedDescriptors } from "@werft-ai/runtime-codecs";
import { nextWorkersGate } from "../deploy/helm/next-workers-gate.ts";

// deploy/helm/werft/files/next-workers.jq, the program the Kubernetes upgrade
// page runs to build images.workers. The package's own copy runs in
// deploy/helm/render-check.ts; these are its rules one by one.
const program = join(
  import.meta.dir,
  "../deploy/helm/werft/files/next-workers.jq",
);

type Entry = {
  repository: string;
  digest: string;
  runtime: Record<string, unknown>;
  releasedAt: string;
  retracted?: boolean;
};

// Images are named by a letter; the digest repeats a hex digit of its own.
const HEX: Record<string, string> = {
  n: "1",
  a: "2",
  c: "3",
  m: "4",
  d: "5",
  r: "6",
  o: "7",
  b: "8",
  x: "9",
  p: "a",
  e: "b",
};
const digest = (name: string) => `sha256:${(HEX[name] ?? "").repeat(64)}`;
const nameOf = (value: string) =>
  Object.keys(HEX).find((name) => digest(name) === value);
const claude = { engine: "claude", sdkVersion: "0.3.2", cliVersion: "2.1.2" };
const claudeOld = { ...claude, sdkVersion: "0.3.1", cliVersion: "2.1.1" };
const codex = { engine: "codex", sdkVersion: "0.167.0", cliVersion: "0.167.0" };
const image = (
  c: string,
  runtime: Record<string, unknown>,
  releasedAt: string,
  extra: Partial<Entry> = {},
): Entry => ({
  repository: `reg/werft-worker${runtime.engine === "codex" ? "-codex" : ""}`,
  digest: digest(c),
  runtime,
  releasedAt,
  ...extra,
});

const egressProxy = {
  repository: "reg/werft-egress-proxy",
  digest: digest("e"),
};
const single = (worker: Partial<Entry>, previous: Partial<Entry> = {}) => ({
  images: {
    worker: { repository: "reg/werft-worker", runtime: {}, ...worker },
    workerPrevious: {
      repository: "reg/werft-worker",
      digest: "",
      runtime: {},
      ...previous,
    },
    workers: [],
    egressProxy,
  },
});
const listed = (workers: Entry[]) => ({ images: { workers, egressProxy } });

function run(
  phase: string,
  deployed: unknown,
  release: unknown,
  known: Record<string, unknown> = {},
):
  | { ok: true; images: Record<string, unknown>; stderr: string }
  | { ok: false; error: string } {
  const result = spawnSync(
    "jq",
    [
      "-n",
      "-f",
      program,
      "--arg",
      "phase",
      phase,
      "--argjson",
      "deployed",
      JSON.stringify([deployed]),
      "--argjson",
      "release",
      JSON.stringify([release]),
      "--argjson",
      "known",
      JSON.stringify(known),
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) return { ok: false, error: result.stderr };
  return {
    ok: true,
    images: (JSON.parse(result.stdout) as { images: Record<string, unknown> })
      .images,
    stderr: result.stderr,
  };
}
const workersOf = (...args: Parameters<typeof run>) => {
  const result = run(...args);
  if (!result.ok) throw new Error(result.error);
  return (result.images.workers as Entry[]).map(
    (e) =>
      `${e.runtime.engine} ${nameOf(e.digest)}${e.retracted ? " retracted" : ""}`,
  );
};
const refusal = (...args: Parameters<typeof run>) => {
  const result = run(...args);
  return result.ok ? "a list" : result.error;
};

const release = [image("n", claude, "2026-11-12T00:00:00Z")];

// The check api and scheduler run at start, on the values as the chart hands
// them over: a list as WORKER_IMAGES, else the single-image settings.
const startRefusals = (images: Record<string, unknown>) => {
  const workers = (images.workers ?? []) as Entry[];
  if (workers.length > 0) {
    return uninstalledImageEngines(
      {
        WORKER_IMAGES: JSON.stringify(
          workers.map((e) => ({
            image: `${e.repository}@${e.digest}`,
            runtime: e.runtime,
            released_at: e.releasedAt,
            ...(e.retracted ? { retracted: true } : {}),
          })),
        ),
      },
      installedDescriptors,
    );
  }
  const setting = (key: string, prefix: string) => {
    const value = images[key] as Partial<Entry> & { runtime: unknown };
    return value?.digest
      ? {
          [prefix]: `${value.repository}@${value.digest}`,
          ...(value.runtime
            ? { [`${prefix}_RUNTIME`]: JSON.stringify(value.runtime) }
            : {}),
        }
      : {};
  };
  return uninstalledImageEngines(
    {
      ...setting("worker", "WORKER_IMAGE"),
      ...setting("workerPrevious", "WORKER_IMAGE_PREVIOUS"),
    },
    installedDescriptors,
  );
};

describe("next-workers.jq, single image to list", () => {
  const known = {
    [digest("a")]: { runtime: claudeOld, releasedAt: "2026-10-01T00:00:00Z" },
  };

  test("adds the release's image to the deployed one, newest first", () => {
    const result = run(
      "final",
      single({ digest: digest("a") }),
      release,
      known,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.images.worker).toEqual({ digest: "", runtime: null });
    expect(result.images.workerPrevious).toEqual({ digest: "", runtime: null });
    expect(result.images.workers).toEqual([
      release[0],
      image("a", claudeOld, "2026-10-01T00:00:00Z"),
    ]);
  });

  test("takes releasedAt from $known only, never from the chart default in the values", () => {
    const withDefault = single({
      digest: digest("a"),
      runtime: claudeOld,
      releasedAt: "2026-11-12T00:00:00Z",
    });
    expect(refusal("final", withDefault, release)).toContain(
      `${digest("a")} has no releasedAt`,
    );
    expect(
      workersOf("final", withDefault, release, {
        [digest("a")]: { releasedAt: "2026-10-01T00:00:00Z" },
      }),
    ).toEqual(["claude n", "claude a"]);
  });

  test("refuses a deployed image with no runtime anywhere", () => {
    expect(
      refusal("final", single({ digest: digest("a") }), release, {
        [digest("a")]: { releasedAt: "2026-10-01T00:00:00Z" },
      }),
    ).toContain(`${digest("a")} has no runtime`);
  });

  test("keeps images.workerPrevious when the release's image is the one deployed", () => {
    const deployed = single(
      { digest: digest("n"), runtime: claude },
      { digest: digest("a"), runtime: claudeOld },
    );
    expect(
      workersOf("final", deployed, release, {
        [digest("n")]: { releasedAt: "2026-11-12T00:00:00Z" },
        [digest("a")]: { releasedAt: "2026-10-01T00:00:00Z" },
      }),
    ).toEqual(["claude n", "claude a"]);
  });

  test("a third image of the engine is dropped, for the upgrade check to judge", () => {
    const deployed = single(
      { digest: digest("a"), runtime: claudeOld },
      { digest: digest("p"), runtime: claudeOld },
    );
    expect(
      workersOf("final", deployed, release, {
        [digest("a")]: { releasedAt: "2026-10-01T00:00:00Z" },
        [digest("p")]: { releasedAt: "2026-09-01T00:00:00Z" },
      }),
    ).toEqual(["claude n", "claude a"]);
  });
});

describe("next-workers.jq, list to next list", () => {
  const deployed = [
    image("n", claude, "2026-11-12T00:00:00Z"),
    image("a", claudeOld, "2026-10-01T00:00:00Z"),
  ];
  const next = [image("m", claude, "2026-11-20T00:00:00Z")];

  test("the new image goes in front and the engine keeps two", () => {
    expect(workersOf("final", listed(deployed), next)).toEqual([
      "claude m",
      "claude n",
    ]);
  });

  test("an image already deployed with the same runtime and time is listed once", () => {
    expect(
      workersOf("final", listed(deployed), [next[0], deployed[0] as Entry]),
    ).toEqual(["claude m", "claude n"]);
  });

  test("a deployed retracted image stays retracted when the release names it", () => {
    const retracted = deployed.map((e) =>
      e.digest === digest("n") ? { ...e, retracted: true } : e,
    );
    expect(
      workersOf("final", listed(retracted), [next[0], deployed[0] as Entry]),
    ).toEqual(["claude m", "claude n retracted", "claude a"]);
  });

  test("refuses the release's image deployed with another runtime or time", () => {
    expect(
      refusal("final", listed(deployed), [
        next[0],
        {
          ...(deployed[0] as Entry),
          runtime: { ...claude, cliVersion: "2.1.3" },
        },
      ]),
    ).toContain("is deployed with another runtime");
    expect(
      refusal("final", listed(deployed), [
        next[0],
        { ...(deployed[0] as Entry), releasedAt: "2026-11-12T00:00:01Z" },
      ]),
    ).toContain("is deployed with releasedAt 2026-11-12T00:00:00Z");
  });

  test("refuses a new image that is not newer than every deployed image of its engine", () => {
    for (const at of ["2026-11-12T00:00:00Z", "2026-11-01T00:00:00Z"]) {
      expect(
        refusal("final", listed(deployed), [{ ...next[0], releasedAt: at }]),
      ).toContain("is not newer than every deployed claude image");
    }
    // Newer than a retracted image too: it would sort below it otherwise.
    const withRetracted = [
      image("r", claude, "2026-11-15T00:00:00Z", { retracted: true }),
      ...deployed,
    ];
    expect(
      refusal("final", listed(withRetracted), [
        { ...next[0], releasedAt: "2026-11-14T00:00:00Z" },
      ]),
    ).toContain("is not newer than every deployed claude image");
  });

  test("compares times across offsets and fractions as the chart does", () => {
    const offset = [image("n", claude, "2026-11-12T08:00:00+09:00")];
    expect(
      workersOf("final", listed(offset), [
        image("m", claude, "2026-11-11T23:00:00.001Z"),
      ]),
    ).toEqual(["claude m", "claude n"]);
    expect(
      refusal("final", listed(offset), [
        image("m", claude, "2026-11-11T23:00:00Z"),
      ]),
    ).toContain("is not newer");
  });

  test("refuses two deployed images of one engine at the same time", () => {
    const tie = [
      image("n", claude, "2026-11-12T00:00:00Z"),
      image("a", claudeOld, "2026-11-12T00:00:00Z"),
    ];
    expect(refusal("final", listed(tie), next)).toContain(
      "has the releasedAt of the claude image above it",
    );
  });

  test("refuses times that are not RFC 3339 or not a day", () => {
    for (const at of [
      "2026-11-20",
      "2026-02-30T00:00:00Z",
      "2026-11-20T00:00:00",
    ]) {
      expect(
        refusal("final", listed(deployed), [{ ...next[0], releasedAt: at }]),
      ).toContain("next-workers: releasedAt");
    }
  });

  test("refuses a digest under two repositories and a digest listed twice", () => {
    expect(
      refusal("final", listed(deployed), [
        { ...next[0], digest: digest("a"), repository: "other/werft-worker" },
      ]),
    ).toContain("is listed under two repositories");
    expect(
      refusal("final", listed([...deployed, deployed[0] as Entry]), next),
    ).toContain(`the deployed images list ${digest("n")} twice`);
  });
});

describe("next-workers.jq, retracted images", () => {
  test("keeps a retracted image only above the oldest unretracted one kept", () => {
    const deployed = [
      image("r", claudeOld, "2026-11-01T00:00:00Z", { retracted: true }),
      image("a", claudeOld, "2026-10-01T00:00:00Z"),
      image("o", claudeOld, "2026-09-15T00:00:00Z", { retracted: true }),
      image("b", claudeOld, "2026-09-01T00:00:00Z"),
    ];
    expect(
      workersOf("final", listed(deployed), [
        image("n", claude, "2026-11-12T00:00:00Z"),
      ]),
    ).toEqual(["claude n", "claude r retracted", "claude a"]);
  });
});

describe("next-workers.jq, control phase", () => {
  test("passes the deployed list and egress proxy through, and clears the single values", () => {
    const workers = [
      image("n", claude, "2026-11-12T00:00:00Z"),
      image("a", claudeOld, "2026-10-01T00:00:00Z", { retracted: true }),
    ];
    const result = run("control", listed(workers), []);
    expect(result).toEqual({
      ok: true,
      images: {
        worker: { digest: "", runtime: null },
        workerPrevious: { digest: "", runtime: null },
        workers,
        egressProxy,
      },
      stderr: "",
    });
  });

  // A packaged chart lists its own images: the empty list keeps them out.
  test("keeps a single-image install's images as they are, with an empty list", () => {
    const deployed = single(
      {
        digest: digest("a"),
        runtime: claudeOld,
        releasedAt: "2026-10-01T00:00:00Z",
      },
      { digest: digest("o"), runtime: claude },
    );
    expect(run("control", deployed, [])).toEqual({
      ok: true,
      images: {
        workers: [],
        worker: {
          repository: "reg/werft-worker",
          digest: digest("a"),
          runtime: claudeOld,
        },
        workerPrevious: {
          repository: "reg/werft-worker",
          digest: digest("o"),
          runtime: claude,
        },
        egressProxy,
      },
      stderr: "",
    });
    // Deployed without a runtime, it stays without one: null, which clears
    // a runtime the installation's own values file sets.
    expect(run("control", single({ digest: digest("a") }), [])).toEqual({
      ok: true,
      images: {
        workers: [],
        worker: {
          repository: "reg/werft-worker",
          digest: digest("a"),
          runtime: null,
        },
        workerPrevious: {
          repository: "reg/werft-worker",
          digest: "",
          runtime: null,
        },
        egressProxy,
      },
      stderr: "",
    });
  });

  test("refuses an unknown phase", () => {
    expect(refusal("other", listed([]), [])).toContain(
      "phase must be control or final",
    );
  });
});

describe("next-workers.jq, Codex images", () => {
  const codexImage = (c: string) => `reg/werft-worker-codex@${digest(c)}`;
  const leftOut = (where: string, c: string) =>
    `next-workers: left out ${where} ${codexImage(c)}: it runs the codex engine, which no control host installs any more\n`;
  const mixed = [
    image("n", claude, "2026-11-12T00:00:00Z"),
    image("c", codex, "2026-11-12T00:00:00Z"),
    image("a", claudeOld, "2026-10-01T00:00:00Z"),
    image("x", codex, "2026-10-12T00:00:00Z", { retracted: true }),
  ];
  const codexOnly = mixed.filter((e) => e.runtime.engine === "codex");
  const next = [image("m", claude, "2026-11-20T00:00:00Z")];
  const singleCodex = single({
    repository: "reg/werft-worker-codex",
    digest: digest("c"),
    runtime: codex,
  });

  test("api and scheduler refuse to start on what was deployed", () => {
    expect(startRefusals({ workers: mixed })).toHaveLength(2);
    expect(startRefusals(singleCodex.images)).toHaveLength(1);
  });

  test("a list with Codex images: both phases leave them out, retracted ones too, and name each", () => {
    const final = run("final", listed(mixed), next);
    const control = run("control", listed(mixed), []);
    for (const result of [final, control]) {
      if (!result.ok) throw new Error(result.error);
      expect(result.stderr).toBe(
        leftOut("deployed image", "c") + leftOut("deployed image", "x"),
      );
      expect(startRefusals(result.images)).toEqual([]);
    }
    expect(workersOf("final", listed(mixed), next)).toEqual([
      "claude m",
      "claude n",
    ]);
    expect(workersOf("control", listed(mixed), [])).toEqual([
      "claude n",
      "claude a",
    ]);
  });

  test("a list of Codex images only: the final phase lists the release alone, the control phase stops", () => {
    const final = run("final", listed(codexOnly), next);
    if (!final.ok) throw new Error(final.error);
    expect(workersOf("final", listed(codexOnly), next)).toEqual(["claude m"]);
    expect(final.stderr).toBe(
      leftOut("deployed image", "c") + leftOut("deployed image", "x"),
    );
    expect(startRefusals(final.images)).toEqual([]);
    expect(refusal("control", listed(codexOnly), [])).toContain(
      "every deployed image runs the codex engine, which no control host installs any more: skip the control phase",
    );
  });

  test("a single Codex image stops both phases, its engine read from the values or from $known", () => {
    const known = {
      [digest("c")]: { releasedAt: "2026-11-12T00:00:00Z" },
    };
    const stop = `images.worker ${codexImage("c")} runs the codex engine`;
    expect(refusal("final", singleCodex, next, known)).toContain(stop);
    expect(refusal("control", singleCodex, [])).toContain(stop);
    const unpinned = single({
      repository: "reg/werft-worker-codex",
      digest: digest("c"),
    });
    expect(
      refusal("final", unpinned, next, {
        [digest("c")]: { runtime: codex, releasedAt: "2026-11-12T00:00:00Z" },
      }),
    ).toContain(stop);
  });

  test("a Codex images.workerPrevious is left out of the list and cleared in the control phase", () => {
    const deployed = single(
      { digest: digest("a"), runtime: claudeOld },
      {
        repository: "reg/werft-worker-codex",
        digest: digest("c"),
        runtime: codex,
      },
    );
    const final = run("final", deployed, next, {
      [digest("a")]: { releasedAt: "2026-10-01T00:00:00Z" },
      [digest("c")]: { releasedAt: "2026-11-12T00:00:00Z" },
    });
    if (!final.ok) throw new Error(final.error);
    expect(
      (final.images.workers as Entry[]).map((e) => nameOf(e.digest)),
    ).toEqual(["m", "a"]);
    expect(final.stderr).toBe(leftOut("deployed image", "c"));
    expect(startRefusals(final.images)).toEqual([]);
    const control = run("control", deployed, []);
    if (!control.ok) throw new Error(control.error);
    expect(control.images.workerPrevious).toEqual({
      repository: "reg/werft-worker-codex",
      digest: "",
      runtime: null,
    });
    expect(control.stderr).toBe(leftOut("deployed image", "c"));
    expect(startRefusals(control.images)).toEqual([]);
  });

  test("a release's Codex image is left out too", () => {
    const result = run("final", listed(mixed.slice(0, 1)), [
      ...next,
      image("d", codex, "2026-11-20T00:00:00Z"),
    ]);
    if (!result.ok) throw new Error(result.error);
    expect(result.stderr).toBe(leftOut("release image", "d"));
    expect(startRefusals(result.images)).toEqual([]);
  });
  test("the control phase reads a runtime-less image's engine from $known too", () => {
    const fromKnown = {
      [digest("c")]: { runtime: codex, releasedAt: "2026-11-12T00:00:00Z" },
      [digest("a")]: { runtime: claudeOld, releasedAt: "2026-10-01T00:00:00Z" },
    };
    const unpinnedWorker = single({
      repository: "reg/werft-worker-codex",
      digest: digest("c"),
    });
    expect(refusal("control", unpinnedWorker, [], fromKnown)).toContain(
      `images.worker ${codexImage("c")} runs the codex engine`,
    );
    const unpinnedPrevious = single(
      { digest: digest("a") },
      { repository: "reg/werft-worker-codex", digest: digest("c") },
    );
    const control = run("control", unpinnedPrevious, [], fromKnown);
    if (!control.ok) throw new Error(control.error);
    expect(control.images.workerPrevious).toEqual({
      repository: "reg/werft-worker-codex",
      digest: "",
      runtime: null,
    });
    expect(control.stderr).toBe(leftOut("deployed image", "c"));
  });

  test("a Codex image left out of the final list needs no release time", () => {
    const deployed = single(
      { digest: digest("a"), runtime: claudeOld },
      {
        repository: "reg/werft-worker-codex",
        digest: digest("c"),
        runtime: codex,
      },
    );
    expect(
      workersOf("final", deployed, next, {
        [digest("a")]: { releasedAt: "2026-10-01T00:00:00Z" },
      }),
    ).toEqual(["claude m", "claude a"]);
  });

  test("a release of Codex images only stops the final phase", () => {
    expect(
      refusal("final", listed(mixed.slice(0, 1)), [
        image("d", codex, "2026-11-20T00:00:00Z"),
      ]),
    ).toContain(
      "the release images list no image of an engine a control host installs",
    );
  });
  test("one digest under the codex engine and another runtime stops the final phase", () => {
    const claudeAtC = image("c", claude, "2026-11-20T00:00:00Z");
    expect(refusal("final", listed(codexOnly), [claudeAtC])).toContain(
      `${digest("c")} is listed with the codex engine and with another runtime`,
    );
    expect(
      refusal("final", listed(mixed.slice(0, 1)), [
        ...next,
        image("d", codex, "2026-11-20T00:00:00Z"),
        image("d", claude, "2026-11-20T00:00:00Z"),
      ]),
    ).toContain(`${digest("d")} is listed with the codex engine`);
  });
  test("the control phase also stops on one digest under the codex engine and another runtime", () => {
    expect(
      refusal(
        "control",
        listed(codexOnly.slice(0, 1).concat(mixed.slice(0, 1))),
        [image("c", claude, "2026-11-20T00:00:00Z")],
      ),
    ).toContain(
      `${digest("c")} is listed with the codex engine and with another runtime`,
    );
  });

  test("a single image with images.workerPrevious missing or null passes the control phase as before", () => {
    for (const previous of [undefined, null]) {
      const deployed = {
        images: {
          worker: {
            repository: "reg/werft-worker",
            digest: digest("a"),
            runtime: claudeOld,
          },
          ...(previous === undefined ? {} : { workerPrevious: previous }),
          workers: [],
          egressProxy,
        },
      };
      const control = run("control", deployed, []);
      if (!control.ok) throw new Error(control.error);
      expect(control.images.workerPrevious).toEqual({
        repository: null,
        digest: "",
        runtime: null,
      });
    }
  });
});

// What render-check does with the checks above when jq is not on the PATH.
describe("nextWorkersGate", () => {
  const gate = (hasJq: boolean, ci: string | undefined, runs: number) => {
    const errors: string[] = [];
    const skipped: string[] = [];
    const run = nextWorkersGate(hasJq, ci, runs, errors, skipped);
    return { run, errors, skipped };
  };

  test("runs the checks when jq is there, in CI or not", () => {
    for (const ci of [undefined, "", "false", "true"]) {
      expect(gate(true, ci, 8)).toEqual({ run: true, errors: [], skipped: [] });
    }
  });

  test("leaves the checks out and says how many, outside CI", () => {
    for (const ci of [undefined, "", "false", "0", "1"]) {
      expect(gate(false, ci, 8)).toEqual({
        run: false,
        errors: [],
        skipped: ["8 next-workers.jq runs: jq is not on the PATH"],
      });
    }
    expect(gate(false, undefined, 3).skipped).toEqual([
      "3 next-workers.jq runs: jq is not on the PATH",
    ]);
  });

  test("fails in CI, naming how many checks it cannot run", () => {
    expect(gate(false, "true", 8)).toEqual({
      run: false,
      errors: [
        "next-workers: jq is not on the PATH, and CI runs 8 next-workers.jq runs",
      ],
      skipped: [],
    });
    expect(gate(false, "true", 3).errors).toEqual([
      "next-workers: jq is not on the PATH, and CI runs 3 next-workers.jq runs",
    ]);
  });

  test("render-check gates the next-workers.jq checks on it, with its own jq lookup and lists", () => {
    const source = readFileSync(
      join(import.meta.dir, "../deploy/helm/render-check.ts"),
      "utf8",
    );
    // From the gate's opening line to the closing brace at the margin, with
    // the run count assertion the last statement inside it.
    expect(source).toMatch(
      /\nif \(\s*nextWorkersGate\(hasJq, process\.env\.CI, NEXT_WORKERS_RUNS, errors, skipped\)\s*\) \{\n {2}const deployedImage: Entry = \{(?:(?!\n\}\n)[\s\S])*\n {2}if \(first\.ok && nextWorkersRuns !== NEXT_WORKERS_RUNS\) \{\n {4}errors\.push\(\n {6}`next-workers: \$\{nextWorkersRuns\} runs of next-workers\.jq, not \$\{NEXT_WORKERS_RUNS\}`,\n {4}\);\n {2}\}\n\}\n/,
    );
  });
});
