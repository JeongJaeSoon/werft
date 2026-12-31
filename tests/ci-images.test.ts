import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MIGRATION_HELPER_IMAGE } from "@werft-ai/execution-local-docker";
import { suiteFiles } from "../.github/scripts/test-files.ts";
import { LOCAL_LAYERS, layeredServices } from "./compose-layers.ts";

// CI pulls third-party images from a registry their publisher serves outside
// Docker Hub or, where there is none, from its ghcr.io mirror, always by
// digest. Every reference must be on one of those two lists, and every image a
// suite pulls on its own must be pointed at one.

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const MIRROR = "ghcr.io/jeongjaesoon/werft-ci/";
const MIRROR_REF =
  /^ghcr\.io\/jeongjaesoon\/werft-ci\/([a-z0-9-]+)@(sha256:[0-9a-f]{64})$/;

type Entry = { name: string; source: string; tag: string; digest: string };
type Job = {
  env?: Record<string, unknown>;
  services?: Record<string, { image?: string }>;
  steps?: { env?: Record<string, unknown>; uses?: string }[];
  strategy?: { matrix?: { include?: Entry[] } };
};
type Workflow = { jobs: Record<string, Job> };

const mirrored =
  (Bun.YAML.parse(read(".github/workflows/ci-image-mirror.yml")) as Workflow)
    .jobs.mirror?.strategy?.matrix?.include ?? [];
/** [where CI pulls it, the name the product uses, tag, digest] */
const published = [
  [
    "public.ecr.aws/docker/library/postgres",
    "docker.io/library/postgres",
    "16",
    "sha256:a3b7f434b2dc57ce85a67e171163eb8ab1a1ebcb39d27484661f26b1dfbe30d6",
  ],
  [
    "public.ecr.aws/docker/library/busybox",
    "docker.io/library/busybox",
    "1.36",
    "sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662",
  ],
  [
    "public.ecr.aws/docker/library/docker",
    "docker.io/library/docker",
    "28-dind",
    "sha256:2a232a42256f70d78e3cc5d2b5d6b3276710a0de0596c145f627ecfae90282ac",
  ],
  [
    "public.ecr.aws/docker/library/docker",
    "docker.io/library/docker",
    "29.10.2-dind",
    "sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c",
  ],
  [
    "public.ecr.aws/docker/library/registry",
    "docker.io/library/registry",
    "2.8.3",
    "sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373",
  ],
  [
    "public.ecr.aws/localstack/localstack",
    "docker.io/localstack/localstack",
    "3",
    "sha256:b279c01f4cfb8f985a482e4014cabc1e2697b9d7a6c8c8db2e40f4d9f93687c7",
  ],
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
  ...mirrored.map((entry) => ({ ...entry, ref: `${MIRROR}${entry.name}` })),
  ...published.map(([ref, source, tag, digest]) => ({
    ref,
    source,
    tag,
    digest,
  })),
];
/** The listed image a `<registry path>@<digest>` reference names, if any. */
const resolve = (reference: string | undefined) =>
  listed.find(({ ref, digest }) => `${ref}@${digest}` === reference);
const ciText = read(".github/workflows/ci.yml");
const ci = Bun.YAML.parse(ciText) as Workflow;

/** `docker.io/library/busybox` → `busybox`, as a Docker Hub short name. */
const shortName = (source: string) =>
  source.replace(/^docker\.io\//, "").replace(/^library\//, "");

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

describe("the mirror list", () => {
  test("names each digest once, from Docker Hub or the one image built here", () => {
    expect(mirrored.length).toBeGreaterThan(0);
    // A name may carry two digests while a bump is under way.
    const keys = new Set(
      mirrored.map(({ name, digest }) => `${name}@${digest}`),
    );
    expect(keys.size).toBe(mirrored.length);
    for (const { name, source, tag, digest } of mirrored) {
      expect(name).toMatch(/^[a-z0-9-]+$/);
      // ci-kind-node.yml's image and no other of our own packages.
      if (source !== `${MIRROR}kind-node-crun`)
        expect(source).toMatch(/^docker\.io\/[a-z0-9._/-]+$/);
      else expect(name).toBe("kind-node-crun");
      expect(typeof tag).toBe("string");
      expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
  });

  test("busybox is the workspace-migration helper, bun the app base", () => {
    const [, helperDigest] = DEFAULT_MIGRATION_HELPER_IMAGE.split("@");
    expect(listed.find(({ digest }) => digest === helperDigest)?.source).toBe(
      "docker.io/library/busybox",
    );
    const dockerfiles = [...new Bun.Glob("apps/*/Dockerfile").scanSync(root)];
    expect(dockerfiles.length).toBeGreaterThan(0);
    for (const dockerfile of dockerfiles) {
      const base = read(dockerfile).match(/^ARG BUN_IMAGE=(\S+)$/m)?.[1];
      const bun = resolve(`${MIRROR}bun@${base?.split("@")[1]}`);
      expect({ dockerfile, base }).toEqual({
        dockerfile,
        base: `${shortName(bun?.source ?? "")}:${bun?.tag}@${bun?.digest}`,
      });
    }
  });

  test("the inode helper CI builds stands on the worker's base", () => {
    const worker = read("apps/worker/Dockerfile").match(
      /^ARG BUN_IMAGE=\S+@(sha256:[0-9a-f]{64})$/m,
    )?.[1];
    expect(ciText).toContain(`"FROM ${MIRROR}bun@${worker}"`);
  });
});

describe("images.yml", () => {
  // the app builds pull their base and BuildKit from the mirror too.
  type Step = { uses?: string; with?: Record<string, unknown> };
  const imagesText = read(".github/workflows/images.yml");
  const images = Bun.YAML.parse(imagesText) as {
    env: Record<string, string>;
    // A job that calls a reusable workflow has no steps of its own.
    jobs: Record<string, { steps?: Step[] }>;
  };
  const steps = (action: string) =>
    Object.values(images.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => step.uses?.startsWith(`${action}@`));
  /** `${{ <body> }}`, spelled so the linter does not read a template slot. */
  const expression = (body: string) => `\${{ ${body} }}`;
  const pinned = (variable: string) => {
    const reference = String(images.env[variable]);
    const [, name = ""] = reference.match(MIRROR_REF) ?? [];
    return { name, entry: resolve(reference) };
  };

  test("builds every app on the Dockerfiles' base and frontend, from the mirror", () => {
    const base = pinned("BUN_IMAGE");
    const frontend = pinned("DOCKERFILE_FRONTEND_IMAGE");
    expect({
      base: [base.name, base.entry !== undefined],
      frontend: [frontend.name, frontend.entry !== undefined],
    }).toEqual({ base: ["bun", true], frontend: ["dockerfile", true] });
    for (const dockerfile of new Bun.Glob("apps/*/Dockerfile").scanSync(root)) {
      const source = read(dockerfile);
      expect(source).toContain(`@${base.entry?.digest}\n`);
      expect(source).toStartWith(
        `# syntax=docker/dockerfile:${frontend.entry?.tag}\n`,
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

  test("runs BuildKit from the mirror wherever buildx is set up", () => {
    const { name, entry } = pinned("BUILDKIT_IMAGE");
    expect({ name, mirrored: entry !== undefined }).toEqual({
      name: "buildkit",
      mirrored: true,
    });
    const setups = steps("docker/setup-buildx-action");
    expect(setups.length).toBe(6);
    for (const setup of setups)
      expect(setup.with?.["driver-opts"]).toBe(
        `image=${expression("env.BUILDKIT_IMAGE")}`,
      );
  });

  test("names no Docker Hub image", () => {
    for (const { source, tag } of listed.filter(({ source }) =>
      source.startsWith("docker.io/"),
    ))
      expect(imagesText).not.toContain(`${shortName(source)}:${tag}`);
  });
});

describe("assert-no-docker-hub-images.sh", () => {
  const script = join(root, ".github/scripts/assert-no-docker-hub-images.sh");
  /**
   * Runs the check against a fake daemon: `images` lists one id, and
   * `image inspect` prints `listing` as the RepoDigests of what it holds.
   */
  const daemon =
    'case "$1" in images) echo sha256:1 ;; image) printf "%s" "$LISTING" ;; esac';
  const check = (listing: string, fake = daemon) => {
    const result = Bun.spawnSync(["bash", script, "bash", "-c", fake, "_"], {
      env: { ...process.env, LISTING: listing },
    });
    return { code: result.exitCode, out: result.stdout.toString() };
  };
  const at = `@sha256:${"a".repeat(64)}`;
  const digests = (...names: string[]) =>
    names.map((name) => `${name}${at}`).join("\n");

  test("passes the mirror and the runner's own images", () => {
    const listing = digests(
      `${MIRROR}busybox`,
      `${MIRROR}postgres`,
      "ghcr.io/github/gh-aw-firewall/squid",
      "localhost:5000/scratch",
    );
    expect(check(listing).code).toBe(0);
  });

  test("skips an image built on the daemon, which has no RepoDigests", () => {
    expect(check("").code).toBe(0);
  });

  test("fails on every Docker Hub name, naming it", () => {
    const { code, out } = check(
      digests(
        `${MIRROR}busybox`,
        "alpine",
        "localstack/localstack",
        "docker.io/library/postgres",
        // Looks like the mirror, but without a dot it is a Docker Hub user.
        "ghcr-io/jeongjaesoon/werft-ci/busybox",
      ),
    );
    expect(code).toBe(1);
    for (const name of [
      "alpine",
      "localstack/localstack",
      "docker.io/library/postgres",
      "ghcr-io/jeongjaesoon/werft-ci/busybox",
    ]) {
      expect(out).toContain(`::error::${name} came from Docker Hub`);
    }
    expect(out).not.toContain(`::error::${MIRROR}`);
  });

  test("fails when the daemon cannot be listed", () => {
    expect(check("", "exit 3").code).not.toBe(0);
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

describe("ci.yml", () => {
  test("names no image off the lists", () => {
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
    // `docker run` arguments are not parsed; no Docker Hub tag may appear at all.
    for (const { source, tag } of listed.filter(({ source }) =>
      source.startsWith("docker.io/"),
    )) {
      expect(ciText).not.toContain(`${shortName(source)}:${tag}`);
    }
  });

  test("every workflow and CI overlay names a listed image", () => {
    const files = [
      ".github/workflows/*.yml",
      "{tests,scripts}/**/compose*.yml",
      ".github/kind-node-crun/Dockerfile",
    ].flatMap((glob) => [
      ...new Bun.Glob(glob).scanSync({ cwd: root, dot: true }),
    ]);
    const references = files.flatMap(
      (file) =>
        read(file).match(
          /(ghcr\.io|public\.ecr\.aws|quay\.io)\/[^\s'"\\]+@sha256:[0-9a-f]{64}/g,
        ) ?? [],
    );
    expect(references.length).toBeGreaterThan(published.length);
    expect(references.filter((reference) => !resolve(reference))).toEqual([]);
  });

  test("hands no suite's migrator the Docker Hub helper directly", () => {
    // The migrator never pulls its helper, so a real daemon in CI has only
    // the mirror's copy. Unit suites with a fake daemon may name it.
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

  test("points every image a suite pulls itself at the mirror", () => {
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
      const image = String(integrationEnv[variable] ?? "");
      const entry = resolve(image);
      expect({ variable, listed: entry !== undefined }).toEqual({
        variable,
        listed: true,
      });
      // CI runs the version the suite runs locally.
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

describe("the e2e compose overlay", () => {
  // `e2e` and `quickstart` start the product compose stack, whose
  // images stay on Docker Hub for local users; CI lays this over it.
  const OVERLAY = "tests/e2e/compose.ci-mirror.yml";
  type Service = {
    image?: string;
    build?: { dockerfile?: string; args?: Record<string, string> };
  };
  const services = (path: string) =>
    (Bun.YAML.parse(read(path)) as { services: Record<string, Service> })
      .services;
  const stack = layeredServices<Service>(LOCAL_LAYERS);
  const overlay = services(OVERLAY);

  test("pulls every third-party image of the stack from a listed place, by the stack's digest", () => {
    // Any other image, a variable or not, is pulled and needs the overlay.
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
      const entry = resolve(overlay[service]?.image);
      expect({ service, image }).toEqual({
        service,
        image:
          entry && `${shortName(entry.source)}:${entry.tag}@${entry.digest}`,
      });
    }
  });

  test("builds every app on the Dockerfile's base and frontend, from the mirror", () => {
    const built = Object.entries(stack).filter(([, { build }]) => build);
    expect(built.length).toBeGreaterThan(0);
    for (const [service, { build }] of built) {
      const dockerfile = read(build?.dockerfile ?? "");
      const base = dockerfile.match(/^ARG BUN_IMAGE=(\S+)$/m)?.[1];
      const syntax = dockerfile.match(/^# syntax=(\S+)$/m)?.[1];
      const args = overlay[service]?.build?.args ?? {};
      const bun = resolve(args.BUN_IMAGE);
      const frontend = resolve(args.BUILDKIT_SYNTAX);
      expect({ service, base, syntax }).toEqual({
        service,
        base: bun && `${shortName(bun.source)}:${bun.tag}@${bun.digest}`,
        syntax: frontend && `${shortName(frontend.source)}:${frontend.tag}`,
      });
    }
  });
});

describe("the D2 gate workflow", () => {
  // d2-gate.yml runs scripts/d2-gate/run.sh on the product stack
  // with the e2e overlay, and the gate's own services with one of its own.
  const OVERLAY = "scripts/d2-gate/compose.ci-mirror.yml";
  type Step = { env?: Record<string, string>; run?: string };
  const text = read(".github/workflows/d2-gate.yml");
  const steps = (
    Bun.YAML.parse(text) as { jobs: Record<string, { steps: Step[] }> }
  ).jobs["d2-gate"]?.steps;
  const images = (path: string) =>
    Object.fromEntries(
      Object.entries(
        (
          Bun.YAML.parse(read(path)) as {
            services: Record<string, { image?: string }>;
          }
        ).services,
      ).flatMap(([service, { image }]) => (image ? [[service, image]] : [])),
    );

  test("pulls the gate's services from a listed place, by the gate's digest", () => {
    const gate: Record<string, string | undefined> = images(
      "scripts/d2-gate/compose.yml",
    );
    const overlay = images(OVERLAY);
    expect(Object.keys(overlay).sort()).toEqual(Object.keys(gate).sort());
    for (const [service, image] of Object.entries(overlay)) {
      const entry = resolve(image);
      expect({ service, image: gate[service] }).toEqual({
        service,
        image:
          entry && `${shortName(entry.source)}:${entry.tag}@${entry.digest}`,
      });
    }
  });

  test("runs daily and by dispatch only: no pull request or push starts it", () => {
    const { on } = Bun.YAML.parse(text) as { on: Record<string, unknown> };
    expect(Object.keys(on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(on.schedule).toEqual([{ cron: "11 7 * * *" }]);
  });

  test("lays both overlays over the stack, and checks nothing came from Docker Hub", () => {
    const gate = steps?.find((step) => step.run === "scripts/d2-gate/run.sh");
    expect(gate?.env?.D2_GATE_COMPOSE_OVERRIDE).toBe(
      `tests/e2e/compose.ci-mirror.yml:${OVERLAY}`,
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

describe("the dev stand-ins in CI", () => {
  // deploy/kind and tests/test-ops-runtime name Postgres and LocalStack by
  // their Docker Hub names. A kind node's own pulls are not seen by
  // assert-no-docker-hub-images.sh, so each step that starts them must swap
  // both.
  type Step = { env?: Record<string, string>; run?: string };
  const steps = [
    ...new Bun.Glob(".github/workflows/*.yml").scanSync({
      cwd: root,
      dot: true,
    }),
  ].flatMap((file) =>
    Object.values((Bun.YAML.parse(read(file)) as Workflow).jobs).flatMap(
      (job) => (job.steps ?? []) as Step[],
    ),
  );

  test("swap both for the same digest from a listed place", () => {
    const starting = steps.filter(
      ({ env, run }) =>
        env?.KIND_NODE_IMAGE !== undefined &&
        !run?.includes("kind create cluster"),
    );
    const scene = steps.filter(
      ({ run }) => run?.trim() === "tests/test-ops-runtime/run.sh",
    );
    expect(starting.length).toBeGreaterThan(0);
    expect(scene.length).toBeGreaterThan(0);
    const deps = read("deploy/kind/deps.yaml");
    for (const { env } of [...starting, ...scene])
      for (const variable of ["CI_POSTGRES_IMAGE", "CI_LOCALSTACK_IMAGE"]) {
        const entry = resolve(env?.[variable]);
        expect(deps).toContain(
          `image: ${entry && shortName(entry.source)}:${entry?.tag}@${entry?.digest}\n`,
        );
      }
  });
});
