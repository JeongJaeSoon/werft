import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MIGRATION_HELPER_IMAGE } from "@werft-ai/execution-local-docker";
import { suiteFiles } from "../.github/scripts/test-files.ts";
import { LOCAL_LAYERS, layeredServices } from "./compose-layers.ts";

// CI pulls third-party images by Docker Hub's own names through the registry
// mirror .github/actions/registry-mirror sets up, or from the publisher's own
// registry, always by a digest listed here.

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Entry = { name: string; source: string; tag: string; digest: string };
type Step = {
  env?: Record<string, unknown>;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
};
type Job = {
  env?: Record<string, unknown>;
  services?: Record<string, { image?: string }>;
  // A job that calls a reusable workflow has no steps of its own.
  steps?: Step[];
  strategy?: { matrix?: { include?: Entry[] } };
};
type Workflow = { jobs: Record<string, Job> };
const workflow = (path: string) => Bun.YAML.parse(read(path)) as Workflow;

const mirrored =
  workflow(".github/workflows/ci-image-mirror.yml").jobs.mirror?.strategy
    ?.matrix?.include ?? [];

/** `docker.io/library/busybox` → `busybox`, as a Docker Hub short name. */
const shortName = (source: string) =>
  source.replace(/^docker\.io\//, "").replace(/^library\//, "");

/** [name the product uses, tag, digest]: pulled by that name. */
const hub = (
  [
    [
      "postgres",
      "16",
      "a3b7f434b2dc57ce85a67e171163eb8ab1a1ebcb39d27484661f26b1dfbe30d6",
    ],
    [
      "localstack/localstack",
      "3",
      "b279c01f4cfb8f985a482e4014cabc1e2697b9d7a6c8c8db2e40f4d9f93687c7",
    ],
    [
      "busybox",
      "1.36",
      "73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662",
    ],
    [
      "oven/bun",
      "1.4.5",
      "3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18",
    ],
    [
      "moby/buildkit",
      "v0.32.2",
      "28a898719c18a33f4e8000685287fa36fd0dd9560c6440227d3a732d79bb41d8",
    ],
    [
      "docker/dockerfile",
      "1.7",
      "a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e",
    ],
    [
      "curlimages/curl",
      "8.11.1",
      "c1fe1679c34d9784c1b0d1e5f62ac0a79fca01fb6377cdd33e90473c6f9f9a69",
    ],
    [
      "docker",
      "28-dind",
      "2a232a42256f70d78e3cc5d2b5d6b3276710a0de0596c145f627ecfae90282ac",
    ],
    [
      "docker",
      "29.10.2-dind",
      "2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c",
    ],
    [
      "kindest/node",
      "v1.37.0",
      "a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5",
    ],
    [
      "registry",
      "2.8.3",
      "a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373",
    ],
    [
      "istio/pilot",
      "1.32.2",
      "4e01f68ed6978eb34384c30799a748f6b27f69201cb66e949e1dfef4486bcd9d",
    ],
    [
      "istio/proxyv2",
      "1.32.2",
      "70a3c7ecfb675488d3466bcca2e0ed9594aafc46b487ac76e209f37ca3214024",
    ],
  ] as const
).map(([ref, tag, hex]) => ({
  ref: ref as string,
  source: ref as string,
  tag: tag as string,
  digest: `sha256:${hex}`,
}));
/** [where CI pulls it, the name the product uses, tag, digest] */
const published = [
  [
    "ghcr.io/chrislusf/seaweedfs",
    "docker.io/chrislusf/seaweedfs",
    "4.48",
    "sha256:4e61d15fd35994cb1e43e1e553dff106794841fd9a99ade2fc8c8bfce4d7872d",
  ],
  [
    "ghcr.io/open-telemetry/opentelemetry-collector-releases/opentelemetry-collector-contrib",
    "docker.io/otel/opentelemetry-collector-contrib",
    "0.167.0",
    "sha256:f563e1c93442c64c14b6922c9ec92ef611b74af509987e17014e685d64f2b8d0",
  ],
  [
    "quay.io/keycloak/keycloak",
    "quay.io/keycloak/keycloak",
    "26.8.1",
    "sha256:3f3c5f8e03c614774b4bd9173b88391fefa4153bfc010d8012d59ad825377332",
  ],
] as const;
const listed = [
  ...hub,
  ...mirrored.map((entry) => ({
    ...entry,
    ref: `ghcr.io/jeongjaesoon/werft-ci/${entry.name}`,
  })),
  ...published.map(([ref, source, tag, digest]) => ({
    ref,
    source,
    tag,
    digest,
  })),
];
/** `docker.io/x:1@<digest>` and `x@<digest>` name the same image. */
const normalize = (reference: string) =>
  reference.replace(/^docker\.io\//, "").replace(/:[^/:@]+@/, "@");
/** The listed image a reference names, if any. */
const resolve = (reference: string | undefined) =>
  listed.find(
    ({ ref, digest }) => `${ref}@${digest}` === normalize(reference ?? ""),
  );
/** `name:tag@digest`, as compose files and Dockerfiles spell it. */
const spelled = (entry: (typeof listed)[number] | undefined) =>
  entry && `${shortName(entry.source)}:${entry.tag}@${entry.digest}`;
const ciText = read(".github/workflows/ci.yml");
const ci = workflow(".github/workflows/ci.yml");
const MIRROR_ACTION = "./.github/actions/registry-mirror";
const workflows = [
  ...new Bun.Glob(".github/workflows/*.yml").scanSync({ cwd: root, dot: true }),
];

/** A service image, or the non-empty literal of `matrix.x && '<image>' || ''`. */
const serviceImages = Object.values(ci.jobs).flatMap((job) =>
  Object.values(job.services ?? {}).map(({ image = "" }) => {
    const literal = image.match(/'([^']+)'/)?.[1];
    return literal ?? image;
  }),
);

/** Every `*_IMAGE` variable ci.yml sets, job-level or per step. */
const imageVariables = Object.values(ci.jobs).flatMap((job) =>
  [job.env, ...(job.steps ?? []).map((step) => step.env)].flatMap((env) =>
    Object.entries(env ?? {}).filter(([key]) => key.endsWith("_IMAGE")),
  ),
);

describe("the listed images", () => {
  test("only the image built here is still copied to ghcr", () => {
    expect(mirrored.length).toBeGreaterThan(0);
    for (const { name, digest } of mirrored) {
      expect(name).toBe("kind-node-crun");
      expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
  });

  test("busybox is the workspace-migration helper, bun the app base", () => {
    expect(resolve(DEFAULT_MIGRATION_HELPER_IMAGE)?.source).toBe("busybox");
    const dockerfiles = [...new Bun.Glob("apps/*/Dockerfile").scanSync(root)];
    expect(dockerfiles.length).toBeGreaterThan(0);
    for (const dockerfile of dockerfiles) {
      const base = read(dockerfile).match(/^ARG BUN_IMAGE=(\S+)$/m)?.[1];
      expect({ dockerfile, base }).toEqual({
        dockerfile,
        base: spelled(resolve(base)),
      });
    }
  });

  test("the inode helper CI builds stands on the worker's base", () => {
    const worker = read("apps/worker/Dockerfile").match(
      /^ARG BUN_IMAGE=\S+@(sha256:[0-9a-f]{64})$/m,
    )?.[1];
    expect(ciText).toContain(`"FROM oven/bun@${worker}"`);
  });
});

describe("images.yml", () => {
  const imagesText = read(".github/workflows/images.yml");
  const images = Bun.YAML.parse(imagesText) as Workflow & {
    env: Record<string, string>;
  };
  const steps = (action: string) =>
    Object.values(images.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => step.uses?.startsWith(`${action}@`));
  /** `${{ <body> }}`, spelled so the linter does not read a template slot. */
  const expression = (body: string) => `\${{ ${body} }}`;

  test("builds every app on the Dockerfiles' base and frontend, by digest", () => {
    const base = resolve(images.env.BUN_IMAGE);
    const frontend = resolve(images.env.DOCKERFILE_FRONTEND_IMAGE);
    expect([base?.source, frontend?.source]).toEqual([
      "oven/bun",
      "docker/dockerfile",
    ]);
    for (const dockerfile of new Bun.Glob("apps/*/Dockerfile").scanSync(root)) {
      const source = read(dockerfile);
      expect(source).toContain(`@${base?.digest}\n`);
      expect(source).toStartWith(
        `# syntax=docker/dockerfile:${frontend?.tag}\n`,
      );
    }
    const builds = steps("docker/build-push-action");
    expect(builds.length).toBe(2);
    const common = (version: string) =>
      `BUN_IMAGE=${expression("env.BUN_IMAGE")}\n` +
      `BUILDKIT_SYNTAX=${expression("env.DOCKERFILE_FRONTEND_IMAGE")}\n` +
      `APT_UPGRADE_KEY=${expression("steps.meta.outputs.apt-upgrade-key")}\n` +
      // The version the built-in MCP server reports and links its docs at,
      // and the image's version label. publish-main builds as the release
      // its run makes (release-auto.sh image-version); `build` ships nothing.
      `WERFT_VERSION=${version}\n`;
    const args = builds.map((build) => build.with?.["build-args"]);
    expect(args).toEqual([
      common(expression("github.sha")),
      common(expression("steps.meta.outputs.version")),
    ]);
  });

  test("pulls BuildKit from the mirror before buildx is set up", () => {
    expect(resolve(images.env.BUILDKIT_IMAGE)?.source).toBe("moby/buildkit");
    const setups = steps("docker/setup-buildx-action");
    expect(setups.length).toBe(6);
    for (const setup of setups)
      expect(setup.with?.["driver-opts"]).toBe(
        `image=${expression("env.BUILDKIT_IMAGE")}`,
      );
    for (const [job, { steps = [] }] of Object.entries(images.jobs)) {
      const setup = steps.findIndex((step) =>
        step.uses?.startsWith("docker/setup-buildx-action@"),
      );
      if (setup < 0) continue;
      const mirror = steps
        .slice(0, setup)
        .find((step) => step.uses === MIRROR_ACTION);
      const logsIn = steps.some((step) =>
        step.uses?.startsWith("docker/login-action@"),
      );
      expect({
        job,
        pulls: mirror?.with?.pull,
        // A job that logs in keeps its DOCKER_CONFIG for every other step.
        stepOnly: mirror?.with?.anonymous === "step",
      }).toEqual({
        job,
        pulls: expression("env.BUILDKIT_IMAGE"),
        stepOnly: logsIn,
      });
    }
  });

  test("builds with a BuildKit that looks on the mirror and cannot reach Docker Hub", () => {
    for (const [job, { steps = [] }] of Object.entries(images.jobs)) {
      const build = steps.findIndex((step) =>
        step.uses?.startsWith("docker/build-push-action@"),
      );
      if (build < 0) continue;
      const setup = steps.find((step) =>
        step.uses?.startsWith("docker/setup-buildx-action@"),
      );
      expect(setup?.with?.["buildkitd-config-inline"]).toContain(
        'mirrors = ["mirror.gcr.io"]',
      );
      expect({
        job,
        blocked: steps
          .slice(0, build)
          .some((step) =>
            /buildx_buildkit_.*registry-1\.docker\.io.*\/etc\/hosts/.test(
              step.run ?? "",
            ),
          ),
      }).toEqual({ job, blocked: true });
    }
  });

  test("names no third-party image by tag alone", () => {
    for (const { source, tag } of listed)
      expect(imagesText).not.toContain(`${shortName(source)}:${tag}`);
  });
});

describe("assert-no-docker-hub-images.sh", () => {
  const script = join(root, ".github/scripts/assert-no-docker-hub-images.sh");
  /**
   * Runs the check against a fake daemon: `info` prints `mirrors`, `images`
   * lists one id, and `image inspect` prints `listing` as the RepoDigests of
   * what it holds. `hub` is what Docker Hub's registry name resolves to.
   */
  const daemon =
    'case "$1" in info) printf "%s" "$MIRRORS" ;; images) echo sha256:1 ;; image) printf "%s" "$LISTING" ;; esac';
  const check = (
    listing: string,
    { mirrors = "[]", hub = "54.0.0.1", fake = daemon } = {},
  ) => {
    const result = Bun.spawnSync(["bash", script, "bash", "-c", fake, "_"], {
      env: {
        ...process.env,
        LISTING: listing,
        MIRRORS: mirrors,
        HUB_RESOLVE: `echo ${hub}`,
      },
    });
    return { code: result.exitCode, out: result.stdout.toString() };
  };
  const at = `@sha256:${"a".repeat(64)}`;
  const digests = (...names: string[]) =>
    names.map((name) => `${name}${at}`).join("\n");
  const mirror = "[https://mirror.gcr.io/]";

  test("passes other registries and the runner's own images", () => {
    const listing = digests(
      "ghcr.io/chrislusf/seaweedfs",
      "ghcr.io/github/gh-aw-firewall/squid",
      "localhost:5000/scratch",
    );
    expect(check(listing).code).toBe(0);
  });

  test("passes Docker Hub's names when only the mirror could serve them", () => {
    const listing = digests("busybox", "oven/bun", "docker.io/istio/pilot");
    for (const hub of ["127.0.0.1", "::1"])
      expect(check(listing, { mirrors: mirror, hub }).code).toBe(0);
  });

  test("fails on a Docker Hub image pulled by tag, even from the mirror", () => {
    const listing = [
      // Pulled by tag: the repository has a tag beside its digest.
      `alpine${at} alpine:3`,
      // Pulled by digest, then tagged under another name.
      `busybox${at} local/helper:1`,
      `ghcr.io/o/r${at} ghcr.io/o/r:1`,
    ].join("\n");
    const { code, out } = check(listing, { mirrors: mirror, hub: "::1" });
    expect(code).toBe(1);
    expect(out.match(/::error::.*/g)).toEqual([
      "::error::alpine was pulled by tag; name it by digest",
    ]);
  });

  test("skips an image built on the daemon, which has no RepoDigests", () => {
    expect(check("").code).toBe(0);
  });

  test("fails on every Docker Hub name while Docker Hub could have served it", () => {
    const names = [
      "alpine",
      "localstack/localstack",
      "docker.io/library/postgres",
      // Looks like ghcr, but without a dot it is a Docker Hub user.
      "ghcr-io/jeongjaesoon/werft-ci/busybox",
    ];
    const listing = digests("ghcr.io/chrislusf/seaweedfs", ...names);
    for (const daemonSays of [
      {},
      // The mirror without the block: a miss falls back to Docker Hub.
      { mirrors: mirror },
      // The block without the mirror: whatever is held came another way.
      { hub: "127.0.0.1" },
    ]) {
      const { code, out } = check(listing, daemonSays);
      expect(code).toBe(1);
      for (const name of names)
        expect(out).toContain(`::error::${name} may have come from Docker Hub`);
      expect(out).not.toContain("::error::ghcr.io/");
    }
  });

  test("fails when the daemon cannot be listed", () => {
    expect(check("", { fake: "exit 3" }).code).not.toBe(0);
  });

  test("runs after the tests in every Docker job", () => {
    const steps = (job: string) =>
      JSON.stringify(ci.jobs[job]?.steps ?? []).includes(
        "assert-no-docker-hub-images.sh",
      );
    expect(steps("integration-domain")).toBe(true);
    expect(steps("workspace-quota")).toBe(true);
    expect(steps("e2e")).toBe(true);
    expect(steps("quickstart")).toBe(true);
  });
});

describe("the registry mirror", () => {
  test("is set up in every job that names a Docker Hub image", () => {
    const missing: string[] = [];
    let found = 0;
    for (const path of workflows) {
      // It copies and checks by skopeo; no daemon pulls anything.
      if (path.endsWith("ci-image-mirror.yml")) continue;
      for (const [name, job] of Object.entries(workflow(path).jobs)) {
        const text = JSON.stringify(job);
        const pulls =
          text.includes("compose.ci-mirror.yml") ||
          hub.some(({ ref, digest }) => text.includes(`${ref}@${digest}`));
        if (!pulls) continue;
        found += 1;
        if (!job.steps?.some((step) => step.uses === MIRROR_ACTION))
          missing.push(`${path}: ${name}`);
      }
    }
    expect(found).toBeGreaterThan(5);
    expect(missing).toEqual([]);
  });

  // docker.service takes 3 starts a minute, two of them the runner's boot.
  test("clears the start limit before every restart of docker", () => {
    for (const name of ["registry-mirror", "image-cache"]) {
      const action = read(`.github/actions/${name}/action.yml`);
      expect(action.match(/systemctl restart docker/g)?.length).toBe(1);
      expect(action).toMatch(
        /sudo systemctl reset-failed docker\.service\n\s+sudo systemctl restart docker \|\| \{ systemctl status docker /,
      );
    }
  });

  // Whatever a job runs, such as a suite that lays the overlay on by itself.
  test("is set up in every job that runs the Docker Hub check", () => {
    const checked: string[] = [];
    for (const path of workflows) {
      for (const [name, { steps = [] }] of Object.entries(
        workflow(path).jobs,
      )) {
        if (
          !steps.some((step) =>
            step.run?.includes("assert-no-docker-hub-images.sh"),
          )
        )
          continue;
        checked.push(`${path}: ${name}`);
        const mirror = steps.findIndex((step) => step.uses === MIRROR_ACTION);
        const login = steps.findIndex((step) =>
          step.uses?.startsWith("docker/login-action@"),
        );
        expect({ path, name, mirror: mirror > -1 }).toEqual({
          path,
          name,
          mirror: true,
        });
        // In `job` mode a login made earlier is left behind with its
        // configuration.
        if (login > -1 && steps[mirror]?.with?.anonymous !== "step")
          expect({ path, name, first: mirror < login }).toEqual({
            path,
            name,
            first: true,
          });
      }
    }
    for (const job of ["compat", "resume"])
      expect(checked).toContain(`.github/workflows/worker-compat.yml: ${job}`);
  });

  test("is set up before the image cache and anything that pulls", () => {
    for (const path of workflows) {
      for (const [name, { steps = [] }] of Object.entries(
        workflow(path).jobs,
      )) {
        const mirror = steps.findIndex((step) => step.uses === MIRROR_ACTION);
        const cache = steps.findIndex(
          (step) => step.uses === "./.github/actions/image-cache",
        );
        if (mirror < 0 || cache < 0) continue;
        expect({ path, name, first: mirror < cache }).toEqual({
          path,
          name,
          first: true,
        });
      }
    }
  });

  test("blocks Docker Hub and hands the daemon the mirror", () => {
    const action = read(".github/actions/registry-mirror/action.yml");
    expect(action).toContain('"registry-mirrors"');
    expect(action).toContain("127.0.0.1 registry-1.docker.io");
    expect(action).toContain("::1 registry-1.docker.io");
    // Before it blocks Docker Hub, it refuses an image already held from there.
    expect(
      action.indexOf('assert-no-docker-hub-images.sh" docker'),
    ).toBeLessThan(action.indexOf('"registry-mirrors"'));
    expect(action).toContain('assert-no-docker-hub-images.sh" docker');
  });
});

describe("ci.yml", () => {
  test("names no image outside the listed ones", () => {
    for (const image of serviceImages) expect(resolve(image)).toBeDefined();
    for (const [variable, value] of imageVariables) {
      const text = String(value);
      // Each image an expression chooses between, or the value itself.
      const images = text.startsWith("${{")
        ? [...text.matchAll(/'([^']+)'/g)].map(([, image = ""]) => image)
        : [text];
      expect({ variable, images: images.length > 0 }).toEqual({
        variable,
        images: true,
      });
      for (const image of images) {
        // Or an image a step builds on the daemon, which nothing pulls.
        const ok =
          resolve(image) !== undefined || ciText.includes(`-t ${image}`);
        expect({ variable, image, ok }).toEqual({ variable, image, ok: true });
      }
    }
    // `docker run` arguments are not parsed: no ghcr or quay name may go
    // without a digest, and no listed image by its tag alone.
    const loose = (
      ciText.replace(/^\s*#.*$/gm, "").match(/(ghcr|quay)\.io\/[^\s'"\\]+/g) ??
      []
    ).filter((name) => !/@sha256:[0-9a-f]{64}$/.test(name));
    expect(loose).toEqual([]);
    for (const { source, tag } of listed) {
      expect(ciText).not.toContain(`${shortName(source)}:${tag}`);
    }
  });

  test("every workflow and CI overlay names a listed image", () => {
    const references = [
      ".github/workflows/*.yml",
      "{tests,scripts}/**/compose*.yml",
      ".github/kind-node-crun/Dockerfile",
    ]
      .flatMap((glob) => [
        ...new Bun.Glob(glob).scanSync({ cwd: root, dot: true }),
      ])
      .flatMap(
        (file) =>
          read(file).match(
            /(?<![\w./:-])[a-z0-9][\w./:-]*@sha256:[0-9a-f]{64}/g,
          ) ?? [],
      );
    expect(references.length).toBeGreaterThan(published.length);
    expect(references.filter((reference) => !resolve(reference))).toEqual([]);
  });

  test("hands no suite's migrator the Docker Hub helper directly", () => {
    // The migrator never pulls its helper, so a real daemon in CI has only
    // the digest ci.yml pulled. Unit suites with a fake daemon may name it.
    for (const file of suiteFiles(root).filter((file) =>
      file.endsWith(".integration.test.ts"),
    ))
      expect({
        file,
        direct: read(file).includes(
          "helperImage: DEFAULT_MIGRATION_HELPER_IMAGE",
        ),
      }).toEqual({ file, direct: false });
  });

  test("pins every image a suite pulls itself", () => {
    // variable → its string-literal fallback, if it has one
    const overrides = new Map<string, string | undefined>();
    for (const file of suiteFiles(root)) {
      for (const [, variable = "", fallback] of read(file).matchAll(
        /process\.env\.([A-Z_]+_IMAGE)\b(?:\s*(?:\?\?|\|\|)\s*"([^"]+)")?/g,
      )) {
        if (!overrides.get(variable)) overrides.set(variable, fallback);
      }
    }
    expect([...overrides.keys()]).toContain(
      "EXECUTION_WORKSPACE_MIGRATION_IMAGE",
    );
    const integrationEnv = ci.jobs["integration-domain"]?.env ?? {};
    for (const [variable, fallback] of overrides) {
      const entry = resolve(String(integrationEnv[variable] ?? ""));
      expect({ variable, listed: entry !== undefined }).toEqual({
        variable,
        listed: true,
      });
      // The pin is the version the suite runs locally.
      if (fallback && entry) {
        expect(`${shortName(entry.source)}:${entry.tag}`).toBe(fallback);
      }
    }
  });
});

const CACHE_OVERLAY = "tests/e2e/compose.ci-cache.yml";

describe("the image build cache overlay", () => {
  type Build = {
    args?: Record<string, string>;
    cache_from?: string[];
    cache_to?: string[];
  };
  const overlay = (
    Bun.YAML.parse(read(CACHE_OVERLAY)) as {
      services: Record<string, { build?: Build }>;
    }
  ).services;
  const stack = layeredServices<{ build?: unknown }>(LOCAL_LAYERS);

  test("every built service reads main's images.yml scopes and writes nothing", () => {
    const built = Object.entries(stack)
      .filter(([, { build }]) => build)
      .map(([service]) => service)
      .sort();
    expect(Object.keys(overlay).sort()).toEqual(built);
    for (const [service, { build }] of Object.entries(overlay)) {
      expect({ service, cacheTo: build?.cache_to }).toEqual({
        service,
        cacheTo: undefined,
      });
      expect(build?.cache_from?.length).toBeGreaterThan(0);
      for (const source of build?.cache_from ?? []) {
        expect(source).toMatch(
          /^type=gha,scope=images-(control-host|worker|egress-proxy)-amd64$/,
        );
      }
      expect(build?.args).toEqual({
        APT_UPGRADE_KEY: "$" + "{APT_UPGRADE_KEY:-}",
      });
    }
  });

  test("only the jobs that hand builds the cache runtime lay it over the stack", () => {
    for (const job of ["e2e", "conformance", "quickstart", "k8s-smoke"]) {
      const steps = ci.jobs[job]?.steps ?? [];
      const runtime = steps.findIndex(
        (step) => step.uses === "./.github/actions/image-cache",
      );
      const consumer = steps.findIndex(({ env = {} }) =>
        Object.values(env).some(
          (value) =>
            String(value).includes(CACHE_OVERLAY) || "IMAGE_CACHE_ARCH" in env,
        ),
      );
      expect({ job, runtime: runtime > -1 }).toEqual({ job, runtime: true });
      expect({ job, before: consumer > runtime }).toEqual({
        job,
        before: true,
      });
    }
    // up.sh reads the cache and never names one to write.
    const up = read("deploy/kind/up.sh");
    expect(up).toContain("--cache-from");
    expect(up).not.toContain("--cache-to");
    // The action never configures a cache to write either.
    expect(read(".github/actions/image-cache/action.yml")).not.toMatch(
      /cache[-_]to/,
    );
  });
});

type Service = {
  image?: string;
  build?: { dockerfile?: string; args?: Record<string, string> };
};
const services = (path: string) =>
  (Bun.YAML.parse(read(path)) as { services: Record<string, Service> })
    .services;

describe("the e2e compose overlay", () => {
  // `e2e` and `quickstart` start the product compose stack; CI lays this over it.
  const OVERLAY = "tests/e2e/compose.ci-mirror.yml";
  const stack = layeredServices<Service>(LOCAL_LAYERS);
  const overlay = services(OVERLAY);

  test("pulls every third-party image of the stack by the stack's digest", () => {
    // Any other image, a variable or not, is pulled and needs a listed digest.
    const built = new Set(
      Object.values(stack).flatMap(({ build, image }) =>
        build && image ? [image] : [],
      ),
    );
    const pulled = Object.entries(stack).filter(
      ([, { image }]) => image !== undefined && !built.has(image),
    );
    expect(pulled.length).toBeGreaterThan(0);
    for (const [service, { image }] of pulled) {
      const entry = resolve(overlay[service]?.image ?? image);
      expect({ service, image }).toEqual({ service, image: spelled(entry) });
    }
  });

  test("builds every app on the Dockerfile's base and a pinned frontend", () => {
    const built = Object.entries(stack).filter(([, { build }]) => build);
    expect(built.length).toBeGreaterThan(0);
    for (const [service, { build }] of built) {
      const dockerfile = read(build?.dockerfile ?? "");
      const base = dockerfile.match(/^ARG BUN_IMAGE=(\S+)$/m)?.[1];
      const syntax = dockerfile.match(/^# syntax=(\S+)$/m)?.[1];
      const args = overlay[service]?.build?.args ?? {};
      const frontend = resolve(args.BUILDKIT_SYNTAX);
      expect({ service, base, syntax }).toEqual({
        service,
        base: spelled(resolve(base)),
        syntax: frontend && `${shortName(frontend.source)}:${frontend.tag}`,
      });
    }
  });
});

describe("the D2 gate workflow", () => {
  // d2-gate.yml runs scripts/d2-gate/run.sh on the product stack
  // with the e2e overlay.
  const text = read(".github/workflows/d2-gate.yml");
  const steps = workflow(".github/workflows/d2-gate.yml").jobs["d2-gate"]
    ?.steps;

  test("pins the gate's own services by a listed digest", () => {
    const pinned = Object.values(
      services("scripts/d2-gate/compose.yml"),
    ).flatMap(({ image }) => (image ? [image] : []));
    expect(pinned.length).toBeGreaterThan(0);
    for (const image of pinned) expect(spelled(resolve(image))).toBe(image);
  });

  test("runs daily and by dispatch only: no pull request or push starts it", () => {
    const { on } = Bun.YAML.parse(text) as { on: Record<string, unknown> };
    expect(Object.keys(on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(on.schedule).toEqual([{ cron: "11 7 * * *" }]);
  });

  test("lays the overlay over the stack, and checks nothing came from Docker Hub", () => {
    const gate = steps?.find((step) => step.run === "scripts/d2-gate/run.sh");
    expect(gate?.env?.D2_GATE_COMPOSE_OVERRIDE).toBe(
      "tests/e2e/compose.ci-mirror.yml",
    );
    expect(text).toContain("assert-no-docker-hub-images.sh docker");
  });
});

describe("the Keycloak login workflow", () => {
  // keycloak-login.yml starts the product stack with infra/compose.keycloak.yml,
  // whose image is already off Docker Hub, and lays the e2e overlays over it.
  const text = read(".github/workflows/keycloak-login.yml");

  test("lays the overlays over the stack, and checks nothing came from Docker Hub", () => {
    expect(text).toContain(
      `tests/e2e/compose.ci-mirror.yml ${CACHE_OVERLAY}) `,
    );
    expect(text).toContain("assert-no-docker-hub-images.sh docker");
  });
});
