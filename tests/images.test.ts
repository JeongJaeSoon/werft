import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CONVERSATION_RUNTIME_ENROLL_SOCKET,
  IMAGE_PACKAGES_FILE,
  imagePackagesSchema,
  WORKER_LEASE_SAFETY_MARGIN_MS,
} from "@werft-ai/contracts";
import { REMOVED_TIMER_SETTINGS } from "@werft-ai/contracts/settings";
import {
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_MAX_CONCURRENT_BUNDLE_VERIFICATIONS,
  uninstalledImageEngines,
} from "@werft-ai/platform";
import { installedDescriptors } from "@werft-ai/runtime-codecs";
import { DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES } from "@werft-ai/runtime-core";
import { DEFAULT_MAX_GIT_MEMORY_BYTES } from "@werft-ai/storage";
import {
  bakeValues,
  chartVersion,
  publishedImages,
  releaseImages,
} from "../.github/scripts/chart-package.ts";
import {
  SHUTDOWN_CLOSE_MS,
  SHUTDOWN_DRAIN_MS,
  SHUTDOWN_FAREWELL_MS,
} from "../apps/control-host/src/api/shutdown.ts";
import { PASS_LOOP_ROLES } from "../apps/control-host/src/pass-loop/loop.ts";
import { BUNDLED_LIST } from "../apps/control-host/src/wiring/package-advisories.ts";
import { PUSH_SPACE_BYTES } from "../apps/control-host/src/wiring/push-space.ts";
import { DEFAULT_MAX_BODY_BYTES_IN_FLIGHT } from "../apps/egress-proxy/src/credential.ts";
import { BUNDLED_ADVISORIES } from "../apps/egress-proxy/src/package-security/advisory-source.ts";
import {
  bodyRoomsFor,
  DEFAULT_OTHER_BODY_BYTES_IN_FLIGHT,
} from "../apps/egress-proxy/src/request-bodies.ts";
import {
  commandsOn,
  debianPackages,
  pythonModules,
} from "../scripts/image-packages.ts";
import {
  GH_VERSION,
  GH_X_NET,
  GIT_LFS_COMPRESS,
  GIT_LFS_GO,
  GIT_LFS_VERSION,
  GIT_LFS_X_NET,
  NODE_VERSION,
  REMOVED_AFTER_INSTALL,
  SARASA_VERSION,
  WORKER_GO,
} from "../scripts/third-party-notices.ts";
import {
  COMPOSE_RENDER_TIMEOUT_MS,
  CONVERSATION_RUNTIME,
  CORE,
  DATADOG_OVERLAY,
  FAKE_MODEL,
  LOCAL_LAYERS,
  layeredServices,
  REAL_MODEL,
  servicesOf,
  TEST_OPS_LAYERS,
  TEST_OPS_STORE_LAYERS,
} from "./compose-layers.ts";

// What the image definitions promise without a daemon: every app Dockerfile
// pins one and the same base digest, compose points at files that exist, and
// the images workflow builds every app compose runs. Building and smoking the
// images is images.yml's job.

type Row = Record<string, unknown>;

const root = join(import.meta.dir, "..");
const apps = ["control-host", "worker", "egress-proxy"] as const;
/** The apps with a workspace install; the egress proxy imports nothing. */
const installingApps = ["control-host", "worker"] as const;
const EXAMPLE_ENV_PATH = ".env.example";
const read = (path: string) => readFileSync(join(root, path), "utf8");
const CLAUDE_IMAGE_VERIFY =
  "packages/adapters/runtimes/claude/src/image-verify.ts";

const basePins = Object.fromEntries(
  apps.map((app) => {
    const source = read(`apps/${app}/Dockerfile`);
    const pin = source.match(/^ARG BUN_IMAGE=(\S+)$/m)?.[1];
    return [app, { pin, source }];
  }),
) as Record<(typeof apps)[number], { pin?: string; source: string }>;

// The `runtime` stage: what `release` (and, for the control host, `local`)
// ship, up to the next stage.
function shippedStage(source: string): string {
  const start = source.indexOf("\nFROM ${BUN_IMAGE} AS runtime");
  expect(start).toBeGreaterThan(-1);
  const next = source.indexOf("\nFROM ", start + 1);
  return source.slice(start, next === -1 ? undefined : next);
}

describe("app Dockerfiles", () => {
  test.each(apps)("%s pins its base image by digest", (app) => {
    const { pin, source } = basePins[app];
    expect(pin).toMatch(/^oven\/bun:1\.4\.5@sha256:[0-9a-f]{64}$/);
    // Every FROM goes through the ARG; a literal tag would silently float.
    const froms = source.match(/^FROM .*$/gm) ?? [];
    expect(froms.length).toBeGreaterThan(0);
    // The stages derived from one of ours (pruned, local, release, gh, go)
    // inherit its base.
    for (const line of froms)
      expect(line).toMatch(
        /^FROM ((--platform=\$BUILDPLATFORM )?\$\{BUN_IMAGE\}|(deps|runtime) AS (pruned|local|release)$|git-lfs AS (gh|go)$)/,
      );
  });

  // Published images are the default target and images.yml names it; the
  // local stack's extras live in a target nothing publishes.
  test.each(apps)("%s ends in a release stage", (app) => {
    const source = basePins[app].source;
    expect(source.trimEnd().split("\n").at(-1)).toBe("FROM runtime AS release");
    expect(source.match(/^FROM .* AS (local|release)$/gm)).toEqual(
      app === "control-host"
        ? ["FROM runtime AS local", "FROM runtime AS release"]
        : ["FROM runtime AS release"],
    );
  });

  test.each(installingApps)(
    "%s prunes test and demo sources before the shipped stage",
    (app) => {
      const source = basePins[app].source;
      expect(source).toContain(
        `\nFROM deps AS pruned\nRUN --mount=type=bind,source=scripts/image-prune.sh,target=/tmp/image-prune.sh \\\n  sh /tmp/image-prune.sh --delete /app ${app}\n`,
      );
      expect(source).toMatch(
        /^COPY --from=pruned (--chown=1000:1000 )?\/app \/app$/m,
      );
      expect(source).not.toMatch(/^COPY --from=deps .*\/app \/app$/m);
    },
  );

  // Its tree is root's: the user the apps run as cannot change it. The image
  // smoke lists every path that user can write.
  test("the control-host image gives its app user no file of its own", () => {
    expect(
      basePins["control-host"].source.match(/^.*(--chown|\bchown\b).*$/gm),
    ).toBeNull();
    expect(read(".github/scripts/image-smoke.sh")).toContain(
      'assert_writable_paths "$image"',
    );
  });

  test("the control-host local target adds back only testkit and the demo tools", () => {
    const source = basePins["control-host"].source;
    const local = source.slice(
      source.indexOf("FROM runtime AS local"),
      source.indexOf("FROM runtime AS release"),
    );
    expect(local.match(/^(COPY|RUN) .*$/gm)).toEqual([
      "COPY --from=deps /app/packages/testkit /app/packages/testkit",
      "COPY --from=deps /app/apps/control-host/src/cli/demo-accounts.ts /app/apps/control-host/src/cli/demo-data.ts /app/apps/control-host/src/cli/",
      // fake-git's App key file, on a volume or emptyDir mounted over it.
      "RUN install -d -o 1000 -g 1000 -m 0700 /var/lib/fake-github",
    ]);
  });

  test("the image smoke counts test and demo files in every published image", () => {
    const smoke = read(".github/scripts/image-smoke.sh");
    expect(smoke).toContain('assert_published_tree "$image"');
    expect(smoke).toContain('image-prune.sh --list /app "$app"');
    expect(smoke).toContain("Module not found");
  });

  test("the control-host image holds the listed server commands and no other", () => {
    const listed = read("scripts/server-commands.txt")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    // What scripts/image-prune.sh leaves: the smoke compares the image itself.
    const shipped = readdirSync(join(root, "apps/control-host/src/cli")).filter(
      (name) => !/^test-support$|^demo-|\.test\.ts$/.test(name),
    );
    expect(shipped.sort()).toEqual(listed.sort());
    expect(read(".github/scripts/image-smoke.sh")).toContain(
      "scripts/server-commands.txt",
    );
  });

  test("all of them share one base digest", () => {
    expect(new Set(apps.map((app) => basePins[app].pin)).size).toBe(1);
  });

  // Types newer than the runtime let a call typecheck that the images then
  // cannot run.
  test("packageManager and @types/bun name the Bun the images run", () => {
    const runtime =
      basePins["control-host"].pin?.match(/^oven\/bun:([^@]+)@/)?.[1];
    const manifest = JSON.parse(read("package.json")) as {
      packageManager: string;
      devDependencies: Record<string, string>;
    };
    expect(runtime).toBeDefined();
    expect(manifest.packageManager).toBe(`bun@${runtime}`);
    expect(manifest.devDependencies["@types/bun"]).toBe(runtime);
    const lock = read("bun.lock");
    expect(lock).toContain(`"@types/bun": "${runtime}"`);
    expect(lock).toContain(`"@types/bun": ["@types/bun@${runtime}"`);
    expect(lock).toContain(`"bun-types": ["bun-types@${runtime}"`);
  });

  test.each(installingApps)("%s installs from the frozen lockfile", (app) => {
    expect(basePins[app].source).toMatch(
      /sh \/tmp\/bun-install\.sh --frozen-lockfile --production/,
    );
  });

  test("the control-host image carries the generated API reference", () => {
    expect(basePins["control-host"].source).toContain(
      "COPY docs/api/index.html docs/api/scalar.js ./docs/api/",
    );
    const dockerignore = read(".dockerignore");
    expect(dockerignore).toContain("!docs/api/index.html");
    expect(dockerignore).toContain("!docs/api/scalar.js");
  });

  test("the control-host image carries the pictures its API sends to Slack", () => {
    expect(basePins["control-host"].source).toContain(
      "COPY assets/branding/werft-face-512.png assets/branding/assistant-512.png ./assets/branding/",
    );
    for (const [wiring, picture] of [
      ["slack-system-app", "werft-face-512"],
      ["slack-api", "assistant-512"],
    ]) {
      expect(read(`apps/control-host/src/wiring/${wiring}.ts`)).toContain(
        `"../../../../assets/branding/${picture}.png"`,
      );
    }
  });

  test("the egress proxy image copies its own code, the system files it imports and the one package they do", () => {
    // Only the secret filter is copied out of the install: a dependency added
    // to either must be copied with it.
    const manifest = JSON.parse(read("apps/egress-proxy/package.json"));
    expect(manifest.dependencies).toEqual({
      "@werft-ai/contracts": "workspace:*",
      "@werft-ai/system": "workspace:*",
    });
    expect(
      JSON.parse(read("packages/system/package.json")).dependencies,
    ).toEqual({ "@94soon/secret-filter": "0.4.0" });
    const proxy = "apps/egress-proxy/src";
    // The files of one workspace package the proxy runs, those that the ones
    // it imports import beside them included.
    const shippedOf = (name: "contracts" | "system") => {
      const { exports } = JSON.parse(read(`packages/${name}/package.json`));
      const files = new Set(
        [...new Bun.Glob("**/*.ts").scanSync(proxy)]
          .filter((file) => !/\.test\.ts$|^testing\//.test(file))
          .flatMap((file) => [
            ...read(`${proxy}/${file}`).matchAll(
              new RegExp(`"@werft-ai/${name}([^"]*)"`, "g"),
            ),
          ])
          .map(([, path]) => join(`packages/${name}`, exports[`.${path}`])),
      );
      // A Set visits what is added to it on the way.
      for (const file of files) {
        for (const [, type, from = ""] of read(file).matchAll(
          /^(?:import|export|\}) ?(type )?[^;"]*from "([^"]+)"/gm,
        )) {
          if (type !== undefined) continue;
          if (from.startsWith("./")) files.add(join(dirname(file), from));
          else if (from !== "@94soon/secret-filter")
            expect(from).toStartWith("node:");
        }
      }
      return [...files].sort();
    };
    const system = shippedOf("system");
    const contracts = shippedOf("contracts");
    const { source } = basePins["egress-proxy"];
    expect(source).toContain(
      "sh /tmp/bun-install.sh --frozen-lockfile --production --filter ./apps/egress-proxy \\\n  && sh /tmp/image-prune.sh --delete /app egress-proxy\n",
    );
    const shipped = shippedStage(source);
    expect(shipped.match(/^RUN .*$/gm)).toEqual([
      "RUN apt-get update --error-on=any \\",
      "RUN --mount=type=bind,source=scripts/third-party-notices.ts,target=/tmp/third-party-notices.ts \\",
    ]);
    expect(shipped.match(/^COPY .*$/gm)).toEqual([
      "COPY apps/egress-proxy/package.json ./",
      "COPY LICENSE LICENSE-FREEE.md package-advisories-v1.g[z] THIRD_PARTY_NOTICES.md ./",
      "COPY --from=deps /app/node_modules/@94soon/secret-filter ./node_modules/@94soon/secret-filter",
      "COPY apps/egress-proxy/src ./src",
      "COPY packages/contracts/package.json ./node_modules/@werft-ai/contracts/",
      `COPY ${contracts.join(" ")} ./node_modules/@werft-ai/contracts/src/shared/`,
      "COPY packages/system/package.json ./node_modules/@werft-ai/system/",
      `COPY ${system.join(" ")} ./node_modules/@werft-ai/system/src/`,
    ]);
    expect(source).toMatch(/^USER 1000:1000$/m);
  });

  // every image carries the notices of what it ships, at /app.
  test.each(apps)("%s copies THIRD_PARTY_NOTICES.md into /app", (app) => {
    expect(basePins[app].source).toMatch(
      /^COPY (?:[^\n]* )?THIRD_PARTY_NOTICES\.md \.\/$/m,
    );
    expect(basePins[app].source).toMatch(/^WORKDIR \/app$/m);
  });

  // The api runs the repository's tree at /app, the proxy its own folder.
  test.each([
    ["control-host", ".", BUNDLED_LIST],
    ["egress-proxy", "apps/egress-proxy", BUNDLED_ADVISORIES],
  ] as const)(
    "%s reads the package advisory list where its image has it",
    (app, folder, list) => {
      expect(basePins[app].source).toMatch(
        /^COPY LICENSE LICENSE-FREEE\.md package-advisories-v1\.g\[z\] (?:[^\n]* )?\.\/$/m,
      );
      expect(list).toBe(
        join(import.meta.dir, "..", folder, "package-advisories-v1.gz"),
      );
    },
  );

  test.each(apps)("%s copies Werft's two license files into /app", (app) => {
    expect(basePins[app].source).toMatch(
      /^COPY LICENSE LICENSE-FREEE\.md (?:[^\n]* )?\.\/$/m,
    );
  });

  // The Bun pin freezes Debian too, so the stage that ships upgrades it,
  // under the key images.yml changes daily.
  test.each(apps)("%s upgrades Debian in the stage it ships", (app) => {
    const shipped = shippedStage(basePins[app].source);
    expect(shipped).toMatch(
      /^ARG APT_UPGRADE_KEY=\nRUN apt-get update --error-on=any \\\n {2}&& DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --with-new-pkgs \\$/m,
    );
  });

  // the source list is written from the shipped stage's own dpkg
  // database, after the last step that installs; images.yml's --verify
  // catches a later one that changes the packages.
  test.each(apps)(
    "%s writes DEBIAN_SOURCES.md after its last apt-get, before dropping root",
    (app) => {
      const shipped = shippedStage(basePins[app].source);
      const write = shipped.indexOf(
        "bun /tmp/third-party-notices.ts --debian-sources >DEBIAN_SOURCES.md",
      );
      expect(write).toBeGreaterThan(shipped.lastIndexOf("apt-get"));
      expect(write).toBeLessThan(shipped.indexOf("\nUSER "));
      expect(shipped.slice(write)).not.toMatch(/^(RUN|COPY|ADD) /m);
    },
  );

  // The package list the worker announces is read from the shipped stage
  // itself, once nothing more installs and the engine is on PATH, at the
  // path the worker reads it from.
  test("the worker writes IMAGE_PACKAGES.json after its last apt-get and the engine check", () => {
    const shipped = shippedStage(basePins.worker.source);
    const write = shipped.indexOf(
      "bun /tmp/image-packages.ts >IMAGE_PACKAGES.json",
    );
    // Comments name apt-get too; only a step runs it.
    const installs = [...shipped.matchAll(/^[^#\n]*\bapt-get\b/gm)];
    expect(installs.length).toBeGreaterThan(0);
    expect(write).toBeGreaterThan(installs.at(-1)?.index ?? Infinity);
    expect(write).toBeGreaterThan(
      shipped.lastIndexOf("@werft-ai/runtime-registry image:verify"),
    );
    expect(write).toBeLessThan(shipped.indexOf("\nUSER "));
    expect(shipped.slice(0, write)).toMatch(/\nWORKDIR \/app\n/);
    expect(IMAGE_PACKAGES_FILE).toBe("/app/IMAGE_PACKAGES.json");
    // The script imports the dpkg parser beside it.
    const step = shipped.slice(shipped.lastIndexOf("\nRUN ", write), write);
    expect(step).toContain(
      "source=scripts/third-party-notices.ts,target=/tmp/third-party-notices.ts",
    );
  });

  test("the package list names each installed Debian package and each command on PATH once", () => {
    const status = [
      "Package: git\nStatus: install ok installed\nVersion: 1:2.47.3-0+deb13u1",
      "Package: gone\nStatus: deinstall ok config-files\nVersion: 1.0",
      "Package: gpg\nStatus: install ok installed\nSource: gnupg2\nVersion: 2.4.7-21",
    ].join("\n\n");
    const system = debianPackages(status);
    expect(system).toEqual({ git: "1:2.47.3-0+deb13u1", gpg: "2.4.7-21" });

    const root = mkdtempSync(join(tmpdir(), "image-packages-"));
    try {
      const first = join(root, "first");
      const second = join(root, "second");
      mkdirSync(first);
      mkdirSync(second);
      writeFileSync(join(first, "pdftotext"), "", { mode: 0o755 });
      writeFileSync(join(second, "pdftotext"), "", { mode: 0o755 });
      writeFileSync(join(second, "awk"), "", { mode: 0o755 });
      writeFileSync(join(second, "README"), "", { mode: 0o644 });
      mkdirSync(join(second, "subdir"));
      symlinkSync(join(root, "missing"), join(second, "dangling"));
      const commands = commandsOn(`${first}:${second}::${join(root, "none")}`);
      expect(commands).toEqual(["awk", "pdftotext"]);
      expect(
        imagePackagesSchema.safeParse({
          python: { pypdf: "6.1.3" },
          system,
          commands,
        }).success,
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the package list names the modules Python imports, built-in ones and the standard library included", () => {
    const modules = pythonModules();
    if (Bun.which("python3") === null) {
      expect(modules).toEqual([]);
    } else {
      expect(modules).toEqual(expect.arrayContaining(["sys", "json", "os"]));
      expect(modules).toEqual([...modules].sort());
    }
    const list = { python: {}, system: {}, commands: [] };
    expect(
      imagePackagesSchema.safeParse({ ...list, python_modules: ["docx"] })
        .success,
    ).toBe(true);
    // A list from an image before the field still reads.
    expect(imagePackagesSchema.safeParse(list).success).toBe(true);
  });

  // Every Python package is a wheel pinned by sha256, installed in a stage of
  // its own: the runtime stage's pip is the session's, no build step runs it,
  // and Debian's builds of the packages stay out.
  test("the worker takes every Python package as a wheel pinned by hash, and none by the runtime's pip", async () => {
    const source = basePins.worker.source;
    const stage =
      /^FROM \$\{BUN_IMAGE\} AS python-packages\n([\s\S]*?)\nFROM /m.exec(
        source,
      )?.[1];
    expect(stage).toContain("--require-hashes");
    expect(stage).toContain("--no-deps");
    expect(stage).toContain("--only-binary=:all:");
    expect(stage).toContain("PYTHONPATH=/opt/python python3 -m pip check");
    expect(stage).toContain("rm _*.pfb _*.afm co*_*.pfb co*_*.afm");
    const shipped = shippedStage(source);
    expect(shipped).not.toMatch(
      /^[^#\n]*(\bpython3-(?!pip |venv |dev )|\bpip3? install\b)/m,
    );
    expect(shipped).toContain("COPY --from=python-packages /opt/python ");
    const pins = (await Bun.file("apps/worker/python-requirements.txt").text())
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    const names = pins.filter((line) => !line.startsWith(" "));
    const notices = (
      await Bun.file("THIRD_PARTY_NOTICES.md").text()
    ).toLowerCase();
    for (const line of names) {
      expect(line).toMatch(/^[a-z0-9.-]+==[^ ]+ \\$/);
      expect(notices).toContain(`${line.slice(0, -2).replace("==", " ")}(`);
    }
    for (const line of pins.filter((one) => one.startsWith(" ")))
      expect(line).toMatch(/^ {4}--hash=sha256:[0-9a-f]{64}( \\)?$/);
  });

  // A session's LFS objects come through the repository route. Built from
  // upstream's pinned source with a patched x/net; the notices name the same
  // versions.
  test("the worker carries git-lfs", () => {
    const source = basePins.worker.source;
    expect(source).toContain(`ARG GIT_LFS_VERSION=${GIT_LFS_VERSION}\n`);
    expect(source).toContain(`ARG GIT_LFS_X_NET=${GIT_LFS_X_NET}\n`);
    expect(source).toContain(`ARG GIT_LFS_COMPRESS=${GIT_LFS_COMPRESS}\n`);
    expect(source).toContain(`ARG GIT_LFS_GO=${GIT_LFS_GO}\n`);
    expect(source).toMatch(
      /bun \/tmp\/fetch-pinned\.ts \\\n {2}https:\/\/github\.com\/git-lfs\/git-lfs\/releases\/download\/v\$\{GIT_LFS_VERSION\}\/git-lfs-v\$\{GIT_LFS_VERSION\}\.tar\.gz \\\n {2}[0-9a-f]{64} \\\n {2}\/tmp\/git-lfs-src\.tar\.gz \\\n {2}https:\/\/api\.github\.com\/repos\/git-lfs\/git-lfs\/releases\/assets\/666389036/m,
    );
    for (const arch of ["amd64", "arm64"]) {
      expect(source).toMatch(
        new RegExp(
          `^ADD --checksum=sha256:[0-9a-f]{64} \\\\\\n {2}https://dl\\.google\\.com/go/go\\$\\{GIT_LFS_GO\\}\\.linux-${arch}\\.tar\\.gz \\\\$`,
          "m",
        ),
      );
    }
    for (const file of ["go.mod", "go.sum"])
      expect(source).toMatch(
        new RegExp(
          `echo "[0-9a-f]{64} {2}${file.replace(".", "\\.")}" \\| sha256sum -c -`,
        ),
      );
    // Unpinned packages would reach the build: every input there is pinned by
    // checksum, by ADD or, for the deb, by scripts/fetch-pinned.ts (retries).
    const start = source.indexOf(" AS git-lfs\n");
    const end = source.indexOf(" AS runtime\n");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const stage = source.slice(start, end);
    expect(stage).not.toContain("apt-get");
    expect(stage).toMatch(
      /^RUN --mount=type=bind,source=scripts\/fetch-pinned\.ts,target=\/tmp\/fetch-pinned\.ts \\\n {2}bun \/tmp\/fetch-pinned\.ts \\\n {2}https:\/\/snapshot\.debian\.org\/archive\/debian\/\d{8}T\d{6}Z\/pool\/main\/c\/ca-certificates\/ca-certificates_\S+_all\.deb \\\n {2}[0-9a-f]{64} \\\n {2}\/tmp\/ca-certificates\.deb \\\n {2}&& dpkg-deb -x /m,
    );
    expect(stage).not.toMatch(/ADD [^\n]*\n[^\n]*snapshot\.debian\.org/);
    expect(stage).toContain(
      "\nENV SSL_CERT_DIR=/tmp/ca-certificates/usr/share/ca-certificates/mozilla\n",
    );
    expect(source.match(/^COPY --from=git-lfs .*$/gm)).toEqual([
      "COPY --from=git-lfs /tmp/git-lfs /usr/local/bin/git-lfs",
      "COPY --from=git-lfs /tmp/git-lfs-LICENSE.md /usr/local/share/doc/git-lfs/LICENSE.md",
    ]);
    expect(source).toContain(
      "COPY --from=git-lfs /tmp/git-lfs /usr/local/bin/git-lfs\n",
    );
    expect(source).toContain(
      "COPY --from=git-lfs /tmp/git-lfs-LICENSE.md /usr/local/share/doc/git-lfs/LICENSE.md\n",
    );
    expect(source).not.toMatch(/apt-get install .*\bgit-lfs\b/);
    expect(source).toMatch(
      /^RUN git lfs install --system --skip-repo --skip-smudge$/m,
    );
  });

  // Built from upstream's pinned tag source with a patched x/net, on the
  // git-lfs stage's pinned Go; the image smoke runs it for its version.
  test("the worker builds gh from the pinned source", () => {
    const source = basePins.worker.source;
    expect(source).toContain(`ARG GH_VERSION=${GH_VERSION}\n`);
    expect(source).toContain(`ARG GH_X_NET=${GH_X_NET}\n`);
    expect(source).toMatch(
      /bun \/tmp\/fetch-pinned\.ts \\\n {2}https:\/\/github\.com\/cli\/cli\/archive\/refs\/tags\/v\$\{GH_VERSION\}\.tar\.gz \\\n {2}[0-9a-f]{64} \\\n {2}\/tmp\/gh-src\.tar\.gz \\\n {2}https:\/\/codeload\.github\.com\/cli\/cli\/tar\.gz\/refs\/tags\/v\$\{GH_VERSION\}$/m,
    );
    const start = source.indexOf("\nFROM git-lfs AS gh\n");
    const end = source.indexOf(" AS runtime\n");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const stage = source.slice(start, end);
    expect(stage).not.toContain("apt-get");
    expect(stage).toContain('go get "golang.org/x/net@v${GH_X_NET}" \\\n');
    for (const file of ["go.mod", "go.sum"])
      expect(stage).toMatch(
        new RegExp(
          `echo "[0-9a-f]{64} {2}${file.replace(".", "\\.")}" \\| sha256sum -c -`,
        ),
      );
    expect(stage).toContain(
      "-X github.com/cli/cli/v2/internal/build.Version=${GH_VERSION}",
    );
    expect(source).not.toMatch(/ADD --checksum[^\n]*\n[^\n]*github\.com/);
    expect(source.match(/bun \/tmp\/fetch-pinned\.ts/g)).toHaveLength(5);
    expect(source.match(/^COPY --from=gh .*$/gm)).toEqual([
      "COPY --from=gh /tmp/gh/bin/gh /usr/local/bin/gh",
      "COPY --from=gh /tmp/gh/LICENSE /usr/local/share/doc/gh/LICENSE",
    ]);
    expect(read(".github/scripts/image-smoke.sh")).toContain(
      `[ "\${gh_version%%$'\\n'*}" = "gh version ${GH_VERSION}" ]`,
    );
  });

  // What a session builds and tests with: each version is pinned by checksum
  // for both architectures and is the one the notices name. The image tools
  // smoke runs them all (.github/scripts/image-tools.sh).
  test("the worker carries Node.js, its npm as released, and Go, as the notices name them", () => {
    const source = basePins.worker.source;
    expect(source).toContain(`ARG NODE_VERSION=${NODE_VERSION}\n`);
    expect(WORKER_GO).toBe(GIT_LFS_GO);
    for (const [arch, name] of [
      ["amd64", "x64"],
      ["arm64", "arm64"],
    ]) {
      expect(source).toMatch(
        new RegExp(
          `^ADD --checksum=sha256:[0-9a-f]{64} \\\\\\n {2}https://nodejs\\.org/dist/v\\$\\{NODE_VERSION\\}/node-v\\$\\{NODE_VERSION\\}-linux-${name}\\.tar\\.gz \\\\\\n {2}/tmp/node-${arch}\\.tar\\.gz$`,
          "m",
        ),
      );
    }
    // Unpacked and copied, and nothing else done to it.
    const stage = source.slice(source.indexOf(" AS node\n"));
    expect(
      stage
        .slice(0, stage.indexOf("\nFROM "))
        .match(/^(RUN|COPY)[\s\S]*/m)?.[0],
    ).toBe(
      'RUN mkdir /tmp/node \\\n  && tar -xzf "/tmp/node-${TARGETARCH}.tar.gz" --no-same-owner --strip-components=1 -C /tmp/node\n',
    );
    expect(source.match(/^.*\/lib\/node_modules.*$/gm)).toEqual([
      "COPY --from=node /tmp/node/lib/node_modules /usr/local/lib/node_modules",
    ]);
    expect(read(".github/scripts/image-smoke.sh")).toContain(
      '/image-tools.sh" "$image"',
    );
  });

  // The image tools smoke makes a PDF and an image with them.
  test("the worker carries the Korean and Japanese fonts with their license, where a session is told they are", () => {
    const source = basePins.worker.source;
    expect(source).toContain(`ARG SARASA_VERSION=${SARASA_VERSION}\n`);
    const shipped = shippedStage(source);
    const folder = "/usr/share/fonts/truetype/sarasa/";
    expect(shipped).toMatch(
      new RegExp(
        `^COPY --from=fonts \\S+/SarasaUiJ-Regular\\.ttf \\S+/SarasaUiJ-Bold\\.ttf ${folder}$`,
        "m",
      ),
    );
    expect(shipped).toContain(" /usr/local/share/doc/sarasa/LICENSE\n");
    expect(
      read("packages/platform/src/extensions/builtin/parts/guide-texts.ts"),
    ).toContain(`${folder}SarasaUiJ-Regular.ttf`);
  });

  test("every image is checked for the secret filter, its licenses and no fake secrets", () => {
    const smoke = read(".github/scripts/image-smoke.sh");
    expect(smoke).toContain('assert_secret_filter "$image"');
    expect(smoke).toContain('bun -e "$secret_scan_probe"');
  });

  test("the prune takes the maker of fake secrets out of node_modules and leaves the filter", () => {
    const tree = mkdtempSync(join(tmpdir(), "image-prune-"));
    try {
      const dist = "node_modules/@94soon/secret-filter/dist";
      mkdirSync(join(tree, dist), { recursive: true });
      cpSync(join(root, dist), join(tree, dist), { recursive: true });
      const prune = (mode: string) =>
        Bun.spawnSync([
          "sh",
          join(root, "scripts/image-prune.sh"),
          mode,
          tree,
          "egress-proxy",
        ])
          .stdout.toString()
          .split("\n")
          .filter((line) => line !== "")
          .sort();
      const fakes = ["fake.d.ts", "fake.js", "fake.wasm"];
      expect(prune("--list")).toEqual(fakes.map((name) => `${dist}/${name}`));
      prune("--delete");
      expect(prune("--list")).toEqual([]);
      expect(readdirSync(join(tree, dist)).sort()).toEqual(
        readdirSync(join(root, dist))
          .filter((name) => !fakes.includes(name))
          .sort(),
      );
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  test.each([
    [
      "control-host",
      [
        "apps/control-host/src/main.ts",
        "apps/docs/content/index.mdx",
        "apps/web/dist/index.html",
        "node_modules/@electric-sql/other/index.js",
        "node_modules/pg/index.js",
      ],
    ],
    [
      "worker",
      [
        "apps/worker/src/main.ts",
        "node_modules/@electric-sql/other/index.js",
        "node_modules/@electric-sql/pglite/index.js",
        "node_modules/@types/pg/index.d.ts",
        "node_modules/bun-types/index.d.ts",
        "node_modules/pg/index.js",
      ],
    ],
  ])("the prune leaves the %s image what its app runs", (app, kept) => {
    const tree = mkdtempSync(join(tmpdir(), "image-prune-"));
    try {
      for (const file of [
        "apps/control-host/src/main.ts",
        "apps/docs/content/index.mdx",
        "apps/docs/src/page.tsx",
        "apps/egress-proxy/src/main.ts",
        "apps/web/dist/index.html",
        "apps/web/src/page.tsx",
        "apps/worker/src/main.ts",
        "node_modules/@electric-sql/other/index.js",
        "node_modules/@electric-sql/pglite/index.js",
        "node_modules/@types/pg/index.d.ts",
        "node_modules/bun-types/index.d.ts",
        "node_modules/pg/index.js",
      ]) {
        mkdirSync(dirname(join(tree, file)), { recursive: true });
        writeFileSync(join(tree, file), "");
      }
      // The runner's find has -xtype, macOS's has not: a tree with no
      // workspace link is the same with either.
      Bun.spawnSync([
        "sh",
        join(root, "scripts/image-prune.sh"),
        "--delete",
        tree,
        app,
      ]);
      expect([...new Bun.Glob("**/*").scanSync({ cwd: tree })].sort()).toEqual(
        kept,
      );
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  // The API pushes approved sessions over https with git, the worker clones
  // through the proxy's TLS tunnel; both verify the remote.
  test.each(["control-host", "worker"] as const)(
    "the %s image carries ca-certificates for git over https",
    (app) => {
      expect(basePins[app].source).toMatch(
        /apt-get install .*\bca-certificates\b/,
      );
    },
  );

  const CANVAS = "@napi-rs/canvas*";

  // The notices list what the image holds, so a package the image build
  // deletes after install (the Claude runtime's image:verify) is left out of them.
  test("the image builds delete exactly what the notices leave out", () => {
    const [pattern] = REMOVED_AFTER_INSTALL.worker;
    const verify = read(CLAUDE_IMAGE_VERIFY);
    expect(verify).toContain(`new Bun.Glob("${pattern}")`);
    expect(verify).toContain(
      "rmSync(join(nodeModules, name), { force: true, recursive: true });",
    );
    const prune = read("scripts/image-prune.sh");
    // The canvas has a test of its own, below.
    for (const name of REMOVED_AFTER_INSTALL["control-host"].filter(
      (name) => name !== CANVAS,
    ))
      expect(prune).toContain(`-path node_modules/${name.replace("/*", "")} `);
    expect(REMOVED_AFTER_INSTALL["egress-proxy"]).toEqual([]);
  });

  test("the prune leaves the PDF reader what it reads text with, and no canvas", () => {
    expect(REMOVED_AFTER_INSTALL["control-host"]).toContain(CANVAS);
    const tree = mkdtempSync(join(tmpdir(), "image-prune-"));
    try {
      for (const name of ["pdfjs-dist", "@napi-rs"]) {
        cpSync(
          join(root, "node_modules", name),
          join(tree, "node_modules", name),
          {
            recursive: true,
          },
        );
      }
      const prune = (mode: string) =>
        Bun.spawnSync([
          "sh",
          join(root, "scripts/image-prune.sh"),
          mode,
          tree,
          "egress-proxy",
        ]).stdout.toString();
      expect(prune("--list")).toContain("node_modules/@napi-rs/canvas\n");
      prune("--delete");
      expect(prune("--list")).toBe("");
      expect(
        readdirSync(join(tree, "node_modules/@napi-rs")).filter((name) =>
          name.startsWith("canvas"),
        ),
      ).toEqual([]);
      const left = [
        ...new Bun.Glob("**/*").scanSync(join(tree, "node_modules/pdfjs-dist")),
      ];
      expect(left.filter((path) => !path.startsWith("cmaps/")).sort()).toEqual([
        "LICENSE",
        "legacy/build/pdf.mjs",
        "legacy/build/pdf.worker.mjs",
        "package.json",
      ]);
      expect(readdirSync(join(tree, "node_modules/pdfjs-dist/cmaps"))).toEqual(
        readdirSync(join(root, "node_modules/pdfjs-dist/cmaps")),
      );
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  // writeGitTrailers fills the file the commit-msg hook reads; without the
  // system hooksPath no session commit gets its trailers.
  test("the worker runs every client hook through the trailer dispatcher", () => {
    const source = basePins.worker.source;
    expect(source).toContain(
      "COPY --chmod=0755 apps/worker/git-hooks/werft-hook /usr/local/share/werft/git-hooks/werft-hook\n",
    );
    // The hook sources it from its own directory.
    expect(source).toContain(
      "COPY --chmod=0644 apps/worker/git-hooks/werft-trailers.sh /usr/local/share/werft/git-hooks/werft-trailers.sh\n",
    );
    expect(source).toContain(
      "git config --system core.hooksPath /usr/local/share/werft/git-hooks\n",
    );
    expect(source).toMatch(
      /for hook in [^;]*\bcommit-msg\b[^;]*; do ln -s werft-hook "\$hook"; done/,
    );
  });

  test("WORKER_RUNTIME refuses an unknown kind and the checked-in registry holds the Claude engine alone", () => {
    const source = basePins.worker.source;
    expect(source).toContain("ARG WORKER_RUNTIME=\n");
    expect(source).toContain("unknown WORKER_RUNTIME");
    const base = JSON.parse(
      read("packages/adapters/runtimes/registry/package.json"),
    ) as { dependencies: Record<string, string> };
    expect(
      Object.keys(base.dependencies).filter(
        (n) => /^@werft-ai\/runtime-/.test(n) && n !== "@werft-ai/runtime-core",
      ),
    ).toEqual(["@werft-ai/runtime-claude"]);
  });

  test("only the worker carries the Agent SDK", () => {
    expect(basePins.worker.source).toContain(
      "bun run --filter @werft-ai/runtime-registry image:verify",
    );
    for (const app of ["control-host"] as const) {
      expect(basePins[app].source).toContain(
        "test ! -e node_modules/@anthropic-ai",
      );
    }
  });
});

describe("compose and workflow agree with the Dockerfiles", () => {
  const compose = read(CORE);

  test.each(apps)("compose builds %s from apps/%s/Dockerfile", (app) => {
    expect(read(LOCAL_LAYERS[1])).toContain(
      `dockerfile: apps/${app}/Dockerfile`,
    );
  });

  test("compose gives the API longer to stop than its drain takes", () => {
    const apiBlock = compose.slice(compose.indexOf("\n  api:"));
    const graceSeconds = Number(
      apiBlock.match(/^ {4}stop_grace_period: (\d+)s$/m)?.[1],
    );
    expect(graceSeconds * 1000).toBeGreaterThan(
      SHUTDOWN_FAREWELL_MS + SHUTDOWN_DRAIN_MS + SHUTDOWN_CLOSE_MS,
    );
  });

  test("compose's only egress proxy waits less than a worker's lease allows, inside its grace", () => {
    const proxy = localStack()["egress-proxy"];
    const command = proxy?.command ?? [];
    const drain = Number(command[command.indexOf("--drain-seconds") + 1]);
    const graceSeconds = Number(
      proxy?.stop_grace_period?.match(/^(\d+)s$/)?.[1],
    );
    expect(graceSeconds).toBeGreaterThan(drain);
    // Nothing else takes its calls: the worker lets go this long after its
    // last heartbeat.
    expect(drain * 1000).toBeLessThan(
      DEFAULT_LEASE_TTL_MS - WORKER_LEASE_SAFETY_MARGIN_MS,
    );
  });

  test("the workflow, the chart and compose name the same images", () => {
    // Not github.repository: renaming the repository must not rename images.
    expect(read(".github/workflows/images.yml")).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: workflow text
      "IMAGE_PREFIX: ${{ github.repository_owner }}/werft\n",
    );
    expect(Bun.YAML.parse(read("deploy/helm/werft/Chart.yaml"))).toMatchObject({
      name: "werft",
    });
    const { images } = Bun.YAML.parse(
      read("deploy/helm/werft/values.yaml"),
    ) as {
      images: Record<
        "controlHost" | "egressProxy" | "worker" | "workerPrevious",
        { repository: string }
      >;
    };
    const owner = "ghcr.io/jeongjaesoon";
    expect(images.controlHost.repository).toBe(`${owner}/werft-control-host`);
    expect(images.egressProxy.repository).toBe(`${owner}/werft-egress-proxy`);
    expect(images.worker.repository).toBe(`${owner}/werft-worker`);
    expect(images.workerPrevious.repository).toBe(`${owner}/werft-worker`);
    for (const app of apps) {
      expect(compose).toContain(`:-werft-${app}:dev}`);
    }
  });

  test("no two services build the same image tag", () => {
    // Two builds exporting one tag race: "image ... already exists".
    const services = localStack();
    const built = Object.values(services)
      .filter((service) => service.build && service.image)
      .map((service) => service.image);
    expect(new Set(built).size).toBe(built.length);
    expect(services.scheduler?.build).toBeUndefined();
    expect(services.scheduler?.image).toBe(services.api?.image);
  });

  test("no service is handed a setting that is a code value now", () => {
    for (const files of [LOCAL_LAYERS, TEST_OPS_LAYERS]) {
      const passed = Object.entries(
        layeredServices<ComposeService>(files),
      ).flatMap(([name, service]) =>
        REMOVED_TIMER_SETTINGS.filter(
          (setting) => service.environment?.[setting] !== undefined,
        ).map((setting) => `${name} ${setting}`),
      );
      expect(passed).toEqual([]);
    }
  });

  test.each(["scheduler", "reconciler", "slack"] as const)(
    "the %s runs as its role's supervised pass loop",
    (role) => {
      const service = localStack()[role];
      const loop = PASS_LOOP_ROLES[role];
      expect(service?.command).toEqual([
        "bun",
        "run",
        "apps/control-host/src/main.ts",
        role,
      ]);
      expect(service?.healthcheck?.test).toEqual([
        "CMD",
        "bun",
        "run",
        "apps/control-host/src/main.ts",
        role,
        "--health",
      ]);
      // Unhealthy alone never restarts a container; the loop exits instead.
      expect(service?.restart).toBe("unless-stopped");
      // The loop's timers are code values: compose passes none of them.
      expect(
        REMOVED_TIMER_SETTINGS.filter(
          (name) => service?.environment?.[name] !== undefined,
        ),
      ).toEqual([]);
      // Docker waits for the pass in flight to stop before killing the loop.
      const graceSeconds = Number(
        String(service?.stop_grace_period).match(/^(\d+)s$/)?.[1],
      );
      expect(graceSeconds).toBeGreaterThanOrEqual(loop.stopGraceSec + 5);
    },
  );

  test("env example names the variables the scheduler actually reads", () => {
    const example = read(EXAMPLE_ENV_PATH);
    expect(example).not.toContain("WORKER_MEM_LIMIT");
    expect(example).toContain("WORKER_MEMORY_MB=");
    expect(compose).toContain(
      "WORKER_MEMORY_MB: $" + "{WORKER_MEMORY_MB:-4608}",
    );
    // The local daemon has no project quota; the opt-out must be explicit.
    expect(compose).toContain(
      "EXECUTION_WORKSPACE_QUOTA: $" + "{EXECUTION_WORKSPACE_QUOTA:-off}",
    );
  });

  test("no layer, example, gate or chart hands the egress proxy a list: its credential routes open by their grants", () => {
    // Read by the proxy no more: the worker gateway is its one destination
    // of its own, and a credential route's upstream opens by its grant.
    const lists = [
      "EGRESS_CREDENTIAL_ALLOWLIST",
      "EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST",
    ];
    const stack = localStack();
    const proxy = stack["egress-proxy"];
    const gate = composeServices("scripts/d2-gate/compose.yml")["egress-proxy"]
      ?.environment;
    for (const name of lists) {
      expect(proxy?.environment?.[name]).toBeUndefined();
      expect(gate?.[name]).toBeUndefined();
    }
    for (const path of [
      EXAMPLE_ENV_PATH,
      "infra/test-ops.env.example",
      "deploy/helm/werft/values-aws.example.yaml",
      "deploy/helm/werft/examples/values-test.yaml",
    ]) {
      expect(read(path), path).not.toMatch(
        /^\s*(credentialAllowlist|credentialPrivateAllowlist|EGRESS_(CREDENTIAL_)?(PRIVATE_)?ALLOWLIST)\s*[:=]/m,
      );
    }
    expect(read("deploy/helm/werft/templates/egress-proxy.yaml")).not.toMatch(
      /EGRESS_(CREDENTIAL_)?(PRIVATE_)?ALLOWLIST/,
    );
    // The API reads the private one a release more, only to keep the local
    // stack's fake servers private; the public one not at all.
    expect(stack.api?.environment?.EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST).toBe(
      "$" +
        "{EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST:-fake-git:3000,fake-messages:4010,fake-mcp:4020,localstack:4566}",
    );
    expect(stack.api?.environment?.EGRESS_CREDENTIAL_ALLOWLIST).toBeUndefined();
    expect(proxy?.environment?.WORKER_GATEWAY_URL).toBe(
      "$" + "{WORKER_GATEWAY_URL:-http://api:3200}",
    );

    // The e2e overlays run the product's settings; the gate's own are held
    // to the same.
    for (const overlay of [
      "tests/e2e/compose.yml",
      REAL_MODEL,
      "tests/e2e/compose.ci-mirror.yml",
    ]) {
      expect(
        composeServices(overlay)["egress-proxy"]?.environment,
      ).toBeUndefined();
    }
    expect(gate?.WORKER_GATEWAY_URL).toBe("http://gate-gateway:3000");
  });

  test("no compose layer runs a Gitea, and only the local stack has a git host", () => {
    for (const file of readdirSync(join(root, "infra"))) {
      if (file.endsWith(".yml"))
        expect(read(`infra/${file}`)).not.toMatch(/gitea\/gitea|GITEA__/);
    }
    expect(servicesOf(CORE)["fake-git"]).toBeUndefined();
    expect(layeredServices(TEST_OPS_LAYERS)["fake-git"]).toBeUndefined();
    expect(localStack()["fake-git"]).toBeDefined();
  });

  // Session records keep the repo_url they started with, so the catalogs,
  // the service name and what fake-git serves have to go on agreeing.
  test("the local git host serves every repository the example catalogs name", () => {
    const local = localStack();
    const gitHost = local["fake-git"];
    expect(gitHost?.image).toBeUndefined();
    expect(gitHost?.build?.dockerfile).toBe("apps/control-host/Dockerfile");
    expect(gitHost?.command?.slice(0, 3)).toEqual([
      "bun",
      "run",
      "packages/testkit/src/fakes/github-main.ts",
    ]);
    // The App key stays in fake-git's own file; nothing else holds it.
    expect(gitHost?.environment).toBeUndefined();
    expect(gitHost?.depends_on).toBeUndefined();
    expect(gitHost?.volumes).toEqual(["fake-github-key:/var/lib/fake-github"]);
    const served = gitHost?.command?.slice(3) ?? [];

    const documents: Record<string, string> = {
      "tests/fixtures/settings/real-model.json": "sample-app",
      "tests/fixtures/settings/fake-model.json": "sample-app",
      "tests/fixtures/settings/local-model.json": "sample-app",
      "scripts/verify/github-sandbox/settings.json": "sample-app",
      "scripts/d2-gate/settings.json": "gate-app",
    };
    for (const [path, repository] of Object.entries(documents)) {
      const { repositories } = JSON.parse(read(path)) as {
        repositories: Record<string, { url: string }>;
      };
      expect(repositories[repository]?.url).toBe(
        `http://fake-git:3000/agent/${repository}.git`,
      );
      expect(served).toContain(repository);
    }
  });

  test("the kind git host keeps the name, port and paths of the example catalogs", () => {
    type Manifest = {
      kind: string;
      metadata: { name: string };
      spec: {
        selector: { app?: string };
        ports: { port: number }[];
        template: {
          metadata: { labels: { app: string } };
          spec: {
            enableServiceLinks?: boolean;
            containers: {
              image: string;
              imagePullPolicy: string;
              command?: string[];
              args: string[];
              readinessProbe: { httpGet: { path: string; port: number } };
            }[];
          };
        };
      };
    };
    const session = read("deploy/kind/deps-session.yaml");
    const [deployment, service] = session
      .split(/^---$/m)
      .map((document) => Bun.YAML.parse(document) as Manifest);
    expect(deployment?.kind).toBe("Deployment");
    expect(deployment?.metadata.name).toBe("fake-git");
    expect(service?.kind).toBe("Service");
    expect(service?.metadata.name).toBe("fake-git");
    // The Service's link variable would overwrite FAKE_GIT_PORT.
    expect(deployment?.spec.template.spec.enableServiceLinks).toBe(false);
    expect(service?.spec.ports).toEqual([{ port: 3000 }]);
    expect(service?.spec.selector.app).toBe(
      deployment?.spec.template.metadata.labels.app,
    );

    const containers = deployment?.spec.template.spec.containers ?? [];
    expect(containers).toHaveLength(1);
    const [gitHost] = containers;
    expect(gitHost?.image).toBe("CONTROL_HOST_IMAGE");
    expect(gitHost?.imagePullPolicy).toBe(
      (
        Bun.YAML.parse(read("deploy/helm/werft/values.yaml")) as {
          images: { pullPolicy: string };
        }
      ).images.pullPolicy,
    );
    expect(gitHost?.command).toBeUndefined();
    expect(gitHost?.args).toEqual([
      "bun",
      "run",
      "packages/testkit/src/fakes/github-main.ts",
      "sample-app",
      "gate-app",
    ]);
    expect(gitHost?.readinessProbe.httpGet).toEqual({
      path: "/healthz",
      port: 3000,
    });
    expect(read("deploy/kind/up.sh")).toContain(
      "s#CONTROL_HOST_IMAGE#$" +
        "{image_repo}-control-host@$" +
        "{control_host_digest}#",
    );

    for (const model of ["fake", "real"]) {
      const { config } = Bun.YAML.parse(
        read(`deploy/kind/values-${model}-model.yaml`),
      ) as { config: { egress: { credentialPrivateAllowlist: string } } };
      expect(config.egress.credentialPrivateAllowlist.split(",")).toContain(
        "fake-git:3000",
      );
    }
  });

  const apiBlock = compose.slice(
    compose.indexOf("\n  api:"),
    compose.indexOf("\n  worker:"),
  );

  test("the API's memory limit and git cap are set side by side", () => {
    expect(apiBlock).toContain("mem_limit: $" + "{API_MEMORY_MB:-8192}m");
    expect(apiBlock).toContain("- /tmp:uid=1000,gid=1000,size=1536m");
    expect(apiBlock).toContain(
      "CHECKPOINT_GIT_MEMORY_MB: $" + "{CHECKPOINT_GIT_MEMORY_MB:-1536}",
    );
    // The budget comment in compose is arithmetic over these defaults.
    expect(DEFAULT_MAX_GIT_MEMORY_BYTES).toBe(1536 * 1024 * 1024);
    expect(DEFAULT_MAX_CONCURRENT_BUNDLE_VERIFICATIONS).toBe(2);
    expect(DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES).toBe(256 * 1024 * 1024);
    const example = read(EXAMPLE_ENV_PATH);
    expect(example).toContain("API_MEMORY_MB=8192");
    expect(example).toContain("CHECKPOINT_GIT_MEMORY_MB=1536");
  });

  const reconcilerBlock = compose.slice(
    compose.indexOf("\n  reconciler:"),
    compose.indexOf("\n  slack:"),
  );
  const slackBlock = compose.slice(
    compose.indexOf("\n  slack:"),
    compose.indexOf("\nnetworks:"),
  );

  test("the scheduler alone mounts the Docker socket", () => {
    const mounts = compose.match(/\/var\/run\/docker\.sock:/g) ?? [];
    expect(mounts).toHaveLength(1);
    for (const layer of [
      LOCAL_LAYERS[1],
      TEST_OPS_LAYERS[1],
      ...Object.values(TEST_OPS_STORE_LAYERS),
    ])
      expect(read(layer)).not.toContain("docker.sock");
    const schedulerBlock = compose.slice(
      compose.indexOf("\n  scheduler:"),
      compose.indexOf("\n  reconciler:"),
    );
    expect(schedulerBlock).toContain("/var/run/docker.sock:");
    // The reconciler records intent in the database; the scheduler acts on
    // it. Neither a mount nor a DOCKER_HOST gives it the daemon.
    expect(reconcilerBlock).not.toContain("docker.sock");
    expect(reconcilerBlock).not.toContain("DOCKER_HOST");
    expect(localStack().reconciler?.volumes).toEqual([
      "audit-export-key:/run/werft/audit-export:ro",
    ]);
  });

  test("the reconciler runs by default as a supervised loop in the apps profile", () => {
    expect(reconcilerBlock.length).toBeGreaterThan(0);
    expect(reconcilerBlock).toContain('profiles: ["apps"]');
    // It runs the image the api service builds rather than building the
    // same tag a second time, which races the api build on export.
    const { api, reconciler } = localStack();
    expect(api?.build?.dockerfile).toBe("apps/control-host/Dockerfile");
    expect(reconciler?.build).toBeUndefined();
    expect(reconciler?.image).toBe(api?.image);
    // An env file shared with the API would hand it the API's settings; nor
    // does it listen on anything.
    expect(reconcilerBlock).not.toContain("env_file");
    expect(reconcilerBlock).not.toMatch(/^ {4}ports:/m);
  });

  test("maintenance runs checkpoint GC and the session archive on the api's image and env", () => {
    const { api, maintenance, migrate } = layeredServices<
      ComposeService & { profiles?: string[] }
    >(LOCAL_LAYERS);
    expect(maintenance?.build).toBeUndefined();
    expect(maintenance?.image).toBe(api?.image);
    expect(maintenance?.profiles).toEqual(["apps"]);
    expect(maintenance?.restart).toBe("unless-stopped");
    const script = maintenance?.command?.join(" ") ?? "";
    expect(script).toContain("apps/control-host/src/cli/checkpoint-gc.ts");
    expect(script).toContain("apps/control-host/src/cli/session-archive.ts");
    // Every day, and after both on theirs: the purge lets go of objects the
    // other two may still list.
    expect(script).toEndWith(
      "fi; bun run apps/control-host/src/cli/session-purge.ts; done",
    );
    // A restart keeps the slot instead of starting a fresh day or week.
    expect(script).toContain("$$(( 86400 - $$(date +%s) % 86400 ))");
    expect(script).toContain('if [ "$$(( $$(date +%s) / 86400 % 7 ))" = 0 ];');
    expect(maintenance?.environment?.MAINTENANCE_INTERVAL_SEC).toBeUndefined();
    // The archive's days and dry run are the console's; migrate only names
    // a value set the old way as ignored.
    for (const key of [
      "SESSION_ARCHIVE_AFTER_DAYS",
      "SESSION_ARCHIVE_DRY_RUN",
    ] as const) {
      expect(maintenance?.environment).not.toHaveProperty(key);
      expect(migrate?.environment?.[key]).toBe(`\${${key}:-}`);
    }
    // The bucket settings it reads are the api's, so both see one store.
    for (const key of [
      "AWS_ENDPOINT_URL",
      "AWS_REGION",
      "S3_BUCKET",
      "CHECKPOINT_OBJECT_PROTECTION",
      "DATABASE_URL",
    ]) {
      expect(maintenance?.environment?.[key]).toBe(api?.environment?.[key]);
    }
    expect(maintenance?.volumes).toBeUndefined();
    expect(maintenance?.ports).toBeUndefined();
    const testOps = layeredServices<ComposeService>(TEST_OPS_LAYERS);
    expect(testOps.maintenance?.image).toBe(testOps.api?.image);
  });

  test("the workspace TTLs are the console's: they reach migrate alone, to be named as ignored", () => {
    const { migrate, scheduler } =
      layeredServices<ComposeService>(LOCAL_LAYERS);
    for (const key of [
      "EXECUTION_WORKSPACE_STOPPED_TTL_SEC",
      "EXECUTION_WORKSPACE_PAUSED_TTL_SEC",
    ] as const) {
      expect(scheduler?.environment).not.toHaveProperty(key);
      expect(migrate?.environment?.[key]).toBe(`\${${key}:-}`);
    }
  });

  test("the GC age, the switches and the worker idle time reach migrate alone, to be named as ignored; no role is handed them", () => {
    const services = layeredServices<ComposeService>(LOCAL_LAYERS);
    for (const [role, key] of [
      ["scheduler", "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC"],
      ["scheduler", "WORKER_IDLE_TIMEOUT_SEC"],
      ["maintenance", "CHECKPOINT_GC_DRY_RUN"],
      ["slack", "SLACK_ROLE_CLOSE_LINKS"],
    ] as const) {
      expect(services.migrate?.environment?.[key]).toBe(`\${${key}:-}`);
      expect(services[role]?.environment).not.toHaveProperty(key);
    }
    // No compose service ever handed the reconciler a dry run, so an env
    // file's value is no setting anyone made.
    expect(services.migrate?.environment).not.toHaveProperty(
      "RECONCILER_DRY_RUN",
    );
  });

  test("the package age reaches migrate alone, to be named as ignored", () => {
    const services = layeredServices<ComposeService>(LOCAL_LAYERS);
    const key = "PACKAGES_MIN_RELEASE_AGE_DAYS";
    expect(services.migrate?.environment?.[key]).toBe(`\${${key}:-}`);
    expect(services.api?.environment).not.toHaveProperty(key);
  });

  test("the packages redirect hosts reach migrate alone, to be named as ignored; the proxy is handed none", () => {
    const services = layeredServices<ComposeService>(LOCAL_LAYERS);
    const key = "EGRESS_PACKAGES_REDIRECT_ALLOWLIST";
    expect(services["egress-proxy"]?.environment).not.toHaveProperty(key);
    expect(services.migrate?.environment?.[key]).toBe(`\${${key}:-}`);
  });

  test("every role that sends telemetry is told the api's ingest, and the api alone where it is sent on to and with which headers", () => {
    const services = layeredServices<ComposeService>(LOCAL_LAYERS);
    const { api, slack } = services;
    for (const role of ["slack", "scheduler", "reconciler", "egress-proxy"]) {
      expect(services[role]?.environment?.TRACE_INGEST_URL).toBeDefined();
      expect(services[role]?.environment?.TRACE_INGEST_URL).toBe(
        api?.environment?.TRACE_INGEST_URL,
      );
    }
    for (const key of ["OTEL_TRACES_SAMPLER", "OTEL_TRACES_SAMPLER_ARG"]) {
      expect(slack?.environment?.[key]).toBeDefined();
      expect(slack?.environment?.[key]).toBe(api?.environment?.[key]);
    }
    const elsewhere = Object.entries(services)
      .filter(([name]) => name !== "api")
      .flatMap(([name, service]) =>
        Object.keys(service.environment ?? {})
          .filter(
            (key) =>
              key.startsWith("OTEL_EXPORTER_") ||
              key.startsWith("TRACE_TENANT_") ||
              ["OTEL_TRACES_EXPORTER", "TRACE_INSTALL_TENANT"].includes(key),
          )
          .map((key) => `${name} ${key}`),
      );
    expect(elsewhere).toEqual([]);
  });

  // After a host restart only services with a restart policy come back.
  // postgres, the API and LocalStack had none, so a rebooted single server
  // stayed down until `test-ops.sh start`. The API restarts in every stack,
  // like the scheduler beside it: one the OOM killer ended stayed down, and
  // every worker lost its session with it.
  test("the test-ops stack restarts postgres, the API and LocalStack with the host; the local stack restarts only the API", () => {
    const testOps = layeredServices<ComposeService>([
      ...TEST_OPS_LAYERS,
      TEST_OPS_STORE_LAYERS.localstack,
    ]);
    for (const name of ["postgres", "api", "localstack"])
      expect({ name, restart: testOps[name]?.restart }).toEqual({
        name,
        restart: "unless-stopped",
      });
    const local = layeredServices<ComposeService>(LOCAL_LAYERS);
    expect(local.postgres?.restart).toBeUndefined();
    expect(local.api?.restart).toBe("unless-stopped");
  });

  test("every compose service rotates its json-file log at 50 MB × 5", () => {
    const services = layeredServices<
      ComposeService & {
        logging?: { driver?: string; options?: Record<string, string> };
      }
    >([CORE, DATADOG_OVERLAY]);
    expect(services["datadog-agent"]).toBeDefined();
    expect(Object.keys(services).length).toBeGreaterThan(9);
    for (const [name, service] of Object.entries(services)) {
      expect({ name, logging: service.logging }).toEqual({
        name,
        logging: {
          driver: "json-file",
          options: { "max-file": "5", "max-size": "50m" },
        },
      });
    }
  });

  test("the slack role runs with the apps, or alone in its own profile, on the api's image", () => {
    expect(slackBlock).toContain('profiles: ["apps", "slack"]');
    const { api, slack } = localStack();
    expect(slack?.build).toBeUndefined();
    expect(slack?.image).toBe(api?.image);
    // The developer's .env is the api's.
    expect(slack?.env_file).toBeUndefined();
    for (const files of [LOCAL_LAYERS, [...LOCAL_LAYERS, FAKE_MODEL]])
      expect(
        Object.keys(
          layeredServices<ComposeService>(files).slack?.environment ?? {},
        ).filter((name) =>
          /^(ANTHROPIC_|AWS_ENDPOINT|AWS_ACCESS|AWS_SECRET)/.test(name),
        ),
      ).toEqual([]);
    expect(slackBlock).not.toContain("docker.sock");
    expect(slackBlock).not.toContain("DOCKER_HOST");
    expect(slackBlock).not.toMatch(/^ {4}ports:/m);
  });

  test("the pass-loop roles, and only they, run Bun with --smol", () => {
    for (const files of [LOCAL_LAYERS, TEST_OPS_LAYERS]) {
      const services = layeredServices<ComposeService>(files);
      for (const role of Object.keys(PASS_LOOP_ROLES))
        expect(services[role]?.command?.slice(0, 4)).toEqual([
          "bun",
          "run",
          "apps/control-host/src/main.ts",
          role,
        ]);
      for (const [name, service] of Object.entries(services))
        expect([name, service.environment?.BUN_OPTIONS]).toEqual([
          name,
          name in PASS_LOOP_ROLES ? "--smol" : undefined,
        ]);
    }
  });

  describe("images.yml publishing", () => {
    type Step = {
      name?: string;
      uses?: string;
      run?: string;
      env?: Record<string, string>;
      with?: Record<string, unknown>;
    };
    type Job = {
      if?: string;
      needs?: string | string[];
      environment?: string;
      env?: Record<string, string>;
      outputs?: Record<string, string>;
      concurrency?: { group: string; "cancel-in-progress": boolean };
      permissions?: Record<string, string>;
      "runs-on"?: string;
      "timeout-minutes"?: number;
      strategy?: {
        matrix: { app: string[] | string; arch: string[] | string };
      };
      steps: Step[];
    };
    const text = read(".github/workflows/images.yml");
    const { jobs, permissions, on, concurrency } = Bun.YAML.parse(text) as {
      jobs: Record<string, Job>;
      permissions: Record<string, string>;
      on: { push: object };
      concurrency: { group: string; "cancel-in-progress": string };
    };
    const writers = Object.entries(jobs)
      .filter(([, job]) => job.permissions?.packages === "write")
      .map(([name]) => name);
    const runsOf = (job: Job | undefined) =>
      (job?.steps ?? []).map((step) => step.run ?? "").join("\n");
    /** `${{ <body> }}`, spelled so the linter does not read a template slot. */
    const expression = (body: string) => `\${{ ${body} }}`;

    /**
     * A job `if` of plain context checks joined by `&&`; any other term is
     * refused. `release` is what release-detect found.
     */
    const passes = (
      condition: string | undefined,
      run: { event: string; ref: string; release?: boolean; chart?: boolean },
    ): boolean =>
      (condition ?? "").split(" && ").every((term) => {
        if (term === "needs.plan.outputs.chart != 'false'") {
          return run.chart !== false;
        }
        const prefix = term.match(/^startsWith\(github\.ref, '([^']+)'\)$/);
        if (prefix) return run.ref.startsWith(prefix[1] ?? "");
        if (term === "needs.release-detect.outputs.tag != ''") {
          return run.release === true && runs("release-detect", run);
        }
        const events = term.match(
          /^contains\(fromJSON\('(\[[^\]]*\])'\), github\.event_name\)$/,
        );
        if (events) {
          return (JSON.parse(events[1] ?? "[]") as string[]).includes(
            run.event,
          );
        }
        const equal = term.match(/^github\.(event_name|ref) == '([^']+)'$/);
        if (!equal) throw new Error(`unexpected term: ${term}`);
        return (equal[1] === "ref" ? run.ref : run.event) === equal[2];
      });
    /**
     * Whether a job runs: its `if` holds and every job it needs ran, as the
     * default `success()` asks of every ancestor (no job here checks results
     * itself). The jobs before the publish chains are taken to pass, as they
     * do on every event the rows name.
     */
    const runs = (
      name: string,
      run: { event: string; ref: string; release?: boolean; chart?: boolean },
    ): boolean => {
      if (["plan", "build", "supply-chain"].includes(name)) return true;
      const job = jobs[name];
      if (!passes(job?.if, run)) return false;
      const needs = job?.needs === undefined ? [] : [job.needs].flat();
      return needs.every((need) => runs(need, run));
    };

    test("builds every app without package write", () => {
      expect(text).toContain("app: [control-host, worker, egress-proxy]");
      // A pushed tag starts nothing: a release is made on main alone.
      expect(on.push).toEqual({ branches: ["main"] });
      expect(permissions).toEqual({ contents: "read" });
      expect(writers.sort()).toEqual([
        "chart-publish-main",
        "chart-publish-release",
        "index-main",
        "promote-main",
        "promote-release",
        "publish-main",
      ]);
      expect(jobs.build?.steps.map((step) => step.with?.push)).toContain(false);
      expect(runsOf(jobs.build)).toContain(".github/scripts/image-smoke.sh");
    });

    test("a published record's releasedAt is its commit's committer time, in the form the chart packager takes", () => {
      const record = jobs["publish-main"]?.steps.find(
        (step) => step.name === "Record staged digest",
      );
      const line = record?.run
        ?.split("\n")
        .find((l) => l.trim().startsWith('released_at="$('));
      expect(line).toBeDefined();
      expect(record?.run).toContain("releasedAt: $releasedAt");
      const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root })
        .stdout.toString()
        .trim();
      const run = Bun.spawnSync(
        ["bash", "-c", `${line}\nprintf '%s' "$released_at"`],
        {
          cwd: root,
          env: { ...process.env, TZ: "Asia/Tokyo", GITHUB_SHA: head },
        },
      );
      const value = run.stdout.toString();
      expect(value).toMatch(/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      const committed = Bun.spawnSync(
        ["git", "log", "-1", "--format=%ct", head],
        { cwd: root },
      )
        .stdout.toString()
        .trim();
      expect(Date.parse(value) / 1000).toBe(Number(committed));
    });

    const commit = "0123456789abcdef0123456789abcdef01234567";
    const werftLabels = {
      "org.opencontainers.image.revision": commit,
      "org.opencontainers.image.source":
        "https://github.com/JeongJaeSoon/werft",
      "org.opencontainers.image.url": "https://github.com/JeongJaeSoon/werft",
      "org.opencontainers.image.title": "werft-egress-proxy",
      "org.opencontainers.image.created": "2026-12-04T01:02:03Z",
      "org.opencontainers.image.version": "v1.2.3",
    };

    /** Runs publish-main's "Record staged digest" against a faked image. */
    const recordStaged = (labels: Record<string, string>) => {
      const directory = mkdtempSync(join(tmpdir(), "image-labels-"));
      try {
        for (const sub of ["bin", ".github/scripts", "apps/egress-proxy"]) {
          mkdirSync(join(directory, sub), { recursive: true });
        }
        writeFileSync(
          join(directory, ".github/scripts/image-labels.sh"),
          read(".github/scripts/image-labels.sh"),
          { mode: 0o755 },
        );
        writeFileSync(
          join(directory, "apps/egress-proxy/Dockerfile"),
          "ARG BUN_IMAGE=bun\n",
        );
        writeFileSync(
          join(directory, "bin/docker"),
          `#!/usr/bin/env bash
case "$*" in
  "image inspect --format {{json .Config}} "*) jq -c '{Labels: .}' <<<"$FAKE_LABELS" ;;
  "image inspect --format {{json .Config.Labels}} "*) echo "$FAKE_LABELS" ;;
  "run --rm --entrypoint cat "*) echo sources ;;
  *) exit 64 ;;
esac
`,
          { mode: 0o755 },
        );
        writeFileSync(
          join(directory, "bin/git"),
          "#!/usr/bin/env bash\necho 2026-12-04T00:00:00Z\n",
          { mode: 0o755 },
        );
        const step = jobs["publish-main"]?.steps.find(
          (s) => s.name === "Record staged digest",
        );
        // The shell GitHub runs a `run` block in by default.
        const run = Bun.spawnSync(
          ["bash", "-e", "-c", step?.run ?? "exit 64"],
          {
            cwd: directory,
            env: {
              PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
              APP: "egress-proxy",
              ARCH: "amd64",
              NAME: "ghcr.io/o/werft-egress-proxy",
              DIGEST: `sha256:${"a".repeat(64)}`,
              IMAGE_ID: `sha256:${"b".repeat(64)}`,
              VERSION: "v1.2.3",
              GITHUB_SHA: commit,
              GITHUB_REF: "refs/heads/main",
              FAKE_LABELS: JSON.stringify(labels),
            },
          },
        );
        const record = join(directory, "arch-staged/egress-proxy-amd64.json");
        return {
          code: run.exitCode,
          out: `${run.stdout.toString()}${run.stderr.toString()}`,
          record: existsSync(record)
            ? (JSON.parse(readFileSync(record, "utf8")) as { commit: string })
            : null,
        };
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    };

    // The record's `commit` is the one the release manifest names.
    test("a digest is staged when its revision label is the record's commit and its source is this repository", () => {
      const run = recordStaged(werftLabels);
      expect({ code: run.code, commit: run.record?.commit }).toEqual({
        code: 0,
        commit,
      });
    });

    test.each([
      ["revision", "0d9b296af33f2b851fcbf4df3e9ec89751734ba4"],
      ["source", "https://github.com/oven-sh/bun"],
      ["url", "https://github.com/oven-sh/bun"],
      ["title", "bun"],
      ["created", "2026-05-13T03:50:35.268Z"],
      ["created", ""],
    ])("a digest whose %s label is %p is not staged", (label, value) => {
      const name = `org.opencontainers.image.${label}`;
      const run = recordStaged({ ...werftLabels, [name]: value });
      expect({ code: run.code, record: run.record }).toEqual({
        code: 1,
        record: null,
      });
      expect(run.out).toContain(`label ${name} is '${value}'`);
    });

    // The cache pull requests read (e2e, quickstart, k8s-smoke and their own
    // image builds) is written by runs that build on a trusted ref: by
    // publish-main on a main push, which builds nowhere else, and by build on
    // a scheduled or manual run, each only when the cache-to step says so
    // (image-cache-to.sh). Never by a pull request.
    test("one job writes the layer cache per run, and never for a pull request", () => {
      const cacheTo = (name: string) =>
        jobs[name]?.steps.find((step) =>
          step.uses?.startsWith("docker/build-push-action@"),
        )?.with?.["cache-to"];
      const scope = "steps.cache-to.outputs.to";
      expect(cacheTo("build")).toBe(
        expression(`github.event_name != 'pull_request' && ${scope} || ''`),
      );
      const gate = (name: string) =>
        jobs[name]?.steps.find(
          (s) => (s as { id?: string }).id === "cache-to",
        ) as
          | {
              if?: string;
              run?: string;
              "continue-on-error"?: boolean;
              env?: Record<string, string>;
            }
          | undefined;
      expect(gate("build")?.if).toBe(
        "matrix.app != 'none' && github.event_name != 'pull_request'",
      );
      expect(gate("publish-main")?.if).toBe("github.event_name == 'push'");
      // The step dates the build inputs, which takes the history, and compares
      // them with origin/main, which an earlier step fetches.
      const publishing = jobs["publish-main"]?.steps ?? [];
      expect(
        publishing.find((s) => s.uses?.startsWith("actions/checkout@"))?.with?.[
          "fetch-depth"
        ],
      ).toBe(0);
      const fetched = publishing.findIndex((s) =>
        s.run?.includes("git fetch --no-tags origin main"),
      );
      expect(fetched).toBeGreaterThan(-1);
      expect(fetched).toBeLessThan(
        publishing.findIndex((s) => (s as { id?: string }).id === "cache-to"),
      );
      expect(
        (jobs["publish-main"] as { "timeout-minutes"?: number })[
          "timeout-minutes"
        ],
      ).toBeLessThanOrEqual(20);
      for (const name of ["build", "publish-main"]) {
        expect(gate(name)?.["continue-on-error"]).toBe(true);
        expect(gate(name)?.run).toBe(
          '.github/scripts/image-cache-to.sh >>"$GITHUB_OUTPUT"',
        );
        expect(gate(name)?.env).toEqual({
          APP: expression("matrix.app"),
          ARCH: expression("matrix.arch"),
          GH_TOKEN: expression("github.token"),
        });
        // The step lists caches; nothing else in the job gets more than read.
        expect(
          (jobs[name] as { permissions?: Record<string, string> })?.permissions
            ?.actions,
        ).toBe("read");
      }
      const mainPush =
        "github.event_name == 'push' && github.ref == 'refs/heads/main'";
      // Of the main runs that publish, only a push writes.
      expect(cacheTo("publish-main")).toBe(
        expression(`github.event_name == 'push' && ${scope} || ''`),
      );
      // On a main push the build step of build does not run at all.
      const step = jobs.build?.steps.find((s) =>
        s.uses?.startsWith("docker/build-push-action@"),
      ) as { if?: string } | undefined;
      expect(step?.if).toBe("matrix.app != 'none'");
      expect(jobs.build?.strategy?.matrix.app).toContain(
        `${mainPush} && '["none"]'`,
      );
      // The scope is the one the readers name (tests/ci-images.test.ts).
      expect(
        jobs.build?.steps.find((s) => s.with?.["cache-from"])?.with?.[
          "cache-from"
        ],
      ).toBe(
        jobs["publish-main"]?.steps.find((s) => s.with?.["cache-from"])?.with?.[
          "cache-from"
        ],
      );
    });

    test("nothing of one arch overwrites the other's", () => {
      const perArch = `${expression("matrix.app")}-${expression("matrix.arch")}`;
      const uploads = (job: Job | undefined) =>
        (job?.steps ?? [])
          .filter((step) => step.uses?.startsWith("actions/upload-artifact@"))
          .map((step) => [step.with?.name, step.with?.path]);
      expect(uploads(jobs.build)).toEqual([
        [`vulnerabilities-${perArch}`, `vulnerabilities/${perArch}.*`],
        [`image-digest-${perArch}`, `digests/${perArch}.json`],
      ]);
      expect(uploads(jobs["publish-main"])).toEqual([
        [`arch-digest-${perArch}`, `arch-staged/${perArch}.json`],
        [`debian-sources-${perArch}`, `debian-sources/${perArch}.md`],
      ]);
      expect(runsOf(jobs["publish-main"])).toContain(
        "staging=$" +
          "{name}:staging-$" +
          "{GITHUB_RUN_ID}-$" +
          "{GITHUB_RUN_ATTEMPT}-$" +
          '{ARCH}"',
      );
    });

    test.each([
      [
        "push",
        "refs/heads/main",
        ["chart-publish-main", "index-main", "promote-main", "publish-main"],
      ],
      ["push", "refs/tags/v1.2.3", []],
      ["push", "refs/heads/feature", []],
      ["push", "refs/tags/sdk-v0.1.0", []],
      ["pull_request", "refs/pull/1/merge", []],
      ["schedule", "refs/heads/main", []],
      // A manual run on main stages images (staging tags only) for a retry.
      ["workflow_dispatch", "refs/heads/main", ["index-main", "publish-main"]],
      ["workflow_dispatch", "refs/tags/v1.2.3", []],
    ] as const)("%s of %s publishes through %j", (event, ref, expected) => {
      expect(
        writers.filter((name) => runs(name, { event, ref })).sort(),
      ).toEqual([...expected]);
    });

    // A manual run on main that retries a release promotes its own staged
    // images (never main-<12>) through the release chain after the approval.
    // Elsewhere a found version changes nothing.
    test.each([
      [
        "workflow_dispatch",
        "refs/heads/main",
        [
          "chart-publish-release",
          "index-main",
          "promote-release",
          "publish-main",
        ],
      ],
      [
        "push",
        "refs/heads/main",
        [
          "chart-publish-main",
          "chart-publish-release",
          "index-main",
          "promote-main",
          "promote-release",
          "publish-main",
        ],
      ],
      ["workflow_dispatch", "refs/tags/v1.2.3", []],
      ["schedule", "refs/heads/main", []],
    ] as const)(
      "%s of %s retrying a release publishes through %j",
      (event, ref, expected) => {
        expect(
          writers
            .filter((name) => runs(name, { event, ref, release: true }))
            .sort(),
        ).toEqual([...expected]);
      },
    );

    test("a main push the plan leaves the chart out of still publishes its images", () => {
      const main = { event: "push", ref: "refs/heads/main", chart: false };
      expect(writers.filter((name) => runs(name, main)).sort()).toEqual([
        "index-main",
        "promote-main",
        "publish-main",
      ]);
      const plan = jobs.plan as unknown as { outputs: Record<string, string> };
      expect(plan.outputs.chart).toBe(expression("steps.plan.outputs.k8s"));
    });

    // What its settings let through is decided there; what may ask is here.
    test("one job opens the release environment, for a release on main alone", () => {
      expect(
        Object.entries(jobs)
          .filter(([, job]) => job.environment !== undefined)
          .map(([name, job]) => [name, job.environment]),
      ).toEqual([["release-approve", "release"]]);
      const release = true;
      for (const [event, ref, opens] of [
        ["push", "refs/heads/main", true],
        ["workflow_dispatch", "refs/heads/main", true],
        ["push", "refs/tags/v1.2.3", false],
        ["workflow_dispatch", "refs/tags/v1.2.3", false],
        ["workflow_dispatch", "refs/heads/feature", false],
        ["pull_request", "refs/pull/1/merge", false],
        ["schedule", "refs/heads/main", false],
      ] as const) {
        expect([
          event,
          ref,
          runs("release-approve", { event, ref, release }),
        ]).toEqual([event, ref, opens]);
      }
      expect(
        runs("release-approve", { event: "push", ref: "refs/heads/main" }),
      ).toBe(false);
    });

    test("buildx writes no attestation into an image: each platform stays one manifest the index joins", () => {
      const builds = Object.values(jobs)
        .flatMap((job) => job.steps ?? [])
        .filter((step) => step.uses?.startsWith("docker/build-push-action@"));
      expect(builds.length).toBeGreaterThan(0);
      for (const step of builds) {
        expect(step.with?.provenance).toBe(false);
        expect(step.with?.sbom).toBeUndefined();
        expect(step.with?.attests).toBeUndefined();
      }
    });

    const attestPin = /^actions\/attest@[0-9a-f]{40}$/;
    const attests = (job: Job | undefined) =>
      (job?.steps ?? []).filter((step) =>
        step.uses?.startsWith("actions/attest"),
      );
    const at = (job: Job | undefined, name: string) =>
      (job?.steps ?? []).findIndex((step) => step.name === name);

    test("publish attests the SBOM and provenance of the digest it checked, keyless and off the registry", () => {
      for (const name of ["publish-main"]) {
        const job = jobs[name];
        const [sbom, provenance, ...rest] = attests(job);
        expect(rest).toEqual([]);
        for (const step of [sbom, provenance]) {
          expect(step?.uses).toMatch(attestPin);
          expect(step?.with?.["subject-name"]).toBe(
            expression("steps.meta.outputs.name"),
          );
          expect(step?.with?.["subject-digest"]).toBe(
            expression("steps.push.outputs.digest"),
          );
          expect(step?.with?.["push-to-registry"]).toBe(false);
        }
        expect(sbom?.name).toBe("Attest the SBOM");
        expect(sbom?.with?.["sbom-path"]).toBe(
          `sbom/${expression("matrix.app")}-${expression("matrix.arch")}.spdx.json`,
        );
        expect(provenance?.name).toBe("Attest the build provenance");
        expect(provenance?.with?.["sbom-path"]).toBeUndefined();
        const generate = job?.steps[at(job, "SBOM of the pushed digest")];
        expect(generate?.run).toBe(
          '.github/scripts/image-sbom.sh "$' +
            "{APP}-$" +
            '{ARCH}" "$' +
            "{NAME}@$" +
            '{DIGEST}" sbom',
        );
        expect(generate?.env?.DIGEST).toBe(
          expression("steps.push.outputs.digest"),
        );
        // Only a digest that passed every check gets attested.
        const attestAt = at(job, "Attest the SBOM");
        for (const check of [
          "Smoke the pushed digest",
          "Licenses and vulnerabilities of the pushed digest",
          "Record staged digest",
          "SBOM of the pushed digest",
        ]) {
          const checkAt = at(job, check);
          expect([check, checkAt > -1 && checkAt < attestAt]).toEqual([
            check,
            true,
          ]);
        }
        expect(at(job, "Attest the build provenance")).toBeGreaterThan(
          attestAt,
        );
      }
    });

    test("index attests the provenance of the index digests it joined", () => {
      for (const name of ["index-main"]) {
        const job = jobs[name];
        const [provenance, ...rest] = attests(job);
        expect(rest).toEqual([]);
        expect(provenance?.uses).toMatch(attestPin);
        expect(provenance?.with).toEqual({
          "subject-checksums": "index-subjects.txt",
          "push-to-registry": false,
        });
        const subjects = job?.steps[at(job, "Index digests to attest")];
        expect(subjects?.run).toBe(
          `jq -r '"\\(.digest | ltrimstr("sha256:"))  \\(.image)"' staged/*.json | tee index-subjects.txt`,
        );
        const joinAt = (job?.steps ?? []).findIndex((step) =>
          step.run?.startsWith(".github/scripts/image-index.sh "),
        );
        expect(joinAt).toBeGreaterThan(-1);
        expect(joinAt).toBeLessThan(at(job, "Index digests to attest"));
        expect(at(job, "Index digests to attest")).toBeLessThan(
          at(job, "Attest the build provenance of the indexes"),
        );
      }
    });

    test("the index subjects line gives actions/attest one hex digest and name per image", () => {
      const subjects = jobs["index-main"]?.steps.find(
        (step) => step.name === "Index digests to attest",
      );
      const directory = mkdtempSync(join(tmpdir(), "index-subjects-"));
      try {
        mkdirSync(join(directory, "staged"));
        const hex = createHash("sha256").update(directory).digest("hex");
        for (const app of ["control-host", "worker"]) {
          writeFileSync(
            join(directory, `staged/${app}.json`),
            JSON.stringify({
              digest: `sha256:${hex}`,
              image: `ghcr.io/x/werft-${app}`,
            }),
          );
        }
        const run = Bun.spawnSync(
          ["bash", "-euo", "pipefail", "-c", subjects?.run ?? ""],
          {
            cwd: directory,
          },
        );
        expect(run.exitCode).toBe(0);
        expect(
          readFileSync(join(directory, "index-subjects.txt"), "utf8"),
        ).toBe(
          `${hex}  ghcr.io/x/werft-control-host\n${hex}  ghcr.io/x/werft-worker\n`,
        );
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    /** Jobs that can mint an OIDC token, and whether a pull request runs them. */
    const oidcHolders = (all: Record<string, Job>) =>
      Object.entries(all)
        .filter(([, job]) => job.permissions?.["id-token"] !== undefined)
        .map(([name, job]) => ({
          name,
          idToken: job.permissions?.["id-token"],
          attestations: job.permissions?.attestations,
          pullRequest:
            ["plan", "build", "supply-chain"].includes(name) ||
            runs(name, { event: "pull_request", ref: "refs/pull/1/merge" }),
        }));

    test("only the attesting jobs can sign, and no pull request runs them", () => {
      expect(
        oidcHolders(jobs).sort((a, b) => a.name.localeCompare(b.name)),
      ).toEqual(
        ["index-main", "publish-main"].map((name) => ({
          name,
          idToken: "write",
          attestations: "write",
          pullRequest: false,
        })),
      );
      expect(Object.keys(permissions)).toEqual(["contents"]);
      for (const [name, job] of Object.entries(jobs)) {
        if (attests(job).length > 0) {
          expect([name, job.permissions?.["id-token"]]).toEqual([
            name,
            "write",
          ]);
        }
      }
    });

    test("the signing check catches a pull request job that could sign", () => {
      const copy = structuredClone(jobs);
      const build = copy.build as Job;
      build.permissions = { ...build.permissions, "id-token": "write" };
      expect(oidcHolders(copy).find((row) => row.name === "build")).toEqual({
        name: "build",
        idToken: "write",
        attestations: undefined,
        pullRequest: true,
      });
    });

    type Permissions = string | Record<string, string> | undefined;
    type Workflow = {
      on?: unknown;
      permissions?: Permissions;
      jobs?: Record<string, { permissions?: Permissions }>;
    };
    const workflows = Object.fromEntries(
      readdirSync(join(root, ".github/workflows"))
        .filter((file) => /\.ya?ml$/.test(file))
        .sort()
        .map((file) => [
          file,
          Bun.YAML.parse(read(`.github/workflows/${file}`)) as Workflow,
        ]),
    );
    const eventsOf = (on: unknown): string[] =>
      typeof on === "string"
        ? [on]
        : Array.isArray(on)
          ? on.map(String)
          : Object.keys((on ?? {}) as object);
    const pullRequestFiles = (all: Record<string, Workflow>) =>
      Object.entries(all)
        .filter(([, workflow]) =>
          eventsOf(workflow.on).some((event) =>
            ["pull_request", "pull_request_target", "workflow_run"].includes(
              event,
            ),
          ),
        )
        .map(([file]) => file);
    const grants = (granted: Permissions, scope: string) =>
      granted === "write-all" ||
      (typeof granted === "object" && granted?.[scope] === "write");
    /**
     * Where a workflow a pull request starts grants `scope` write: on the
     * workflow, or on a job a pull request runs. images.yml gates its jobs by
     * event, so it is read through `runs`; any other such workflow gets none.
     */
    const pullRequestGrants = (all: Record<string, Workflow>, scope: string) =>
      pullRequestFiles(all).flatMap((file) => {
        const workflow = all[file] as Workflow;
        const rows = grants(workflow.permissions, scope)
          ? [`${file}: the workflow`]
          : [];
        for (const [name, job] of Object.entries(workflow.jobs ?? {})) {
          if (
            grants(job.permissions, scope) &&
            (file !== "images.yml" ||
              runs(name, { event: "pull_request", ref: "refs/pull/1/merge" }))
          )
            rows.push(`${file}: ${name}`);
        }
        return rows;
      });

    test("no workflow a pull request starts lets itself or a job a pull request runs write an OIDC token or an attestation", () => {
      expect(pullRequestFiles(workflows)).toEqual(
        expect.arrayContaining(["ci.yml", "images.yml"]),
      );
      for (const scope of ["id-token", "attestations"]) {
        expect([scope, pullRequestGrants(workflows, scope)]).toEqual([
          scope,
          [],
        ]);
      }
    });

    test("the workflow-wide check catches each way a pull request could be given a signing grant", () => {
      const first = (file: string) =>
        Object.keys(workflows[file]?.jobs ?? {})[0] as string;
      const grantOn = (
        file: string,
        change: (workflow: Workflow, job: string) => void,
        base: Record<string, Workflow> = workflows,
      ) => {
        const copy = structuredClone(base);
        change(copy[file] as Workflow, first(file));
        return copy;
      };
      const jobOf = (workflow: Workflow, job: string) =>
        workflow.jobs?.[job] as { permissions?: Permissions };
      // attestations alone, without id-token, on a job a pull request runs
      const attestOnly = grantOn("ci.yml", (workflow, job) => {
        jobOf(workflow, job).permissions = { attestations: "write" };
      });
      expect(pullRequestGrants(attestOnly, "attestations")).toEqual([
        `ci.yml: ${first("ci.yml")}`,
      ]);
      expect(pullRequestGrants(attestOnly, "id-token")).toEqual([]);
      // the workflow's own permissions
      const workflowWide = grantOn("images.yml", (workflow) => {
        workflow.permissions = { contents: "read", "id-token": "write" };
      });
      expect(pullRequestGrants(workflowWide, "id-token")).toEqual([
        "images.yml: the workflow",
      ]);
      // write-all grants every scope
      const everything = grantOn("ci.yml", (workflow, job) => {
        jobOf(workflow, job).permissions = "write-all";
      });
      expect(pullRequestGrants(everything, "id-token")).toEqual([
        `ci.yml: ${first("ci.yml")}`,
      ]);
      // a workflow that signs today, started by pull_request_target instead
      const retargeted = grantOn("pages.yml", (workflow) => {
        workflow.on = { pull_request_target: {} };
      });
      const rows = pullRequestGrants(retargeted, "id-token");
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.startsWith("pages.yml: "))).toBe(true);
      // the same workflows as they are now grant nothing to a pull request
      expect(pullRequestGrants(workflows, "id-token")).toEqual([]);
    });

    test("every language of the docs verifies a digest against main or a v* tag of images.yml only", () => {
      const san = (ref: string) =>
        `https://github.com/JeongJaeSoon/werft/.github/workflows/images.yml@${ref}`;
      const signers = ["", ".en", ".ja"].map((language) => {
        const doc = read(
          `apps/docs/content/docs/run-server/self-hosting/reference/packages${language}.mdx`,
        );
        const found = doc.match(/^SIGNER='([^'\n]+)'$/m);
        expect(found).not.toBeNull();
        const verifies = doc.match(
          /gh attestation verify "oci:\/\/\$\w+" -R JeongJaeSoon\/werft \\\n {2}--cert-identity-regex "\$SIGNER"/g,
        );
        expect(verifies).toHaveLength(2);
        expect(doc).not.toMatch(/^\s+--signer-workflow/m);
        return found?.[1] as string;
      });
      expect(new Set(signers).size).toBe(1);
      const signer = new RegExp(signers[0] as string);
      for (const ref of ["refs/heads/main", "refs/tags/v1.2.3"])
        expect([ref, signer.test(san(ref))]).toEqual([ref, true]);
      for (const ref of [
        "refs/heads/sec-gap13-image-provenance",
        "refs/pull/1/merge",
        "refs/heads/main2",
        "refs/tags/sdk-v1.2.3",
        "refs/tags/v",
      ])
        expect([ref, signer.test(san(ref))]).toEqual([ref, false]);
      expect(
        signer.test(san("refs/heads/main").replace("images.yml", "ci.yml")),
      ).toBe(false);
      expect(
        signer.test(
          san("refs/heads/main").replace("JeongJaeSoon", "someone-else"),
        ),
      ).toBe(false);
      expect(signer.test(`x${san("refs/heads/main")}`)).toBe(false);
      expect(
        signer.test(san("refs/heads/main").replace("images.yml", "imagesXyml")),
      ).toBe(false);
    });

    // A run cancelled or failed before the tag leaves nothing named after the
    // version, and one stopped after it goes on with the same tag: the images,
    // then the chart, then the Release that points at both.
    test("a release writes in one order: every check, the tag, the images, the chart, the Release", () => {
      const needsOf = (name: string): string[] => {
        const needs = jobs[name]?.needs;
        return needs === undefined ? [] : [needs].flat();
      };
      const reaches = (
        name: string,
        target: string,
        seen = new Set<string>(),
      ) => {
        if (name === target) return true;
        if (seen.has(name)) return false;
        seen.add(name);
        return needsOf(name).some((next) => reaches(next, target, seen));
      };
      const order = [
        "release-approve",
        "release-tag",
        "promote-release",
        "chart-publish-release",
        "release-publish",
        "latest-release",
      ];
      for (const [i, name] of order.entries()) {
        for (const before of order.slice(0, i)) {
          expect([name, before, reaches(name, before)]).toEqual([
            name,
            before,
            true,
          ]);
        }
      }
      for (const check of [
        "release-gate",
        "sources-release",
        "worker-compat-release",
        "release-asserts",
        "release-stage",
        "chart-release",
        "release-candidate",
      ]) {
        expect([check, reaches("release-approve", check)]).toEqual([
          check,
          true,
        ]);
        // Nothing it needs writes, so it may stop at any point.
        const held = Object.values(jobs[check]?.permissions ?? {});
        expect([check, held.filter((right) => right !== "read")]).toEqual([
          check,
          [],
        ]);
      }
      // A failed job stops the ones after it: none runs whatever happened.
      for (const name of order.slice(0, -1)) {
        expect([name, jobs[name]?.if]).toEqual([
          name,
          "needs.release-detect.outputs.tag != ''",
        ]);
      }
    });

    // The version is taken once promote-release starts, so what may stop the
    // promotion is asked of the same records before.
    test("the promotion publishes the records the checks before the tag read", () => {
      const stage = jobs["release-stage"];
      const promote = jobs["promote-release"];
      expect(runsOf(stage)).toContain(
        ".github/scripts/image-promote.sh staged digests check",
      );
      const uploads = (stage?.steps ?? [])
        .filter((step) => step.uses?.startsWith("actions/upload-artifact@"))
        .map((step) => step.with?.name);
      expect(uploads).toEqual([
        "staged-digests-release",
        "image-digests-published-release",
      ]);
      const downloads = (promote?.steps ?? [])
        .filter((step) => step.uses?.startsWith("actions/download-artifact@"))
        .map((step) => step.with?.name);
      expect(downloads).toEqual(uploads);
      expect((promote?.steps ?? []).flatMap((step) => step.run ?? [])).toEqual([
        expect.stringContaining('<<<"$CANDIDATE"'),
        ".github/scripts/image-promote.sh staged digests",
        "diff -r tested digests",
      ]);
    });

    test("the images and the chart are held to what the approval confirmed", () => {
      const confirmed = expression("needs.release-approve.outputs.candidate");
      expect(jobs["release-approve"]?.outputs).toEqual({
        candidate: expression("steps.confirmed.outputs.candidate"),
      });
      expect(jobs["chart-publish-release"]?.env?.CHART_CONFIRMED).toBe(
        confirmed,
      );
      const compare = jobs["promote-release"]?.steps?.find(
        (step) => step.env?.CANDIDATE !== undefined,
      );
      expect(compare?.env?.CANDIDATE).toBe(confirmed);

      const digest = () => `sha256:${randomBytes(32).toString("hex")}`;
      const images = ["control-host", "egress-proxy", "worker"].map((app) => ({
        image: `ghcr.io/o/werft-${app}`,
        digest: digest(),
      }));
      const lines = images.map((one) => `${one.image}@${one.digest}`);
      const chart = `werft-1.2.3.tgz@${digest()}`;
      const directory = mkdtempSync(join(tmpdir(), "confirmed-"));
      try {
        mkdirSync(join(directory, "staged"));
        for (const [at, one] of images.entries()) {
          writeFileSync(
            join(directory, `staged/${at}.json`),
            JSON.stringify(one),
          );
        }
        const run = (candidate: string[]) =>
          Bun.spawnSync(["bash", "-e", "-c", compare?.run ?? "exit 64"], {
            cwd: directory,
            env: { ...process.env, CANDIDATE: candidate.join("\n") },
          }).exitCode;
        expect(run([...lines, chart])).toBe(0);
        expect(run([])).toBe(1);
        expect(run([...lines.slice(1), chart])).toBe(1);
        const other = `ghcr.io/o/werft-control-host@${digest()}`;
        expect(run([other, ...lines.slice(1), chart])).toBe(1);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    test("the sources job holds no write, so it needs no approval", () => {
      for (const name of ["sources-release", "sources-main"]) {
        expect(jobs[name]?.permissions).toBeUndefined();
        expect(jobs[name]?.environment).toBeUndefined();
      }
      expect(jobs["sources-main"]?.if).toBe(jobs["index-main"]?.if);
    });

    test("the chart follows its own path's promotion, and installs before it is pushed", () => {
      expect(jobs["chart-main"]?.needs).toEqual(["plan", "promote-main"]);
      expect(jobs["chart-publish-main"]?.needs).toBe("chart-main");
      expect(jobs["chart-release"]?.needs).toEqual([
        "release-detect",
        "release-stage",
      ]);
      for (const name of ["chart-release", "chart-main"]) {
        expect(jobs[name]?.permissions).toBeUndefined();
      }
      // A retry's main run promotes no main-<12>, so no chart of it either.
      // The plan can leave a main push's chart out, and nothing else.
      expect(jobs["chart-main"]?.if).toBe(
        `needs.plan.outputs.chart != 'false' && ${jobs["promote-main"]?.if}`,
      );
      expect(jobs["chart-publish-main"]?.if).toBe(jobs["promote-main"]?.if);
      expect(jobs["chart-main"]?.steps).toEqual(
        jobs["chart-release"]?.steps ?? [],
      );
      expect(jobs["chart-publish-main"]?.steps).toEqual(
        jobs["chart-publish-release"]?.steps ?? [],
      );
      // Only a main chart's push may be tried again (chart-push.sh).
      expect(
        Object.entries(jobs)
          .filter(([, job]) => job.env?.CHART_PUSH_TRIES !== undefined)
          .map(([name, job]) => [name, job.env?.CHART_PUSH_TRIES]),
      ).toEqual([["chart-publish-main", "3"]]);
      expect(text.match(/CHART_PUSH_TRIES/g)).toHaveLength(1);

      const steps = jobs["chart-main"]?.steps ?? [];
      const index = (needle: string) =>
        steps.findIndex((step) => (step.run ?? "").includes(needle));
      const packageStep = index("chart-package.ts published chart-out");
      const read = index("docker manifest inspect");
      const install = index("deploy/kind/up.sh");
      // The suffix is empty on main's path and `-release` on a release's, so
      // its artifacts do not meet main's.
      const suffix = expression("env.ARTIFACT_SUFFIX");
      const upload = steps.findIndex(
        (step) => step.with?.name === `chart${suffix}`,
      );
      expect(packageStep).toBeGreaterThan(-1);
      expect(read).toBeGreaterThan(packageStep);
      expect(install).toBeGreaterThan(read);
      expect(upload).toBeGreaterThan(install);
      expect(steps[install]?.run).toContain("CHART_PACKAGE=");
      expect(
        steps.flatMap((step) => step.with?.name ?? []).slice(0, 1),
      ).toEqual([`image-digests-published${suffix}`]);
      expect(runsOf(jobs["chart-main"])).not.toContain("docker login");
      expect(runsOf(jobs["chart-publish-main"])).toContain("chart-push.sh");
    });

    test("main's images are promoted after every image", () => {
      expect(jobs["sources-main"]?.steps).toEqual(
        jobs["sources-release"]?.steps ?? [],
      );
      expect(jobs["sources-main"]?.needs).toBe("publish-main");
      expect(jobs["index-main"]?.needs).toBe("sources-main");
      expect(jobs["promote-main"]?.needs).toBe("index-main");
      const publish = runsOf(jobs["publish-main"]);
      expect(publish).toContain("git merge-base --is-ancestor");
      // The pull of the digest just pushed is the retried step; the smoke
      // that follows it is not.
      expect(publish).toContain('image-pull.sh "$' + "{NAME}@$" + '{DIGEST}"');
      expect(publish).not.toContain("docker pull");
      expect(publish).toContain(
        'image-smoke.sh "$APP" "$' + "{NAME}@$" + '{DIGEST}"',
      );
      expect(publish).toContain(
        'image-licenses.sh "$APP" "$' + "{NAME}@$" + '{DIGEST}"',
      );
      expect(publish).toContain(
        'image-scan.sh "$' +
          "{APP}-$" +
          '{ARCH}" "$' +
          "{NAME}@$" +
          '{DIGEST}"',
      );
      expect(runsOf(jobs.build)).toContain(
        'image-licenses.sh "$APP" "$' + "{NAME}:sha-$" + '{GITHUB_SHA::12}"',
      );
      // Shared steps: a release sets RELEASE_REF, and is strict.
      expect(
        jobs["sources-main"]?.steps.flatMap(
          (step) => step.env?.SOURCES_MODE ?? [],
        ),
      ).toEqual([expression("env.RELEASE_REF == '' && 'main' || 'release'")]);
      expect(jobs["sources-main"]?.env).toBeUndefined();
      expect(jobs["sources-release"]?.env?.RELEASE_REF).toBe(
        `refs/tags/${expression("needs.release-detect.outputs.tag")}`,
      );
      expect(runsOf(jobs["sources-main"])).toContain(
        'image-sources.sh debian-sources unverified-sources "$SOURCES_MODE" held-sources-prior held-sources',
      );
      // A failed attempt hands its answers on, and the next one takes them
      // only from its own run and its own job.
      for (const name of ["sources-main"]) {
        const steps = jobs[name]?.steps ?? [];
        const upload = steps.find((step) =>
          String(step.with?.name).startsWith("held-sources-"),
        );
        expect(upload?.if).toBe("always()");
        expect(upload?.with?.name).toBe(
          `held-sources-${expression("github.job")}-${expression("github.run_attempt")}`,
        );
        const download = steps.find((step) =>
          String(step.with?.pattern).startsWith("held-sources-"),
        );
        expect(download?.if).toBe("github.run_attempt > 1");
        expect(download?.with?.pattern).toBe(
          `held-sources-${expression("github.job")}-*`,
        );
      }
      expect(
        jobs["publish-main"]?.steps.flatMap((step) => step.with?.push ?? []),
      ).toEqual([true]);
      expect(
        jobs["publish-main"]?.steps.flatMap((step) => step.with?.tags ?? []),
      ).toEqual([expression("steps.meta.outputs.staging")]);
      expect(runsOf(jobs["index-main"])).toContain(
        "image-index.sh arch-staged unverified-sources staged",
      );
      expect(runsOf(jobs["promote-main"])).toContain(
        "image-promote.sh staged digests",
      );
      // The digests of a run, for whatever reads them next.
      expect(
        jobs["index-main"]?.steps.flatMap((step) => step.with?.name ?? []),
      ).toEqual(["unverified-sources", "staged-digests"]);
      expect(
        jobs["promote-main"]?.steps.flatMap((step) => step.with?.name ?? []),
      ).toEqual(["staged-digests", "image-digests-published"]);
    });

    test("a later merge neither drops nor interrupts a main commit", () => {
      // A run's own group, or the next run replaces its pending one.
      expect(concurrency.group).toBe(
        `images-${expression("github.event_name")}-${expression(
          "github.event.pull_request.number || github.run_id",
        )}`,
      );
      // Only PR runs are cancellable; publish and release runs never are.
      expect(concurrency["cancel-in-progress"]).toBe(
        expression("github.event_name == 'pull_request'"),
      );
      // In a shared group a queued entry would replace another's promotion.
      // Two runs never promote one version: only one of them makes its tag.
      for (const name of ["promote-main", "promote-release"]) {
        expect(jobs[name]?.concurrency).toBeUndefined();
      }
    });
  });

  describe("chart-package.ts", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const repo = (app: string) => `ghcr.io/jeongjaesoon/werft-${app}`;
    const hex = (c: string) => `sha256:${c.repeat(64)}`;
    const runtime = {
      engine: "claude",
      sdkVersion: "0.3.280",
      cliVersion: "2.1.280",
      profileDigestScheme: 1,
    };
    const releasedAt = "2026-11-10T01:02:03Z";
    const records = () => [
      {
        app: "control-host",
        image: repo("control-host"),
        digest: hex("a"),
        promoted: true,
        commit: sha,
        runtime: null,
      },
      {
        app: "egress-proxy",
        image: repo("egress-proxy"),
        digest: hex("b"),
        promoted: true,
        commit: sha,
        runtime: null,
      },
      {
        app: "worker",
        image: repo("worker"),
        digest: hex("c"),
        promoted: true,
        commit: sha,
        releasedAt,
        runtime,
      },
    ];
    const version = (ref: string, chartYamlVersion = "0.1.0") =>
      chartVersion({ ref, sha, chartYamlVersion, chartName: "werft" });

    test("main prereleases carry the commit in one hyphenated identifier", () => {
      expect(version("refs/heads/main")).toEqual({
        version: "0.1.0-main-0123456789ab",
        appVersion: "main-0123456789ab",
      });
    });

    test.each([
      ["refs/tags/v1.2.3", "1.2.3"],
      ["refs/tags/v1.2.3-rc.1", "1.2.3-rc.1"],
    ])("%s gives chart %s", (ref, expected) => {
      expect(version(ref)).toEqual({
        version: expected,
        appVersion: ref.slice("refs/tags/".length),
      });
    });

    test.each([
      ["refs/tags/v1", /is not v/],
      ["refs/tags/v1.2.3+build.1", /is not v/],
      ["refs/tags/v1.2.3-rc.", /is not v/],
      ["refs/tags/v1.2.3-01", /is not v/],
      ["refs/tags/v01.2.3", /is not v/],
      ["refs/tags/sdk-v0.1.0", /is not v/],
      ["refs/heads/feature", /no chart is published/],
      ["refs/pull/1/merge", /no chart is published/],
      [`refs/tags/v1.2.3-${"a".repeat(60)}`, /label/],
    ])("%s is refused", (ref, message) => {
      expect(() => version(ref)).toThrow(message);
    });

    test("main refuses a Chart.yaml version it cannot extend", () => {
      expect(() => version("refs/heads/main", "1.2.3-rc.1")).toThrow(
        "not X.Y.Z",
      );
    });

    test("takes one promoted image of this commit per app", () => {
      expect(publishedImages(records(), sha).worker).toEqual({
        repository: repo("worker"),
        digest: hex("c"),
        runtime,
        releasedAt,
      });
    });

    test("the package's release images are the worker image as an images.workers entry", () => {
      expect(releaseImages(publishedImages(records(), sha))).toEqual([
        { repository: repo("worker"), digest: hex("c"), runtime, releasedAt },
      ]);
    });

    const patch = (r: Row[], i: number, change: Partial<Row>) =>
      r.map((row, j) => (j === i ? { ...row, ...change } : row));

    test.each([
      ["a missing app", (r: Row[]) => r.slice(1), /no image record/],
      ["a duplicate", (r: Row[]) => [...r, r[0]], /two image records/],
      ["an unknown app", (r: Row[]) => [{ ...r[0], app: "x" }], /unexpected/],
      [
        "an image never promoted",
        (r: Row[]) => patch(r, 0, { promoted: false }),
        /not promoted/,
      ],
      [
        "another commit",
        (r: Row[]) => patch(r, 0, { commit: "f".repeat(40) }),
        /is of/,
      ],
      [
        "a tag for a digest",
        (r: Row[]) => patch(r, 0, { digest: "main-1" }),
        /has digest/,
      ],
      [
        "a worker without a runtime",
        (r: Row[]) => patch(r, 2, { runtime: null }),
        /./,
      ],
      [
        "a runtime the readers refuse",
        (r: Row[]) => patch(r, 2, { runtime: { engine: "e" } }),
        /./,
      ],
      [
        "a worker image that carries another engine",
        (r: Row[]) => patch(r, 2, { runtime: { ...runtime, engine: "codex" } }),
        /./,
      ],
      [
        "a worker image without releasedAt",
        (r: Row[]) => patch(r, 2, { releasedAt: undefined }),
        /worker has releasedAt undefined/,
      ],
      ...(
        [
          "2026-11-10T01:02:03+09:00",
          "2026-11-10T01:02:03.5Z",
          "2026-02-30T00:00:00Z",
          "2026-11-10",
          1_762_736_523,
        ] as const
      ).map(
        (value) =>
          [
            `a worker image with releasedAt ${value}`,
            (r: Row[]) => patch(r, 2, { releasedAt: value }),
            /worker has releasedAt/,
          ] as const,
      ),
    ])("refuses %s", (_label, change, message) => {
      expect(() => publishedImages(change(records()) as Row[], sha)).toThrow(
        message,
      );
    });

    const chartValues = read("deploy/helm/werft/values.yaml");

    test("bakes the digests and the worker image as the list, and changes nothing else", () => {
      const images = publishedImages(records(), sha);
      const baked = bakeValues(chartValues, images);
      const parsed = Bun.YAML.parse(baked) as {
        images: Record<string, Record<string, unknown>> & {
          workers: unknown;
        };
      };
      expect(parsed.images.controlHost?.digest).toBe(hex("a"));
      expect(parsed.images.egressProxy?.digest).toBe(hex("b"));
      expect(parsed.images.workers).toEqual(releaseImages(images));
      // An installation of one image sets images.workers: [] and fills these.
      expect(parsed.images.worker?.digest).toBe("");
      expect(parsed.images.worker?.runtime).toEqual({});
      expect(parsed.images.workerPrevious?.digest).toBe("");
      expect(parsed.images.workerPrevious?.runtime).toEqual({});

      const original = chartValues.split("\n");
      const lines = baked.split("\n");
      // The list line becomes one line per image, below the two digests.
      const at = original.indexOf("  workers: []");
      expect(at).toBeGreaterThan(-1);
      expect(lines.slice(at, at + 2)).toEqual([
        "  workers:",
        ...releaseImages(images).map(
          (entry) => `    - ${JSON.stringify(entry)}`,
        ),
      ]);
      expect(lines.slice(at + 2)).toEqual(original.slice(at + 1));
      expect(
        lines.slice(0, at).filter((line, i) => line !== original[i]),
      ).toEqual([`    digest: ${hex("a")}`, `    digest: ${hex("b")}`]);
    });

    // The packaged defaults reach api and scheduler as WORKER_IMAGES, one
    // entry per images.workers entry (deploy/helm/render-check.ts holds the
    // render to that); both refuse to start on an image of an engine this
    // build does not install.
    test("api and scheduler start on the baked list, and would not on a Codex image", () => {
      const images = publishedImages(records(), sha);
      const asWorkerImages = (entries: unknown[]) => ({
        WORKER_IMAGES: JSON.stringify(
          (
            entries as {
              repository: string;
              digest: string;
              runtime: unknown;
              releasedAt: string;
            }[]
          ).map((e) => ({
            image: `${e.repository}@${e.digest}`,
            runtime: e.runtime,
            released_at: e.releasedAt,
          })),
        ),
      });
      const baked = Bun.YAML.parse(bakeValues(chartValues, images)) as {
        images: { workers: unknown[] };
      };
      expect(
        uninstalledImageEngines(
          asWorkerImages(baked.images.workers),
          installedDescriptors,
        ),
      ).toEqual([]);
      expect(
        uninstalledImageEngines(
          asWorkerImages([
            images.worker,
            {
              ...images.worker,
              repository: repo("worker-codex"),
              digest: hex("d"),
              runtime: {
                engine: "codex",
                sdkVersion: "0.167.0",
                cliVersion: "0.167.0",
              },
            },
          ]),
          installedDescriptors,
        ),
      ).toEqual([expect.stringContaining("WORKER_IMAGES[1]")]);
    });

    test("stops on a repository the chart does not default to", () => {
      const images = publishedImages(records(), sha);
      expect(() =>
        bakeValues(chartValues, {
          ...images,
          worker: { ...images.worker, repository: "ghcr.io/x/werft-worker" },
        }),
      ).toThrow("images.worker.repository is");
    });

    test("stops when values.yaml is not in the form it edits", () => {
      const images = publishedImages(records(), sha);
      const filled = chartValues.replace(
        /^( {2}worker:\n {4}repository: \S+\n {4})digest: ""/m,
        `$1digest: ${hex("d")}`,
      );
      expect(filled).not.toBe(chartValues);
      expect(() => bakeValues(filled, images)).toThrow(
        "images.worker in values.yaml is not in the known form",
      );
      const listed = chartValues.replace(/^ {2}workers: \[\]$/m, "  workers:");
      expect(listed).not.toBe(chartValues);
      expect(() => bakeValues(listed, images)).toThrow(
        "images.workers in values.yaml is not in the known form",
      );
      expect(() => bakeValues("other: 1\n", images)).toThrow("no images block");
    });
  });

  describe("chart-push.sh", () => {
    // A registry of one tgz per version. Anything but the logged-in client
    // sets HELM_REGISTRY_CONFIG, so the fake can tell the two apart.
    const fakeHelm = `#!/usr/bin/env bash
set -euo pipefail
if [ -n "\${HELM_REGISTRY_CONFIG:-}" ]; then who=anonymous; else who=login; fi
echo "$who $1 $2 docker=\${DOCKER_CONFIG:-unset}" >>"$FAKE/log"
case "$1" in
  registry) cat >"$FAKE/token" ;;
  pull)
    if [ "$who" = login ] && [ -n "\${FAKE_LOGIN_SAYS:-}" ]; then echo "$FAKE_LOGIN_SAYS" >&2; exit 1; fi
    if [ "$who" = anonymous ] && [ -n "\${FAKE_ANONYMOUS_BEFORE_PUSH_SAYS:-}" ] && [ ! -f "$FAKE/pushed" ]; then
      echo "$FAKE_ANONYMOUS_BEFORE_PUSH_SAYS" >&2; exit 1
    fi
    if [ "$who" = anonymous ] && [ -n "\${FAKE_ANONYMOUS_AFTER_PUSH_SAYS:-}" ] && [ -f "$FAKE/pushed" ]; then
      echo "$FAKE_ANONYMOUS_AFTER_PUSH_SAYS" >&2; exit 1
    fi
    shift 2
    version=""; dest=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --version) version="$2"; shift 2 ;;
        --destination) dest="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    stored="$FAKE/store/werft-$version.tgz"
    if [ ! -f "$stored" ]; then echo "failed to perform: not found" >&2; exit 1; fi
    cp "$stored" "$dest/"
    ;;
  push)
    if [ -n "\${FAKE_PUSH_SAYS:-}" ] && [ "$(grep -c '^login push ' "$FAKE/log")" -le "\${FAKE_PUSH_FAILS:-0}" ]; then
      [ -z "\${FAKE_PUSH_LANDS:-}" ] || cp "$2" "$FAKE/store/"
      echo "$FAKE_PUSH_SAYS" >&2; exit 1
    fi
    touch "$FAKE/pushed"; cp "$2" "$FAKE/store/" ;;
  show) echo "name: werft" ;;
  *) exit 64 ;;
esac
`;
    const version = "0.1.0-main-0123456789ab";

    const fixture = () => {
      const directory = mkdtempSync(join(tmpdir(), "chart-push-"));
      for (const name of ["bin", "store", "out"])
        mkdirSync(join(directory, name));
      writeFileSync(join(directory, "bin/helm"), fakeHelm, { mode: 0o755 });
      const pack = (target: string, values: string, stamp: string) => {
        const chart = join(directory, `src-${stamp}`, "werft");
        mkdirSync(chart, { recursive: true });
        writeFileSync(join(chart, "values.yaml"), values);
        // A packaging time, as two runs' packages of one chart differ by.
        const packed = Bun.spawnSync([
          "tar",
          "-czf",
          target,
          "-C",
          join(directory, `src-${stamp}`),
          "werft",
        ]);
        expect(packed.exitCode).toBe(0);
      };
      const candidate = join(directory, "out", `werft-${version}.tgz`);
      const stored = join(directory, "store", `werft-${version}.tgz`);
      pack(candidate, "digest: a\n", "candidate");
      const push = (env: Record<string, string> = {}) => {
        const run = Bun.spawnSync(
          [
            "bash",
            join(root, ".github/scripts/chart-push.sh"),
            candidate,
            "ghcr.io/o",
          ],
          {
            env: {
              PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
              FAKE: directory,
              REGISTRY_TOKEN: "token",
              GITHUB_ACTOR: "actor",
              ...env,
            },
          },
        );
        return {
          code: run.exitCode,
          out: `${run.stdout.toString()}${run.stderr.toString()}`,
        };
      };
      const log = () => readFileSync(join(directory, "log"), "utf8");
      const pushed = () => existsSync(join(directory, "pushed"));
      return { pack, candidate, stored, push, log, pushed };
    };

    test("a new version is pushed and read back with no login at all", () => {
      const repo = fixture();
      const run = repo.push();
      expect(run.code).toBe(0);
      expect(repo.pushed()).toBe(true);
      expect(run.out).toContain("name: werft");
      const lines = repo.log().trim().split("\n");
      expect(lines[0]).toStartWith("login registry login");
      const last = lines.filter((line) => line.startsWith("anonymous"));
      expect(last.map((line) => line.split(" ")[1])).toEqual(["pull", "show"]);
      // Helm falls back to Docker's credentials unless they are cleared too.
      for (const line of last) expect(line).toContain("/no-login");
    });

    const tagNotFound =
      'Error: failed to perform "Tag" on destination: sha256:0123: not found';
    // What images.yml gives chart-publish-main, without the pause.
    const mainChart = { CHART_PUSH_TRIES: "3", CHART_PUSH_RETRY_SECONDS: "0" };
    const pushes = (log: string) =>
      log.split("\n").filter((line) => line.startsWith("login push ")).length;

    test("a push whose tag the registry does not find yet is looked up and pushed again", () => {
      const repo = fixture();
      const run = repo.push({
        ...mainChart,
        FAKE_PUSH_SAYS: tagNotFound,
        FAKE_PUSH_FAILS: "1",
      });
      expect(run.code).toBe(0);
      expect(run.out).toContain("try 1 of 3");
      expect(pushes(repo.log())).toBe(2);
      expect(repo.pushed()).toBe(true);
    });

    test("a push that landed although its tag was not found is compared, not written again", () => {
      const repo = fixture();
      const run = repo.push({
        ...mainChart,
        FAKE_PUSH_SAYS: tagNotFound,
        FAKE_PUSH_FAILS: "1",
        FAKE_PUSH_LANDS: "1",
      });
      expect(run.code).toBe(0);
      expect(run.out).toContain("already published");
      expect(pushes(repo.log())).toBe(1);
    });

    test("a tag the registry never finds fails after the third push", () => {
      const repo = fixture();
      const run = repo.push({
        ...mainChart,
        FAKE_PUSH_SAYS: tagNotFound,
        FAKE_PUSH_FAILS: "3",
      });
      expect(run.code).toBe(1);
      expect(pushes(repo.log())).toBe(3);
      expect(repo.pushed()).toBe(false);
    });

    test.each([
      ["another reason", "Error: 500 upstream"],
      [
        "not found on another line than the tag",
        'Error: failed to perform "Tag" on destination: 500 upstream\ncache marker not found',
      ],
      [
        "another reason after a warning about the tag",
        `Warning: ${tagNotFound.slice("Error: ".length)}\nError: 500 upstream`,
      ],
    ])("a push that fails for %s is not tried again", (_, says) => {
      const repo = fixture();
      const run = repo.push({
        ...mainChart,
        FAKE_PUSH_SAYS: says,
        FAKE_PUSH_FAILS: "3",
      });
      expect(run.code).toBe(1);
      expect(run.out).toContain("500 upstream");
      expect(pushes(repo.log())).toBe(1);
    });

    test("a push the workflow did not mark as a main chart's is not tried again, whatever the registry answered", () => {
      const repo = fixture();
      const run = repo.push({
        FAKE_PUSH_SAYS: tagNotFound,
        FAKE_PUSH_FAILS: "1",
        CHART_PUSH_RETRY_SECONDS: "0",
      });
      expect(run.code).toBe(1);
      expect(pushes(repo.log())).toBe(1);
      expect(repo.pushed()).toBe(false);
    });

    test("the same files under a new package time are a rerun, not a write", () => {
      const repo = fixture();
      repo.pack(repo.stored, "digest: a\n", "stored");
      const run = repo.push();
      expect(run.code).toBe(0);
      expect(run.out).toContain("already published");
      expect(repo.pushed()).toBe(false);
    });

    test("other files under the version fail and overwrite nothing", () => {
      const repo = fixture();
      repo.pack(repo.stored, "digest: b\n", "stored");
      const before = readFileSync(repo.stored);
      const run = repo.push();
      expect(run.code).toBe(1);
      expect(run.out).toContain("differs");
      expect(repo.pushed()).toBe(false);
      expect(readFileSync(repo.stored).equals(before)).toBe(true);
    });

    test("denied both ways is the package's first publish", () => {
      const repo = fixture();
      const run = repo.push({
        FAKE_LOGIN_SAYS: "403: denied",
        FAKE_ANONYMOUS_BEFORE_PUSH_SAYS: "403: denied",
      });
      expect(run.code).toBe(0);
      expect(repo.pushed()).toBe(true);
    });

    test("denied to the login, then a broken anonymous lookup, writes nothing", () => {
      const repo = fixture();
      const run = repo.push({
        FAKE_LOGIN_SAYS: "403: denied",
        FAKE_ANONYMOUS_BEFORE_PUSH_SAYS: "500 upstream",
      });
      expect(run.code).toBe(1);
      expect(repo.pushed()).toBe(false);
    });

    test("denied to the login does not hide a public version", () => {
      const repo = fixture();
      repo.pack(repo.stored, "digest: b\n", "stored");
      const run = repo.push({ FAKE_LOGIN_SAYS: "403: denied" });
      expect(run.code).toBe(1);
      expect(repo.pushed()).toBe(false);
    });

    test("a lookup that fails for another reason does not read as absent", () => {
      const repo = fixture();
      const run = repo.push({ FAKE_LOGIN_SAYS: "500 upstream" });
      expect(run.code).toBe(1);
      expect(run.out).toContain("could not look up");
      expect(repo.pushed()).toBe(false);
    });

    const named = (file: string) =>
      `werft-${version}.tgz@sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;

    test("the confirmed chart is pushed", () => {
      const repo = fixture();
      const lines = `ghcr.io/o/werft-worker@sha256:0\n${named(repo.candidate)}`;
      expect(repo.push({ CHART_CONFIRMED: lines }).code).toBe(0);
      expect(repo.pushed()).toBe(true);
    });

    test("a chart that is not the confirmed one is not pushed, nor one nobody confirmed", () => {
      const repo = fixture();
      repo.pack(join(repo.stored, "../other"), "digest: b\n", "other");
      const other = named(join(repo.stored, "../other"));
      for (const lines of [other, ""]) {
        const run = repo.push({ CHART_CONFIRMED: lines });
        expect(run.code).toBe(1);
        expect(run.out).toContain("is not the confirmed chart");
        expect(repo.pushed()).toBe(false);
      }
    });

    test("a published chart of the same files that is not the confirmed one fails the run", () => {
      const repo = fixture();
      // Another compression, so the bytes differ whatever the clock says.
      repo.pack(repo.stored, "digest: a\n", "stored");
      writeFileSync(
        repo.stored,
        Bun.gzipSync(Bun.gunzipSync(readFileSync(repo.stored)), { level: 1 }),
      );
      expect(named(repo.stored)).not.toBe(named(repo.candidate));
      const run = repo.push({ CHART_CONFIRMED: named(repo.candidate) });
      expect(run.code).toBe(1);
      expect(run.out).toContain("is not the confirmed chart");
    });

    test("a chart nobody can read without a login fails the run", () => {
      const repo = fixture();
      const run = repo.push({
        FAKE_ANONYMOUS_AFTER_PUSH_SAYS: "403: denied",
      });
      expect(run.code).toBe(1);
      expect(run.out).toContain("does not read back without a login");
    });
  });

  describe("image-scan.sh", () => {
    const script = join(root, ".github/scripts/image-scan.sh");

    test("a build whose scan got no answer fails the job", () => {
      const build = Bun.YAML.parse(read(".github/workflows/images.yml")) as {
        jobs: {
          build: { steps: { name?: string; "continue-on-error"?: boolean }[] };
        };
      };
      const scan = build.jobs.build.steps.find(
        (step) => step.name === "Vulnerability scan",
      );
      expect(scan).toBeDefined();
      expect(scan?.["continue-on-error"]).toBeUndefined();
    });

    test("a scanner download that keeps failing exits non-zero and leaves error", () => {
      const directory = mkdtempSync(join(tmpdir(), "image-scan-"));
      try {
        mkdirSync(join(directory, "bin"));
        // The pinned checksums are per architecture; pretend to be x86_64 so
        // the run reaches the download on any host.
        writeFileSync(
          join(directory, "bin/uname"),
          "#!/usr/bin/env bash\necho x86_64\n",
          { mode: 0o755 },
        );
        writeFileSync(
          join(directory, "bin/curl"),
          '#!/usr/bin/env bash\necho "$*" >>"$FAKE/curl"\nexit 22\n',
          { mode: 0o755 },
        );
        const result = Bun.spawnSync(
          ["bash", script, "app-amd64", "image:ref", join(directory, "out")],
          {
            env: {
              PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
              FAKE: directory,
              GITHUB_STEP_SUMMARY: join(directory, "summary"),
            },
          },
        );
        expect(result.exitCode).toBe(22);
        expect(readFileSync(join(directory, "out/app-amd64.txt"), "utf8")).toBe(
          "error\n",
        );
        // A persistent browser failure switches to the independently pinned API.
        // Its bounded retries do not turn a missing scanner into a clean scan.
        const args = readFileSync(join(directory, "curl"), "utf8");
        expect(args).toContain("--retry-all-errors");
        expect(args).toContain(
          "https://api.github.com/repos/anchore/grype/releases/assets/570620608",
        );
        expect(args).toContain("Accept: application/octet-stream");
        expect(args).toMatch(/--retry-delay [1-9]\d*/);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    // The whole script, over a scanner that answers with `found`.
    const scan = (
      found: { id: string; paths: string[] }[],
      exceptions: Record<string, string>[],
      today: string,
    ) => {
      const directory = mkdtempSync(join(tmpdir(), "image-scan-"));
      try {
        for (const path of ["bin", "fixture", ".github/scripts"])
          mkdirSync(join(directory, path), { recursive: true });
        const executable = (path: string, body: string) =>
          writeFileSync(
            join(directory, path),
            `#!/usr/bin/env bash\n${body}\n`,
            { mode: 0o755 },
          );
        executable("bin/uname", "echo x86_64");
        executable("bin/date", `echo ${today}`);
        executable(
          "bin/curl",
          'while [ "$1" != -o ]; do shift; done; cp "$FAKE/archive.tgz" "$2"',
        );
        if (!Bun.which("sha256sum"))
          executable("bin/sha256sum", 'exec shasum -a 256 "$@"');
        executable(
          "fixture/grype",
          'for arg in "$@"; do case "$arg" in json=*) cp "$FAKE/scan.json" "${arg#json=}" ;; esac; done',
        );
        writeFileSync(
          join(directory, "scan.json"),
          JSON.stringify({
            matches: found.map(({ id, paths }) => ({
              artifact: {
                name: "tar",
                version: "7.5.22",
                locations: paths.map((path) => ({ path })),
              },
              vulnerability: {
                id,
                severity: "High",
                fix: { state: "fixed", versions: ["8.0.0"] },
              },
            })),
          }),
        );
        const archive = join(directory, "archive.tgz");
        Bun.spawnSync([
          "tar",
          "-czf",
          archive,
          "-C",
          join(directory, "fixture"),
          "grype",
        ]);
        const pin = createHash("sha256")
          .update(readFileSync(archive))
          .digest("hex");
        const copy = join(directory, ".github/scripts/image-scan.sh");
        writeFileSync(
          copy,
          readFileSync(script, "utf8").replace(
            /GRYPE_SHA256=[0-9a-f]{64}/g,
            `GRYPE_SHA256=${pin}`,
          ),
        );
        writeFileSync(
          join(directory, ".github/vulnerability-exceptions.json"),
          JSON.stringify(exceptions),
        );
        const run = Bun.spawnSync(
          ["bash", copy, "worker-amd64", "image:ref", join(directory, "out")],
          {
            env: {
              PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
              FAKE: directory,
              GITHUB_STEP_SUMMARY: join(directory, "summary"),
            },
          },
        );
        expect(run.exitCode).toBe(0);
        return readFileSync(
          join(directory, "out/worker-amd64.txt"),
          "utf8",
        ).trim();
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    };

    test("[보안] an exception with a path covers its advisory in that one copy, to its last day", () => {
      const npms =
        "/usr/local/lib/node_modules/npm/node_modules/tar/package.json";
      const apps = "/app/node_modules/tar/package.json";
      const entry = {
        id: "GHSA-aaaa-aaaa-aaaa",
        package: "tar",
        reason: "r",
        expires: "2027-01-31",
      };
      const known = { id: entry.id, paths: [npms] };
      const judged = (
        found: { id: string; paths: string[] }[],
        today = "2027-01-31",
        exception: Record<string, string> = { ...entry, path: npms },
      ) => scan(found, [exception], today);

      expect(judged([known])).toBe("clean");
      expect(judged([known], "2027-02-01")).toBe("found 1");
      const later = { id: "GHSA-bbbb-bbbb-bbbb", paths: [npms] };
      expect(judged([known, later])).toBe("found 1");
      expect(judged([known, { id: entry.id, paths: [apps] }])).toBe("found 1");
      expect(judged([{ id: entry.id, paths: [npms, apps] }])).toBe("found 1");
      expect(judged([{ id: entry.id, paths: [] }])).toBe("found 1");
      // Without a path it is the package's, wherever it is.
      const anywhere = [known, { id: entry.id, paths: [apps] }];
      expect(judged(anywhere, undefined, entry)).toBe("clean");
      expect(judged(anywhere, "2027-02-01", entry)).toBe("found 2");
    });

    test.each(["http-error", "wrong-primary", "wrong-fallback"])(
      "the scanner pins both download routes for %s",
      (mode) => {
        const directory = mkdtempSync(join(tmpdir(), "scanner-route-"));
        try {
          for (const path of ["bin", "fixture", "work"])
            mkdirSync(join(directory, path));
          writeFileSync(
            join(directory, "fixture/grype"),
            "verified scanner archive",
          );
          const archive = join(directory, "archive.tgz");
          expect(
            Bun.spawnSync([
              "tar",
              "-czf",
              archive,
              "-C",
              join(directory, "fixture"),
              "grype",
            ]).exitCode,
          ).toBe(0);
          const pin = createHash("sha256")
            .update(readFileSync(archive))
            .digest("hex");
          writeFileSync(
            join(directory, "bin/curl"),
            `#!/usr/bin/env bash
printf '%s\n' "$*" >>"$FAKE/calls"
url="\${!#}"
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then out="$2"; shift 2; else shift; fi
done
if [[ "$url" == https://api.github.com/* ]] && [ "$FAKE_MODE" != wrong-fallback ]; then
  cp "$FAKE/archive.tgz" "$out"
elif [ "$FAKE_MODE" = http-error ]; then
  exit 22
else
  printf 'wrong bytes' >"$out"
fi
`,
            { mode: 0o755 },
          );
          if (!Bun.which("sha256sum"))
            writeFileSync(
              join(directory, "bin/sha256sum"),
              '#!/usr/bin/env bash\nexec shasum -a 256 "$@"\n',
              { mode: 0o755 },
            );
          const source = readFileSync(script, "utf8");
          const start = source.indexOf("if ! curl");
          const end = source.indexOf("# Grype refuses", start);
          expect(start).toBeGreaterThan(-1);
          expect(end).toBeGreaterThan(start);
          const run = Bun.spawnSync(
            ["bash", "-euo", "pipefail", "-c", source.slice(start, end)],
            {
              env: {
                ...process["env"],
                PATH: `${join(directory, "bin")}:${process["env"].PATH ?? ""}`,
                FAKE: directory,
                FAKE_MODE: mode,
                work: join(directory, "work"),
                GRYPE_VERSION: "0.119.0",
                GRYPE_ARCH: "amd64",
                GRYPE_ASSET: "570620608",
                GRYPE_SHA256: pin,
              },
            },
          );
          expect(run.exitCode === 0).toBe(mode !== "wrong-fallback");
          const dest = join(directory, "work/grype");
          if (mode === "wrong-fallback") expect(existsSync(dest)).toBe(false);
          else
            expect(readFileSync(dest, "utf8")).toBe("verified scanner archive");
          const calls = readFileSync(join(directory, "calls"), "utf8");
          expect(calls).toContain(
            "https://github.com/anchore/grype/releases/download/",
          );
          expect(calls).toContain(
            "https://api.github.com/repos/anchore/grype/releases/assets/570620608",
          );
          expect(calls).toContain("Accept: application/octet-stream");
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      },
    );
  });

  describe("image-sbom.sh", () => {
    const script = join(root, ".github/scripts/image-sbom.sh");
    const pinned = /SYFT_SHA256=([0-9a-f]{64})\n/;

    /** What the fake curl serves on one route. */
    type Served =
      /** The archive the copy's pin names. */
      | "pinned"
      /** A well-formed archive holding an executable `syft`, other bytes. */
      | "other"
      /** Bytes that are no archive at all. */
      | "garbage"
      /** A failed download. */
      | "fail";

    /**
     * Runs a copy of the script whose x86_64 pin names a fake Syft archive.
     * `github` and `api` are what the fake curl serves on the release URL and
     * on the asset API. `change` rewrites the copy's source, to run a script
     * with a step removed against the same inputs.
     */
    const runCopy = (
      github: Served,
      api: Served,
      change: (source: string) => string = (source) => source,
    ) => {
      const directory = mkdtempSync(join(tmpdir(), "image-sbom-"));
      for (const path of ["bin", "fixture", "other"])
        mkdirSync(join(directory, path));
      const fakeSyft = `#!/usr/bin/env bash
printf '%s\\n' "$*" >"$FAKE/syft-args"
printf '%s %s\\n' "$SYFT_FILE_METADATA_SELECTION" "$SYFT_RELATIONSHIPS_PACKAGE_FILE_OWNERSHIP" >"$FAKE/syft-settings"
for arg in "$@"; do case "$arg" in spdx-json=*) out="\${arg#spdx-json=}" ;; esac; done
printf '{"packages":[{},{}]}' >"$out"
`;
      writeFileSync(join(directory, "fixture/syft"), fakeSyft, { mode: 0o755 });
      writeFileSync(
        join(directory, "other/syft"),
        `${fakeSyft}# another build of the same tool\n`,
        { mode: 0o755 },
      );
      const pack = (from: string, to: string) =>
        expect(
          Bun.spawnSync([
            "tar",
            "-czf",
            join(directory, to),
            "-C",
            join(directory, from),
            "syft",
          ]).exitCode,
        ).toBe(0);
      pack("fixture", "archive.tgz");
      pack("other", "other.tgz");
      const hash = (name: string) =>
        createHash("sha256")
          .update(readFileSync(join(directory, name)))
          .digest("hex");
      const pin = hash("archive.tgz");
      expect(hash("other.tgz")).not.toBe(pin);
      const source = readFileSync(script, "utf8");
      expect(source).toMatch(pinned);
      const copy = join(directory, "image-sbom.sh");
      const changed = change(source);
      writeFileSync(copy, changed.replace(pinned, `SYFT_SHA256=${pin}\n`));
      writeFileSync(
        join(directory, "bin/uname"),
        "#!/usr/bin/env bash\necho x86_64\n",
        {
          mode: 0o755,
        },
      );
      writeFileSync(
        join(directory, "bin/curl"),
        `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$FAKE/calls"
for arg in "$@"; do url="$arg"; done
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then out="$2"; shift 2; else shift; fi
done
case "$url" in https://api.github.com/*) served="$FAKE_API" ;; *) served="$FAKE_GITHUB" ;; esac
case "$served" in
  pinned) cp "$FAKE/archive.tgz" "$out" ;;
  other) cp "$FAKE/other.tgz" "$out" ;;
  garbage) printf 'wrong bytes' >"$out" ;;
  *) exit 22 ;;
esac
`,
        { mode: 0o755 },
      );
      if (!Bun.which("sha256sum"))
        writeFileSync(
          join(directory, "bin/sha256sum"),
          '#!/usr/bin/env bash\nexec shasum -a 256 "$@"\n',
          { mode: 0o755 },
        );
      const run = Bun.spawnSync(
        [
          "bash",
          copy,
          "worker-amd64",
          "ghcr.io/x/werft-worker@sha256:abc",
          join(directory, "out"),
        ],
        {
          env: {
            ...process["env"],
            PATH: `${join(directory, "bin")}:${process["env"].PATH ?? ""}`,
            FAKE: directory,
            FAKE_GITHUB: github,
            FAKE_API: api,
          },
        },
      );
      return { directory, run };
    };

    const githubUrl =
      "https://github.com/anchore/syft/releases/download/v1.57.2/syft_1.57.2_linux_amd64.tar.gz";
    const apiUrl =
      "https://api.github.com/repos/anchore/syft/releases/assets/756262255";

    test("writes the image's package SBOM with the pinned Syft", () => {
      const { directory, run } = runCopy("pinned", "pinned");
      try {
        expect(run.exitCode).toBe(0);
        const out = join(directory, "out/worker-amd64.spdx.json");
        expect(readFileSync(out, "utf8")).toBe('{"packages":[{},{}]}');
        expect(readFileSync(join(directory, "syft-args"), "utf8")).toBe(
          `scan docker:ghcr.io/x/werft-worker@sha256:abc -o spdx-json=${out}\n`,
        );
        // Without the files each package owns: the size an attestation takes.
        expect(readFileSync(join(directory, "syft-settings"), "utf8")).toBe(
          "none false\n",
        );
        const calls = readFileSync(join(directory, "calls"), "utf8");
        expect(calls).toContain(githubUrl);
        expect(calls).not.toContain(apiUrl);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    // A well-formed archive with an executable `syft` extracts and runs; only
    // the pin tells it from the pinned one, so these cases are the pin check's.
    test("a well-formed archive of other bytes never runs, whichever route serves it", () => {
      const routes: [Served, Served][] = [
        ["other", "other"],
        ["fail", "other"],
        ["garbage", "other"],
      ];
      for (const [github, api] of routes) {
        const { directory, run } = runCopy(github, api);
        try {
          const label = `${github}/${api}`;
          expect([label, run.exitCode !== 0]).toEqual([label, true]);
          expect([label, existsSync(join(directory, "syft-args"))]).toEqual([
            label,
            false,
          ]);
          expect(existsSync(join(directory, "out"))).toBe(false);
          expect(readFileSync(join(directory, "calls"), "utf8")).toContain(
            apiUrl,
          );
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      }
    });

    test("the release URL serving other bytes falls back to the API, which is checked again", () => {
      const rejected = runCopy("other", "other");
      const accepted = runCopy("other", "pinned");
      try {
        expect(rejected.run.exitCode).not.toBe(0);
        expect(existsSync(join(rejected.directory, "syft-args"))).toBe(false);
        expect(accepted.run.exitCode).toBe(0);
        expect(existsSync(join(accepted.directory, "syft-args"))).toBe(true);
        for (const { directory } of [rejected, accepted])
          expect(readFileSync(join(directory, "calls"), "utf8")).toContain(
            apiUrl,
          );
      } finally {
        rmSync(rejected.directory, { recursive: true, force: true });
        rmSync(accepted.directory, { recursive: true, force: true });
      }
    });

    test("the same archive passes when its bytes are the pinned ones, on either route", () => {
      for (const [github, api] of [
        ["pinned", "fail"],
        ["fail", "pinned"],
      ] as [Served, Served][]) {
        const { directory, run } = runCopy(github, api);
        try {
          expect(run.exitCode).toBe(0);
          expect(existsSync(join(directory, "syft-args"))).toBe(true);
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      }
    });

    // The pin check on the final line is what the cases above exercise. A copy
    // without it runs the other archive, so they would go red on that edit.
    test("a copy without the final pin check runs the archive the cases above reject", () => {
      const finalCheck = "sha256sum -c - && tar -xzf syft.tar.gz syft)";
      const { directory, run } = runCopy("other", "other", (source) => {
        expect(source.split(finalCheck)).toHaveLength(2);
        return source.replace(
          finalCheck,
          "cat >/dev/null && tar -xzf syft.tar.gz syft)",
        );
      });
      try {
        expect(run.exitCode).toBe(0);
        expect(existsSync(join(directory, "syft-args"))).toBe(true);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    test("pins one Syft archive per runner architecture", () => {
      const source = readFileSync(script, "utf8");
      expect(source.match(/SYFT_SHA256=[0-9a-f]{64}\n/g)).toHaveLength(2);
      expect(source.match(/SYFT_ASSET=\d+\n/g)).toHaveLength(2);
    });
  });

  describe("image-sources.sh", () => {
    const shared = "https://snapshot.debian.org/package/acl/2.3.2-2/";
    const workerOnly = "https://snapshot.debian.org/package/gh/1/";
    const fakeBun = `#!/usr/bin/env bash
echo "$*" >"$FAKE/check"
printf '%b' "$FAKE_STDERR" >&2
exit "$FAKE_EXIT"
`;
    const lists = ["control-host", "worker", "egress-proxy"].flatMap((app) =>
      ["amd64", "arm64"].map((arch) => ({ app, arch })),
    );
    const run = (
      mode: string,
      exit: number,
      stderr = "",
      skip?: { app: string; arch: string },
    ) => {
      const directory = mkdtempSync(join(tmpdir(), "image-sources-"));
      mkdirSync(join(directory, "bin"));
      mkdirSync(join(directory, "lists"));
      writeFileSync(join(directory, "bin/bun"), fakeBun, { mode: 0o755 });
      for (const { app, arch } of lists) {
        if (skip?.app === app && skip.arch === arch) continue;
        writeFileSync(
          join(directory, "lists", `${app}-${arch}.md`),
          `| acl | 2.3.2-2 | acl |  | ${shared} |\n${
            app === "worker" && arch === "arm64"
              ? `| gh | 1 | gh |  | ${workerOnly} |\n`
              : ""
          }`,
        );
      }
      const result = Bun.spawnSync(
        [
          "bash",
          join(root, ".github/scripts/image-sources.sh"),
          "lists",
          "results",
          mode,
        ],
        {
          cwd: directory,
          env: {
            PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
            FAKE: directory,
            FAKE_EXIT: String(exit),
            FAKE_STDERR: stderr,
            GITHUB_STEP_SUMMARY: join(directory, "summary"),
          },
        },
      );
      const textOf = (path: string) =>
        existsSync(path) ? readFileSync(path, "utf8") : undefined;
      const listed = (app: string) => {
        const text = textOf(join(directory, "results", `${app}.json`));
        return text === undefined ? undefined : JSON.parse(text);
      };
      return {
        code: result.exitCode,
        out: `${result.stdout.toString()}${result.stderr.toString()}`,
        listed,
        summary: textOf(join(directory, "summary")),
        check: textOf(join(directory, "check")),
      };
    };
    const unreachable = `unreachable: ${shared}\nunreachable: ${workerOnly}\n`;

    test("every image's list goes to one check", () => {
      const { check } = run("main", 0);
      expect(check).toStartWith(
        "scripts/third-party-notices.ts --snapshot-check 600 lists/control-host-amd64.md lists/control-host-arm64.md ",
      );
      expect(check).toEndWith("lists/egress-proxy-arm64.md\n");
      expect(check?.split(" ").filter((word) => word.endsWith(".md")).length)
        // The last word ends in a newline.
        .toBe(5);
    });

    test("a main build goes out without answers, each image with its own", () => {
      const result = run("main", 3, unreachable);
      expect(result.code).toBe(0);
      expect(result.listed("worker")).toEqual([shared, workerOnly]);
      expect(result.listed("control-host")).toEqual([shared]);
      expect(result.summary).toContain("### worker: 2 sources unverified");
      expect(result.summary).toContain(`- ${workerOnly}`);
      expect(result.out).toContain("::warning::worker");
    });

    test("a clean check leaves an empty list per image, not none", () => {
      const result = run("main", 0);
      expect(result.code).toBe(0);
      for (const { app } of lists) expect(result.listed(app)).toEqual([]);
    });

    test("a main build stops on a denied source, also among unanswered ones", () => {
      const result = run(
        "main",
        1,
        `missing: ${shared}\nunreachable: ${workerOnly}\n`,
      );
      expect(result.code).toBe(1);
      expect(result.out).toContain("::error::");
      expect(result.listed("worker")).toBeUndefined();
    });

    test("only exit 3 is forgiven, and only on main", () => {
      for (const exit of [2, 124, 137]) {
        expect(run("main", exit, unreachable).code).toBe(1);
      }
      const refused = run("release", 3, unreachable);
      expect(refused.code).toBe(1);
      expect(refused.listed("worker")).toBeUndefined();
      const clean = run("release", 0);
      expect(clean.code).toBe(0);
      expect(clean.check).toContain("--snapshot-check 1800 ");
      expect(clean.listed("worker")).toEqual([]);
    });

    test("exit 3 with no list stops instead of recording none", () => {
      expect(run("main", 3).code).toBe(1);
    });

    test("a list that did not arrive stops before anything is asked", () => {
      const result = run("main", 0, "", { app: "worker", arch: "arm64" });
      expect(result.code).toBe(1);
      expect(result.out).toContain("no source list for worker on arm64");
      expect(result.check).toBeUndefined();
    });

    test("an unknown mode is refused", () => {
      expect(run("relaese", 0).code).toBe(2);
    });

    test("earlier attempts' held files are joined and passed on, and this attempt's goes out", () => {
      const directory = mkdtempSync(join(tmpdir(), "image-sources-prior-"));
      mkdirSync(join(directory, "bin"));
      mkdirSync(join(directory, "lists"));
      mkdirSync(join(directory, "prior/held-sources-sources-1"), {
        recursive: true,
      });
      mkdirSync(join(directory, "prior/held-sources-sources-2"));
      // Copies what it was handed as --prior and writes a held set of its own
      // before failing, as the real check does.
      writeFileSync(
        join(directory, "bin/bun"),
        `#!/usr/bin/env bash
echo "$*" >"$FAKE/check"
while [ $# -gt 0 ]; do
  case "$1" in
    --prior) cp "$2" "$FAKE/prior-seen"; shift ;;
    --held-out) echo "acl 2.3.2-2" >"$2"; shift ;;
  esac
  shift
done
printf '%b' "$FAKE_STDERR" >&2
exit 3
`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(directory, "prior/held-sources-sources-1/held.txt"),
        "acl 2.3.2-2\n",
      );
      writeFileSync(
        join(directory, "prior/held-sources-sources-2/held.txt"),
        "gh 1\n",
      );
      for (const { app, arch } of lists) {
        writeFileSync(
          join(directory, "lists", `${app}-${arch}.md`),
          `| acl | 2.3.2-2 | acl |  | ${shared} |\n`,
        );
      }
      const result = Bun.spawnSync(
        [
          "bash",
          join(root, ".github/scripts/image-sources.sh"),
          "lists",
          "results",
          "release",
          "prior",
          "held",
        ],
        {
          cwd: directory,
          env: {
            PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
            FAKE: directory,
            FAKE_EXIT: "3",
            FAKE_STDERR: unreachable,
          },
        },
      );
      // Strict as ever: the sources still unanswered stop a release.
      expect(result.exitCode).toBe(1);
      const check = readFileSync(join(directory, "check"), "utf8");
      expect(check).toContain("--snapshot-check 1800 --prior ");
      expect(check).toContain(`--held-out held/held.txt `);
      expect(
        readFileSync(join(directory, "prior-seen"), "utf8").split("\n").sort(),
      ).toEqual(["", "acl 2.3.2-2", "gh 1"]);
      // The failed check's own set is where the workflow uploads from.
      expect(readFileSync(join(directory, "held/held.txt"), "utf8")).toBe(
        "acl 2.3.2-2\n",
      );
    });

    test("with no earlier attempt the check gets no prior file", () => {
      const { check } = run("release", 0);
      expect(check).not.toContain("--prior");
      expect(check).not.toContain("--held-out");
    });
  });

  describe("image-index.sh", () => {
    const apps3 = ["control-host", "worker", "egress-proxy"];
    const imageOf = (app: string) => `ghcr.io/o/werft-${app}`;
    const child = (app: string, arch: string) => `sha256:${arch}-${app}`;
    const indexOf = (app: string) => `sha256:index-${app}`;

    // `create` logs its arguments; the index it writes names what it was given
    // unless FAKE_MANIFESTS says otherwise.
    const fakeDocker = `#!/usr/bin/env bash
set -euo pipefail
case "$3" in
  create)
    echo "\${*:4}" >>"$FAKE/creates"
    [ -z "\${FAKE_CREATE_FAILS:-}" ] || exit 1
    ;;
  inspect)
    case "$4" in
      --raw)
        app="$5"; app="\${app#*werft-}"; app="\${app%@*}"
        printf '%s' "\${FAKE_MANIFESTS:-[[\\"amd64\\",\\"sha256:amd64-$app\\"],[\\"arm64\\",\\"sha256:arm64-$app\\"]]}" |
          jq '{manifests: map({platform: {os: "linux", architecture: .[0]}, digest: .[1]})}'
        ;;
      *)
        [ -z "\${FAKE_INSPECT_WARNS:-}" ] || echo "$FAKE_INSPECT_WARNS" >&2
        if [ -n "\${FAKE_INSPECT_SAYS:-}" ]; then
          echo x >>"$FAKE/inspects"
          if [ "$(wc -l <"$FAKE/inspects")" -le "\${FAKE_INSPECT_FAILS:-0}" ]; then
            echo "$FAKE_INSPECT_SAYS" >&2; exit 1
          fi
        fi
        app="$4"; app="\${app#*werft-}"; app="\${app%:*}"
        printf '"sha256:index-%s"\\n' "$app"
        ;;
    esac
    ;;
  *) exit 64 ;;
esac
`;
    const run = (
      env: Record<string, string> = {},
      change?: (directory: string) => void,
    ) => {
      const directory = mkdtempSync(join(tmpdir(), "image-index-"));
      mkdirSync(join(directory, "bin"));
      mkdirSync(join(directory, "arches"));
      mkdirSync(join(directory, "unverified"));
      writeFileSync(join(directory, "bin/docker"), fakeDocker, { mode: 0o755 });
      for (const app of apps3) {
        for (const arch of ["amd64", "arm64"]) {
          writeFileSync(
            join(directory, "arches", `${app}-${arch}.json`),
            JSON.stringify({
              app,
              arch,
              image: imageOf(app),
              base: "bun",
              commit: "abc",
              ref: "refs/heads/main",
              promoted: false,
              digest: child(app, arch),
              imageId: `sha256:config-${arch}`,
              releasedAt: "2026-11-10T01:02:03Z",
              runtime: app === "worker" ? { engine: "claude" } : null,
            }),
          );
        }
        writeFileSync(
          join(directory, "unverified", `${app}.json`),
          app === "worker" ? '["https://snapshot/a/"]' : "[]",
        );
      }
      change?.(directory);
      const result = Bun.spawnSync(
        [
          "bash",
          join(root, ".github/scripts/image-index.sh"),
          join(directory, "arches"),
          join(directory, "unverified"),
          join(directory, "staged"),
        ],
        {
          env: {
            PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
            FAKE: directory,
            GITHUB_RUN_ID: "7",
            GITHUB_RUN_ATTEMPT: "1",
            ...env,
          },
        },
      );
      const stagedFile = (app: string) =>
        join(directory, "staged", `${app}.json`);
      const creates = join(directory, "creates");
      return {
        code: result.exitCode,
        out: `${result.stdout.toString()}${result.stderr.toString()}`,
        record: (app: string) =>
          JSON.parse(readFileSync(stagedFile(app), "utf8")),
        hasRecord: (app: string) => existsSync(stagedFile(app)),
        creates: existsSync(creates) ? readFileSync(creates, "utf8") : "",
        inspects: existsSync(join(directory, "inspects"))
          ? readFileSync(join(directory, "inspects"), "utf8").length / 2
          : 0,
      };
    };

    const tagNotFound =
      "ERROR: ghcr.io/o/werft-control-host:staging-7-1: not found";

    test("a staging tag the registry does not find yet is asked for again, and the index is not rebuilt", () => {
      const result = run({
        FAKE_INSPECT_SAYS: tagNotFound,
        FAKE_INSPECT_FAILS: "2",
        IMAGE_INDEX_RETRY_SECONDS: "0",
      });
      expect(result.code).toBe(0);
      expect(result.out).toContain("try 2 of 3");
      expect(result.creates.trim().split("\n")).toHaveLength(apps3.length);
      expect(result.record("control-host").digest).toBe(
        indexOf("control-host"),
      );
    });

    test("a staging tag the registry never finds is not staged", () => {
      const result = run({
        FAKE_INSPECT_SAYS: tagNotFound,
        FAKE_INSPECT_FAILS: "3",
        IMAGE_INDEX_RETRY_SECONDS: "0",
      });
      expect(result.code).toBe(1);
      expect(result.out).toContain("not found");
      expect(result.inspects).toBe(3);
      expect(result.hasRecord("control-host")).toBe(false);
    });

    test("a tag read that fails for another reason, not found or not, is not asked again", () => {
      const result = run({
        FAKE_INSPECT_SAYS: "ERROR: credentials file not found",
        FAKE_INSPECT_FAILS: "3",
        IMAGE_INDEX_RETRY_SECONDS: "0",
      });
      expect(result.code).toBe(1);
      expect(result.out).toContain("credentials file not found");
      expect(result.inspects).toBe(1);
    });

    // main Images run 49640585747 (2026-12-15), index-main, werft-worker.
    const httpReadSeekerNotFound =
      "ERROR: httpReadSeeker: failed open: content at https://ghcr.io/v2/jeongjaesoon/werft-worker/manifests/sha256:db0d8fc7aa3be25e1abd8d9e1f5fb2803a4aa0822dbae3ffdc3b2db6926f7e72 not found: not found";

    test("the httpReadSeeker not found answer buildx gives for a just-written tag is asked again", () => {
      const result = run({
        FAKE_INSPECT_SAYS: httpReadSeekerNotFound,
        FAKE_INSPECT_FAILS: "2",
        IMAGE_INDEX_RETRY_SECONDS: "0",
      });
      expect(result.code).toBe(0);
      expect(result.out).toContain("try 2 of 3");
      expect(result.creates.trim().split("\n")).toHaveLength(apps3.length);
    });

    test.each([
      [
        "an authentication failure",
        "ERROR: httpReadSeeker: failed open: unauthorized: authentication required",
      ],
      [
        "a denied read",
        "ERROR: httpReadSeeker: failed open: denied: permission_denied",
      ],
      [
        "a registry that is down",
        "ERROR: httpReadSeeker: failed open: 503 Service Unavailable",
      ],
      [
        "a not found that does not come from httpReadSeeker",
        "ERROR: failed to authorize: content at https://ghcr.io/v2/o/werft-worker/manifests/sha256:abc not found",
      ],
    ])("%s is not asked again", (_, says) => {
      const result = run({
        FAKE_INSPECT_SAYS: says,
        FAKE_INSPECT_FAILS: "3",
        IMAGE_INDEX_RETRY_SECONDS: "0",
      });
      expect(result.code).toBe(1);
      expect(result.out).toContain(says);
      expect(result.inspects).toBe(1);
    });

    test("what a tag read that is asked again wrote to stderr is kept", () => {
      const result = run({
        FAKE_INSPECT_SAYS: `WARNING: mirror is slow\n${tagNotFound}`,
        FAKE_INSPECT_FAILS: "1",
        IMAGE_INDEX_RETRY_SECONDS: "0",
      });
      expect(result.code).toBe(0);
      expect(result.out).toContain("mirror is slow");
    });

    test("what a tag read that succeeds wrote to stderr is kept", () => {
      const result = run({ FAKE_INSPECT_WARNS: "WARNING: token expires soon" });
      expect(result.code).toBe(0);
      expect(result.out).toContain("token expires soon");
      expect(result.record("worker").digest).toBe(indexOf("worker"));
    });

    test("arches built as different versions are not joined", () => {
      const result = run({}, (directory) => {
        const file = join(directory, "arches", "control-host-arm64.json");
        const record = JSON.parse(readFileSync(file, "utf8"));
        writeFileSync(file, JSON.stringify({ ...record, version: "v0.6.1" }));
      });
      expect(result.code).toBe(1);
      expect(result.out).toContain("amd64 and arm64 differ in version");
      expect(result.creates).toBe("");
    });

    test("each image gets one index on its staging tag, amd64 first", () => {
      const result = run();
      expect(result.code).toBe(0);
      for (const app of apps3) {
        expect(result.creates).toContain(
          `-t ${imageOf(app)}:staging-7-1 ${imageOf(app)}@${child(app, "amd64")} ${imageOf(app)}@${child(app, "arm64")}\n`,
        );
      }
    });

    test("the record promote reads names the index and keeps each arch", () => {
      const record = run().record("worker");
      expect(record).toEqual({
        app: "worker",
        image: imageOf("worker"),
        base: "bun",
        commit: "abc",
        ref: "refs/heads/main",
        promoted: false,
        digest: indexOf("worker"),
        releasedAt: "2026-11-10T01:02:03Z",
        runtime: { engine: "claude" },
        platforms: {
          amd64: {
            digest: child("worker", "amd64"),
            imageId: "sha256:config-amd64",
          },
          arm64: {
            digest: child("worker", "arm64"),
            imageId: "sha256:config-arm64",
          },
        },
        unverifiedSources: ["https://snapshot/a/"],
      });
    });

    test.each([
      ["a digest that is not the smoked one", '[["amd64","sha256:other"]]'],
      [
        "a third platform",
        '[["amd64","sha256:amd64-control-host"],["arm64","sha256:arm64-control-host"],["riscv64","sha256:r"]]',
      ],
    ])("an index with %s is not staged", (_, manifests) => {
      const result = run({ FAKE_MANIFESTS: manifests });
      expect(result.code).toBe(1);
      expect(result.out).toContain("expected");
      expect(result.hasRecord("control-host")).toBe(false);
    });

    test.each([
      ["runtime", { runtime: { engine: "other" } }],
      ["releasedAt", { releasedAt: "2026-11-10T01:02:04Z" }],
    ])("two arches of different %s are not joined", (field, change) => {
      const result = run({}, (directory) => {
        const path = join(directory, "arches/worker-arm64.json");
        const record = JSON.parse(readFileSync(path, "utf8"));
        writeFileSync(path, JSON.stringify({ ...record, ...change }));
      });
      expect(result.code).toBe(1);
      expect(result.out).toContain(
        `worker: amd64 and arm64 differ in ${field}`,
      );
      expect(result.creates).not.toContain("werft-worker");
    });

    test("a missing arch or source list stops it", () => {
      const noArch = run({}, (directory) =>
        rmSync(join(directory, "arches/egress-proxy-arm64.json")),
      );
      expect(noArch.code).not.toBe(0);
      expect(noArch.creates).toBe("");
      const noList = run({}, (directory) =>
        rmSync(join(directory, "unverified/worker.json")),
      );
      expect(noList.code).toBe(1);
      expect(noList.out).toContain("worker.json is missing");
    });

    test("a failed create stages nothing", () => {
      const result = run({ FAKE_CREATE_FAILS: "1" });
      expect(result.code).toBe(1);
      expect(result.hasRecord("control-host")).toBe(false);
    });
  });

  describe("image-pull.sh", () => {
    const unknown = "Error response from daemon: manifest unknown";
    const ref = "ghcr.io/o/werft-control-host@sha256:abc";
    // Every pull is counted; the first FAKE_PULL_FAILS ones say FAKE_PULL_SAYS.
    const fakeDocker = `#!/usr/bin/env bash
echo "$*" >>"$FAKE/pulls"
echo "Digest: sha256:abc"
if [ "$(wc -l <"$FAKE/pulls")" -le "\${FAKE_PULL_FAILS:-0}" ]; then
  echo "$FAKE_PULL_SAYS" >&2; exit 1
fi
`;
    const run = (env: Record<string, string> = {}) => {
      const directory = mkdtempSync(join(tmpdir(), "image-pull-"));
      mkdirSync(join(directory, "bin"));
      writeFileSync(join(directory, "bin/docker"), fakeDocker, { mode: 0o755 });
      const result = Bun.spawnSync(
        ["bash", join(root, ".github/scripts/image-pull.sh"), ref],
        {
          env: {
            PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
            FAKE: directory,
            IMAGE_PULL_WAITS: "0 0 0 0",
            ...env,
          },
        },
      );
      const pulls = join(directory, "pulls");
      return {
        code: result.exitCode,
        out: `${result.stdout.toString()}${result.stderr.toString()}`,
        pulls: existsSync(pulls)
          ? readFileSync(pulls, "utf8").trim().split("\n")
          : [],
      };
    };

    test("a pull that works runs once", () => {
      const result = run();
      expect(result.code).toBe(0);
      expect(result.pulls).toEqual([`pull ${ref}`]);
      expect(result.out).not.toContain("::warning::");
    });

    test("manifest unknown is pulled again until the registry has it", () => {
      const result = run({ FAKE_PULL_SAYS: unknown, FAKE_PULL_FAILS: "4" });
      expect(result.code).toBe(0);
      expect(result.pulls).toHaveLength(5);
      expect(result.out.match(/::warning::/g)).toHaveLength(4);
      expect(result.out).toContain("try 4 of 5");
    });

    test.each([
      [
        "the version check",
        'Error response from daemon: Get "https://ghcr.io/v2/": EOF',
      ],
      [
        "the manifest request",
        'Error response from daemon: Get "https://ghcr.io/v2/o/werft-control-host/manifests/sha256:abc": EOF',
      ],
    ])("a connection ghcr drops on %s is pulled again", (_, says) => {
      const result = run({ FAKE_PULL_SAYS: says, FAKE_PULL_FAILS: "2" });
      expect(result.code).toBe(0);
      expect(result.pulls).toHaveLength(3);
      expect(result.out.match(/::warning::/g)).toHaveLength(2);
    });

    test("a fifth dropped connection fails with the pull's output", () => {
      const says = 'Error response from daemon: Get "https://ghcr.io/v2/": EOF';
      const result = run({ FAKE_PULL_SAYS: says, FAKE_PULL_FAILS: "9" });
      expect(result.code).toBe(1);
      expect(result.pulls).toHaveLength(5);
      expect(result.out).toContain(says);
    });

    test("a fifth manifest unknown fails with the pull's output", () => {
      const result = run({ FAKE_PULL_SAYS: unknown, FAKE_PULL_FAILS: "9" });
      expect(result.code).toBe(1);
      expect(result.pulls).toHaveLength(5);
      expect(result.out).toContain(unknown);
    });

    test.each([
      ["another daemon error", "Error response from daemon: denied"],
      [
        "manifest unknown on a line that is not the daemon's answer",
        "note: manifest unknown, said a log line",
      ],
      [
        "another manifest error",
        "Error response from daemon: manifest for x not found",
      ],
      ["a network error", "Error response from daemon: Get: request canceled"],
      [
        "a dropped connection to another registry",
        'Error response from daemon: Get "https://registry.example/v2/": EOF',
      ],
      [
        "a dropped connection that is not the whole answer",
        'Error response from daemon: Get "https://ghcr.io/v2/": EOF while reading',
      ],
    ])("%s is not pulled again", (_, says) => {
      const result = run({ FAKE_PULL_SAYS: says, FAKE_PULL_FAILS: "9" });
      expect(result.code).toBe(1);
      expect(result.pulls).toHaveLength(1);
      expect(result.out).toContain(says);
    });

    test("the default pauses add up to well under two minutes", () => {
      const waits = [5, 10, 20, 40];
      expect(waits.reduce((a, b) => a + b)).toBeLessThan(120);
      expect(read(".github/scripts/image-pull.sh")).toContain(
        "IMAGE_PULL_WAITS:-5 10 20 40",
      );
    });
  });

  describe("image-promote.sh", () => {
    // In the order the registry's file names sort: "-" comes before "_" and ".".
    const apps3 = ["control-host", "egress-proxy", "worker"];
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const digest = (app: string, build = "a") => `sha256:${build}-${app}`;
    const imageOf = (app: string) => `ghcr.io/o/werft-${app}`;

    // A registry of one file per tag. `create` logs its arguments, and fails
    // for the image FAKE_CREATE_FAILS names.
    const fakeDocker = `#!/usr/bin/env bash
set -euo pipefail
file() { printf '%s/tags/%s' "$FAKE" "$(printf '%s' "$1" | tr '/:' '__')"; }
case "$3" in
  inspect)
    if [ -n "\${FAKE_LOOKUP_FAILS:-}" ]; then echo "$FAKE_LOOKUP_FAILS" >&2; exit 1; fi
    if [ -f "$(file "$4")" ]; then printf '"%s"\\n' "$(cat "$(file "$4")")"; exit 0; fi
    echo "$4: not found" >&2
    exit 1
    ;;
  create)
    shift 3
    echo "$*" >>"$FAKE/creates"
    prefer="$1"; shift
    [ "$prefer" = --prefer-index=false ]
    targets=()
    while [ "$1" = -t ]; do targets+=("$2"); shift 2; done
    source_digest="\${1#*@}"
    if [ -n "\${FAKE_CREATE_FAILS:-}" ] && [[ "$1" == *"$FAKE_CREATE_FAILS"* ]]; then exit 1; fi
    for target in "\${targets[@]}"; do
      printf '%s' "\${FAKE_WRITES:-$source_digest}" >"$(file "$target")"
    done
    ;;
  *) exit 64 ;;
esac
`;

    const registry = () => {
      const directory = mkdtempSync(join(tmpdir(), "image-promote-"));
      mkdirSync(join(directory, "bin"));
      mkdirSync(join(directory, "tags"));
      mkdirSync(join(directory, "staged"));
      writeFileSync(join(directory, "bin/docker"), fakeDocker, { mode: 0o755 });
      for (const app of apps3)
        writeFileSync(
          join(directory, "staged", `${app}.json`),
          JSON.stringify({ app, image: imageOf(app), digest: digest(app) }),
        );
      const tagFile = (app: string, tag: string) =>
        join(directory, "tags", `${imageOf(app)}:${tag}`.replace(/[/:]/g, "_"));
      const promote = (env: Record<string, string> = {}, ...mode: string[]) => {
        const run = Bun.spawnSync(
          [
            "bash",
            join(root, ".github/scripts/image-promote.sh"),
            join(directory, "staged"),
            join(directory, "published"),
            ...mode,
          ],
          {
            env: {
              PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
              FAKE: directory,
              GITHUB_SHA: sha,
              GITHUB_REF: "refs/heads/main",
              GITHUB_REF_NAME: "main",
              ...env,
            },
          },
        );
        return {
          code: run.exitCode,
          out: `${run.stdout.toString()}${run.stderr.toString()}`,
        };
      };
      const tagged = () => readdirSync(join(directory, "tags")).sort();
      const published = () =>
        existsSync(join(directory, "published"))
          ? readdirSync(join(directory, "published")).sort()
          : [];
      const record = (app: string) =>
        JSON.parse(
          readFileSync(join(directory, "published", `${app}.json`), "utf8"),
        ) as { promoted: boolean; tags: string[]; digest: string };
      const creates = () => {
        const log = join(directory, "creates");
        return existsSync(log) ? readFileSync(log, "utf8") : "";
      };
      return { promote, tagFile, tagged, published, record, creates };
    };
    const main = `main-${sha.slice(0, 12)}`;

    test("a main run writes main-<12>, never a sha tag, and records the set", () => {
      const store = registry();
      expect(store.promote().code).toBe(0);
      expect(store.tagged()).toEqual(
        apps3.map((app) => `ghcr.io_o_werft-${app}_${main}`),
      );
      expect(store.published()).toEqual(apps3.map((app) => `${app}.json`));
      expect(store.record("worker")).toMatchObject({
        promoted: true,
        tags: [main],
        digest: digest("worker"),
      });
      expect(store.creates()).toContain("--prefer-index=false");
    });

    test("a v* run writes its version and sha tags, never main-<12>", () => {
      const store = registry();
      const run = store.promote({
        GITHUB_REF: "refs/tags/v1.2.3",
        GITHUB_REF_NAME: "v1.2.3",
      });
      expect(run.code).toBe(0);
      expect(store.record("worker").tags).toEqual([
        "v1.2.3",
        `sha-${sha.slice(0, 12)}`,
      ]);
      expect(store.tagged().filter((tag) => tag.includes("main-"))).toEqual([]);
    });

    test("a main run that releases promotes under the release tag, and main's own ref still writes nothing else", () => {
      const store = registry();
      const run = store.promote({ RELEASE_REF: "refs/tags/v1.2.3" });
      expect(run.code).toBe(0);
      expect(store.record("worker").tags).toEqual([
        "v1.2.3",
        `sha-${sha.slice(0, 12)}`,
      ]);
      expect(store.tagged().filter((tag) => tag.includes("main-"))).toEqual([]);
      const other = registry();
      const refused = other.promote({ RELEASE_REF: "refs/heads/feature" });
      expect(refused.code).toBe(1);
      expect(other.creates()).toBe("");
    });

    test("a check writes no tag, and records what the promotion then records", () => {
      const store = registry();
      const env = { RELEASE_REF: "refs/tags/v1.2.3" };
      expect(store.promote(env, "check").code).toBe(0);
      expect(store.creates()).toBe("");
      const checked = apps3.map(store.record);
      expect(store.promote(env).code).toBe(0);
      expect(store.creates()).not.toBe("");
      expect(apps3.map(store.record)).toEqual(checked);
    });

    test("a check refuses a version whose image tag names another build", () => {
      const store = registry();
      writeFileSync(
        store.tagFile("worker", "v1.2.3"),
        digest("worker", "older"),
      );
      const run = store.promote({ RELEASE_REF: "refs/tags/v1.2.3" }, "check");
      expect(run.code).toBe(1);
      expect(run.out).toContain("refusing to move it");
      expect(store.published()).toEqual([]);
    });

    test("a mode it does not know writes nothing", () => {
      const store = registry();
      expect(store.promote({}, "chek").code).toBe(2);
      expect(store.creates()).toBe("");
    });

    test("any other ref writes nothing", () => {
      const store = registry();
      const run = store.promote({
        GITHUB_REF: "refs/heads/feature",
        GITHUB_REF_NAME: "feature",
      });
      expect(run.code).toBe(1);
      expect(run.out).toContain("nothing is promoted");
      expect(store.creates()).toBe("");
    });

    test("a tag on another digest stops the promotion before any write", () => {
      const store = registry();
      writeFileSync(store.tagFile("worker", main), digest("worker", "older"));
      const run = store.promote();
      expect(run.code).toBe(1);
      expect(run.out).toContain("refusing to move it");
      expect(store.creates()).toBe("");
      expect(store.published()).toEqual([]);
      expect(readFileSync(store.tagFile("worker", main), "utf8")).toBe(
        digest("worker", "older"),
      );
    });

    test("a lookup that fails for another reason does not read as absent", () => {
      const store = registry();
      const run = store.promote({ FAKE_LOOKUP_FAILS: "500 upstream" });
      expect(run.code).toBe(1);
      expect(run.out).toContain("could not look up");
      expect(store.creates()).toBe("");
    });

    test("a half-promoted set completes on the same digests", () => {
      const store = registry();
      const first = store.promote({ FAKE_CREATE_FAILS: "werft-egress-proxy" });
      expect(first.code).toBe(1);
      expect(store.tagged()).toEqual([`ghcr.io_o_werft-control-host_${main}`]);
      expect(store.published()).toEqual([]);
      expect(store.promote().code).toBe(0);
      expect(store.tagged().length).toBe(3);
      expect(store.published().length).toBe(3);
    });

    test("a tag that reads back wrong is not published", () => {
      const store = registry();
      const run = store.promote({ FAKE_WRITES: "sha256:wrapped-index" });
      expect(run.code).toBe(1);
      expect(run.out).toContain("after promotion");
      expect(store.published()).toEqual([]);
    });
  });

  test("the API is bound to loopback and authenticated in compose", () => {
    expect(compose).toContain(
      '- "127.0.0.1:$' + '{TEST_OPS_API_PORT:-3000}:3000"',
    );
    expect(compose).toContain("AUTH_MODE: $" + "{AUTH_MODE:-api-key}");
    // `up` runs migrate, so no service may take an ambient DATABASE_URL.
    for (const file of [
      CORE,
      LOCAL_LAYERS[1],
      TEST_OPS_LAYERS[1],
      ...Object.values(TEST_OPS_STORE_LAYERS),
    ])
      expect(read(file)).not.toMatch(/\$\{DATABASE_URL/);
  });
});

type ComposeService = {
  image?: string;
  build?: { dockerfile?: string };
  cgroup?: string;
  command?: string[];
  env_file?: string[];
  environment?: Record<string, string>;
  healthcheck?: { test?: string[] };
  labels?: Record<string, string>;
  pid?: string;
  ports?: (string | { host_ip?: string })[];
  restart?: string;
  stop_grace_period?: string;
  volumes?: string[];
  read_only?: boolean;
  cap_drop?: string[];
  security_opt?: string[];
  tmpfs?: string[];
  user?: string;
  mem_limit?: string;
  ulimits?: { nofile?: { soft?: number; hard?: number } };
};

const composeServices = (path: string) =>
  servicesOf(path) as Record<string, ComposeService>;
/** The local stack's services as infra/compose.yml merges them. */
const localStack = () => layeredServices<ComposeService>(LOCAL_LAYERS);

test("every source file a compose command runs from /app is in the repository", () => {
  const files = [
    ...new Bun.Glob("{infra,scripts,tests,deploy}/**/*compose*.yml").scanSync(
      root,
    ),
  ];
  const entries = files.flatMap((file) =>
    // A healthcheck's /app is its own image's, not always the repository.
    [
      ...read(file).matchAll(
        /^\s*(?:command|entrypoint):.*"\/app\/([^"]+\.(?:ts|mjs|js))"/gm,
      ),
    ].map(([, entry]) => entry as string),
  );
  expect(entries).toContain("packages/testkit/src/fakes/anthropic-main.ts");
  expect(entries.filter((entry) => !existsSync(join(root, entry)))).toEqual([]);
});

describe("the conversation runtime in compose", () => {
  type RuntimeService = ComposeService & {
    depends_on?: Record<string, { condition?: string }>;
    cap_drop?: string[];
    networks?: string[];
    profiles?: string[] | null;
    security_opt?: string[];
    tmpfs?: string[];
    user?: string;
  };
  const core = servicesOf(CORE) as Record<string, RuntimeService>;
  const runtime = core["conversation-runtime"];
  const layers = [...LOCAL_LAYERS, FAKE_MODEL];
  const on = layeredServices<RuntimeService>([...layers, CONVERSATION_RUNTIME]);

  test("is off unless the overlay is laid over the stack", () => {
    expect(runtime?.profiles).toEqual(["conversation-runtime"]);
    // The overlay resets the profile away.
    expect(on["conversation-runtime"]?.profiles).toEqual([]);
  });

  test("runs one container unless CONVERSATION_RUNTIME_REPLICAS asks for more", () => {
    const { deploy } = runtime as { deploy?: { replicas?: string } };
    expect(deploy?.replicas).toBe("$" + "{CONVERSATION_RUNTIME_REPLICAS:-1}");
  });

  test("the single-server env example has no runtime bearer line", () => {
    const example = readFileSync(
      join(root, "infra/test-ops.env.example"),
      "utf8",
    );
    // A boolean, so a failure does not print the file.
    expect(/^#? ?CONVERSATION_RUNTIME_TOKEN/m.test(example)).toBe(false);
  });

  test("runs the worker image on its conversation entry point, locked down, with no volume, port or key", () => {
    expect(runtime?.image).toBe(core.worker?.image);
    expect(runtime?.build).toBeUndefined();
    expect(runtime?.command).toEqual([
      "bun",
      "run",
      "apps/worker/src/conversation/main.ts",
    ]);
    expect(existsSync(join(root, "apps/worker/src/conversation/main.ts"))).toBe(
      true,
    );
    expect(runtime?.read_only).toBe(true);
    expect(runtime?.user).toBe("1000:1000");
    expect(runtime?.cap_drop).toEqual(["ALL"]);
    expect(runtime?.security_opt).toEqual(["no-new-privileges:true"]);
    // No workspace volume, no checkout, no Docker socket: tmpfs alone.
    expect(runtime?.volumes).toBeUndefined();
    expect(runtime?.tmpfs?.map((mount) => mount.split(":")[0])).toEqual([
      "/tmp",
      "/conversation",
      "/workspace",
    ]);
    // The image declares /workspace a volume (the session worker's mount
    // point): unmasked, Docker hands the runtime an anonymous writable one.
    expect(basePins.worker.source).toContain('VOLUME ["/workspace"]');
    expect(
      runtime?.tmpfs
        ?.find((mount) => mount.startsWith("/workspace:"))
        ?.split(":")[1]
        ?.split(","),
    ).toContain("ro");
    expect(runtime?.ports).toBeUndefined();
    // Where the API and the proxy are; no bearer, provider, repository,
    // database or master key in any layer.
    for (const service of [runtime, on["conversation-runtime"]]) {
      expect(Object.keys(service?.environment ?? {}).sort()).toEqual([
        "CONVERSATION_TOPICS_DIR",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "LOG_FORMAT",
        "LOG_LEVEL",
        "NODE_USE_ENV_PROXY",
        "NO_PROXY",
        "WORKER_EGRESS_CREDENTIAL_URL",
        "WORKER_GATEWAY_URL",
      ]);
      expect(service?.env_file).toBeUndefined();
    }
  });

  test("the enrolment socket's volume is mounted by the API and the runtime alone, and the runtime holds it read-only", () => {
    const volume = "conversation-runtime-enroll";
    const where = dirname(CONVERSATION_RUNTIME_ENROLL_SOCKET);
    const mounts: Record<string, string[]> = {};
    const files = ["compose.yaml"];
    for (const pattern of [
      "infra/*.yml",
      "tests/e2e/*.yml",
      "scripts/**/compose*.yml",
    ]) {
      files.push(...new Bun.Glob(pattern).scanSync({ cwd: root }));
    }
    for (const file of files) {
      for (const [name, service] of Object.entries(servicesOf(file))) {
        for (const mount of (service.volumes ?? []) as unknown[]) {
          const text =
            typeof mount === "string"
              ? mount
              : `${(mount as { source?: string }).source}:`;
          if (text.startsWith(`${volume}:`)) {
            mounts[name] = [...(mounts[name] ?? []), text];
          }
        }
      }
    }
    expect(Object.keys(mounts).sort()).toEqual(["api", "conversation-runtime"]);
    expect(mounts.api).toEqual([`${volume}:${where}`]);
    expect(mounts["conversation-runtime"]).toEqual([`${volume}:${where}:ro`]);
    // Owned by the uid the API and the runtime both run as, no one else's.
    const declared = (
      Bun.YAML.parse(read(CONVERSATION_RUNTIME)) as {
        volumes: Record<string, { driver_opts: Record<string, string> }>;
      }
    ).volumes[volume];
    expect(declared?.driver_opts).toEqual({
      type: "tmpfs",
      device: "tmpfs",
      o: "uid=1000,gid=1000,mode=0700",
    });
    // The API opens the socket before it answers ready.
    expect(on["conversation-runtime"]?.depends_on).toMatchObject({
      api: { condition: "service_healthy" },
    });
  });

  test("shares an internal network with the egress proxy alone, which is its only way out", () => {
    const networks = (
      Bun.YAML.parse(read(CORE)) as {
        networks: Record<string, { internal?: boolean } | null>;
      }
    ).networks;
    expect(networks["conversation-runtime"]).toEqual({ internal: true });
    expect(runtime?.networks).toEqual(["conversation-runtime"]);
    expect(runtime?.environment?.HTTP_PROXY).toBe(
      core.scheduler?.environment?.EXECUTION_EGRESS_PROXY_URL,
    );
    // Without the overlay the proxy is not on it, and no stack has the network.
    expect(core["egress-proxy"]?.networks).toBeUndefined();
    const members = Object.entries(on)
      .filter(([, service]) =>
        service.networks?.includes("conversation-runtime"),
      )
      .map(([name]) => name);
    expect(members.sort()).toEqual(["conversation-runtime", "egress-proxy"]);
    expect(on["egress-proxy"]?.networks).toEqual([
      "default",
      "conversation-runtime",
    ]);
  });
});

describe("the worker proxy address in compose", () => {
  // The api refuses a push that adds the address workers reach the proxy's
  // credential routes at, so it must read the scheduler's, not a copy.
  test("the api's is the scheduler's, set or not", () => {
    const services = servicesOf(CORE) as Record<
      string,
      { environment?: Record<string, unknown> }
    >;
    for (const name of [
      "EXECUTION_EGRESS_PROXY_URL",
      "EXECUTION_EGRESS_CREDENTIAL_PORT",
    ]) {
      const scheduler = services.scheduler?.environment?.[name];
      expect([name, scheduler]).toEqual([name, expect.any(String)]);
      expect([name, services.api?.environment?.[name]]).toEqual([
        name,
        scheduler,
      ]);
    }
  });
});

describe("compose publishes nothing beyond loopback and runs pinned images", () => {
  const services = localStack();
  const restore = composeServices("infra/compose.restore.yml");

  test.each([
    ["the local stack", services],
    ["compose.restore.yml", restore],
  ] as const)("every published port in %s is bound to 127.0.0.1", (_, file) => {
    const published = Object.entries(file).flatMap(([name, service]) =>
      (service.ports ?? []).map((port) => [name, port] as const),
    );
    expect(published.length).toBeGreaterThan(0);
    for (const [name, port] of published) {
      // `a:b` and a bare `b` bind every interface, as does a long-syntax
      // entry without host_ip.
      const bound =
        typeof port === "string"
          ? port.startsWith("127.0.0.1:")
          : port.host_ip === "127.0.0.1";
      expect({ name, port, bound }).toEqual({ name, port, bound: true });
    }
  });

  test("only what a host-side process uses is published", () => {
    const published = Object.fromEntries(
      Object.entries(services)
        .filter(([, service]) => service.ports?.length)
        .map(([name, service]) => [name, service.ports]),
    );
    expect(published).toEqual({
      postgres: ["127.0.0.1:$" + "{TEST_OPS_POSTGRES_PORT:-5432}:5432"],
      localstack: ["127.0.0.1:4566:4566"],
      "fake-git": ["127.0.0.1:3001:3000"],
      api: ["127.0.0.1:$" + "{TEST_OPS_API_PORT:-3000}:3000"],
    });
  });

  test("every image is built here or pinned by index digest", () => {
    const builtImages = new Set(
      Object.values(services)
        .filter((service) => service.build)
        .map((service) => service.image),
    );
    for (const [name, service] of Object.entries(services)) {
      if (service.build) {
        // Built images are released by digest through images.yml.
        const app = service.build.dockerfile?.match(
          /^apps\/([^/]+)\/Dockerfile$/,
        )?.[1];
        expect({ name, app }).toEqual({
          name,
          app: expect.stringMatching(/./),
        });
        expect(apps).toContain(app as (typeof apps)[number]);
        continue;
      }
      if (builtImages.has(service.image)) continue;
      expect({ name, image: service.image }).toEqual({
        name,
        image: expect.stringMatching(/^[^@\s]+@sha256:[0-9a-f]{64}$/),
      });
    }
  });

  test("compose runs Bun from the digest the Dockerfiles pin", () => {
    const bunImages = Object.values(services)
      .map((service) => service.image)
      .filter((image) => image?.startsWith("oven/bun:"));
    expect(bunImages.length).toBeGreaterThan(0);
    for (const image of bunImages)
      expect(image).toBe(basePins["control-host"].pin);
  });

  test("the egress proxy runs its released image, not a mounted source tree", () => {
    const proxy = services["egress-proxy"];
    expect(proxy?.build?.dockerfile).toBe("apps/egress-proxy/Dockerfile");
    expect(proxy?.image).toBe(
      "$" + "{EGRESS_PROXY_IMAGE:-werft-egress-proxy:dev}",
    );
    expect(proxy?.volumes).toBeUndefined();
  });

  // Read off the running containers too: tests/compose-scenes/confinement.scene.ts.
  test("every control-host role runs on a read-only root, with no capability and /tmp alone to write", () => {
    for (const [name, tmp] of Object.entries({
      migrate: "256m",
      api: "1536m",
      scheduler: "256m",
      reconciler: "256m",
      maintenance: "256m",
      slack: "256m",
    })) {
      const service = services[name];
      expect({
        name,
        read_only: service?.read_only,
        cap_drop: service?.cap_drop,
        security_opt: service?.security_opt,
        tmpfs: service?.tmpfs,
        // The scheduler alone is root: it holds the Docker socket.
        user: service?.user,
      }).toEqual({
        name,
        read_only: true,
        cap_drop: ["ALL"],
        security_opt: ["no-new-privileges:true"],
        tmpfs: [`/tmp:uid=1000,gid=1000,size=${tmp}`],
        user: name === "scheduler" ? "0:0" : undefined,
      });
    }
  });

  // /tmp is memory in Compose and 1 GiB in the chart, and a push is any size.
  test("the api holds what sessions push on the disk, in both installations", () => {
    expect(services.api?.volumes).toEqual(["push-scratch:/var/tmp"]);
    expect(services.api?.environment?.PUSH_SCRATCH_DIR).toBe("/var/tmp");
    const chart = read("deploy/helm/werft/templates/api.yaml");
    expect(chart).toMatch(/name: PUSH_SCRATCH_DIR\n +value: \/var\/tmp\n/);
    expect(chart).toMatch(/name: push-scratch\n +mountPath: \/var\/tmp\n/);
    // A Pod past the limit is evicted, so the api stops well short of it.
    const limit = /name: push-scratch\n +emptyDir:\n +sizeLimit: (\d+)Gi\n/;
    expect(Number(limit.exec(chart)?.[1]) * 1024 ** 3).toBe(
      2 * PUSH_SPACE_BYTES,
    );
  });

  test("the egress proxy is held to what a worker is, and its memory is bounded", () => {
    const proxy = services["egress-proxy"];
    expect(proxy?.read_only).toBe(true);
    expect(proxy?.cap_drop).toEqual(["ALL"]);
    expect(proxy?.security_opt).toEqual(["no-new-privileges:true"]);
    expect(proxy?.restart).toBe("unless-stopped");
    expect(proxy?.mem_limit).toBe("5120m");
    // The budget comment in compose is arithmetic over the rooms the proxy
    // solves from this memory; these defaults are the rooms when none is set.
    expect(bodyRoomsFor(5120, {})).toEqual({
      rooms: { stored: 512, called: 512, other: 128 },
      fits: true,
      connectionMib: 245,
    });
    // A quarter of these descriptors is more connections than the memory
    // holds, so the memory sets the count.
    expect(proxy?.ulimits).toEqual({
      nofile: { soft: 1_048_576, hard: 1_048_576 },
    });
    expect(DEFAULT_MAX_BODY_BYTES_IN_FLIGHT).toBe(512 * 1024 * 1024);
    expect(DEFAULT_OTHER_BODY_BYTES_IN_FLIGHT).toBe(128 * 1024 * 1024);
  });
});

type Rendered = {
  name: string;
  services: Record<
    string,
    {
      image?: string;
      build?: { dockerfile?: string };
      profiles?: string[];
      environment?: Record<string, string | null>;
      ports?: { host_ip?: string; published?: string; target: number }[];
      volumes?: { source?: string; target: string; read_only?: boolean }[];
      depends_on?: Record<string, unknown>;
      command?: string[];
    }
  >;
  volumes?: Record<string, unknown>;
};

/**
 * `docker compose config` of these files with nothing but the given
 * variables set. Rendering reads the files only; no daemon is involved.
 */
function render(
  files: readonly string[],
  variables: Record<string, string> = {},
  options: { noEnvResolution?: boolean } = {},
) {
  const { PATH = "", HOME = "" } = Bun.env;
  const result = Bun.spawnSync(
    [
      "docker",
      "compose",
      // Interpolation from defaults alone, not a checkout's env file. An
      // `include` reads its own from the included file's directory, so the
      // tests render the layers with -f rather than through one.
      "--env-file",
      "/dev/null",
      "--profile",
      "apps",
      ...files.flatMap((file) => ["-f", join(root, file)]),
      "config",
      ...(options.noEnvResolution ? ["--no-env-resolution"] : []),
      "--format",
      "json",
    ],
    { env: { PATH, HOME, ...variables } },
  );
  return {
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    model: (result.exitCode === 0
      ? JSON.parse(result.stdout.toString())
      : undefined) as Rendered | undefined,
  };
}

// one definition of the product services, and a layer per
// installation that adds to it and loosens nothing.
describe("compose layers", () => {
  const core = servicesOf(CORE);
  // What a stack runs of it: the conversation runtime stays behind its
  // profile until its overlay is laid over.
  const coreServices = Object.keys(core)
    .filter((name) => name !== "conversation-runtime")
    .sort();
  const LOCAL_DEPENDENCIES = ["localstack", "local-s3-init", "fake-messages"];
  const APP_IMAGES = {
    API_IMAGE: `registry.invalid/control-host@sha256:${"a".repeat(64)}`,
    WORKER_IMAGE: `registry.invalid/worker@sha256:${"b".repeat(64)}`,
    EGRESS_PROXY_IMAGE: `registry.invalid/egress-proxy@sha256:${"c".repeat(64)}`,
  };
  // The secrets whose core defaults serve the local stack only.
  const TEST_OPS_SECRETS = {
    POSTGRES_APP_PASSWORD: "q".repeat(32),
    POSTGRES_PASSWORD: "test-ops-postgres-placeholder",
    EGRESS_AUTHORIZER_TOKEN: "test-ops-authorizer-placeholder",
  };
  // The rest of what the env file must give: the API alone holds
  // the S3 key (on s3). The provider key is entered on the console.
  const API_KEYS = {
    AWS_ACCESS_KEY_ID: "test-ops-s3-key-id",
    AWS_SECRET_ACCESS_KEY: "test-ops-s3-key",
  };
  const TEST_OPS_SETTINGS = {
    ...API_KEYS,
    S3_BUCKET: "test-ops-bucket",
    EXECUTION_INSTALLATION_ID: "test-ops",
    PLATFORM_SETTINGS_DOCUMENT: "/etc/agent-platform/settings.json",
    PLATFORM_SECRET_KEY: "1".repeat(64),
    EXECUTION_WORKSPACE_QUOTA: "on",
  };
  const TEST_OPS_REQUIRED = {
    ...APP_IMAGES,
    ...TEST_OPS_SECRETS,
    ...TEST_OPS_SETTINGS,
  };
  // What only the s3 store's layer requires; LocalStack needs none of it.
  const S3_ONLY = ["S3_BUCKET", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"];
  // The reconciler copies a session fork's checkpoint with the bucket key.
  const holdsKey = (service: string, variable: string) =>
    service === "api" ||
    (["maintenance", "reconciler"].includes(service) &&
      variable.startsWith("AWS_"));
  const S3_LAYERS = [...TEST_OPS_LAYERS, TEST_OPS_STORE_LAYERS.s3];
  const LOCALSTACK_LAYERS = [
    ...TEST_OPS_LAYERS,
    TEST_OPS_STORE_LAYERS.localstack,
  ];

  test("the Datadog Agent is opt-in and reads its API key only from the server env file", () => {
    const overlay = composeServices(DATADOG_OVERLAY);
    const agent = overlay["datadog-agent"];
    expect(localStack()["datadog-agent"]).toBeUndefined();
    expect(agent).toBeDefined();
    expect(agent?.image).toBe("gcr.io/datadoghq/agent:7.83.3");
    expect(agent?.pid).toBe("host");
    expect(agent?.cgroup).toBe("host");
    expect(agent?.env_file).toEqual([
      `\${DATADOG_ENV_FILE:-/etc/werft/datadog.env}`,
    ]);
    expect(agent?.environment?.DD_API_KEY).toBeUndefined();
    expect(read(DATADOG_OVERLAY)).not.toContain("${DD_API_KEY");
    expect(agent?.volumes).toContain(
      "/var/run/docker.sock:/var/run/docker.sock:ro",
    );
  });

  test("the Datadog overlay adds unified service tags without entering either default layer", () => {
    expect(LOCAL_LAYERS).not.toContain(DATADOG_OVERLAY);
    expect(TEST_OPS_LAYERS).not.toContain(DATADOG_OVERLAY);
    const overlay = composeServices(DATADOG_OVERLAY);
    for (const [service, tagged] of [
      ["api", "werft-api"],
      ["scheduler", "werft-scheduler"],
      ["reconciler", "werft-reconciler"],
      ["egress-proxy", "werft-egress-proxy"],
      ["postgres", "postgres"],
    ] as const) {
      expect(overlay[service]?.labels).toEqual(
        expect.objectContaining({
          "com.datadoghq.tags.service": tagged,
          "com.datadoghq.tags.env": expect.stringContaining("${DD_ENV:"),
          "com.datadoghq.tags.version":
            expect.stringContaining("${DD_VERSION:"),
        }),
      );
    }
  });

  test(
    "the Datadog overlay renders on top of the local stack and leaves the base render unchanged",
    () => {
      const base = render(LOCAL_LAYERS);
      const monitored = render(
        [...LOCAL_LAYERS, DATADOG_OVERLAY],
        {
          DD_ENV: "alpha",
          DATADOG_ENV_FILE: "/dev/null",
          DD_VERSION: "test-sha",
        },
        { noEnvResolution: true },
      );
      expect({ exitCode: base.exitCode, stderr: base.stderr }).toEqual({
        exitCode: 0,
        stderr: "",
      });
      expect({
        exitCode: monitored.exitCode,
        stderr: monitored.stderr,
      }).toEqual({ exitCode: 0, stderr: "" });
      expect(base.model?.services["datadog-agent"]).toBeUndefined();
      expect(monitored.model?.services["datadog-agent"]).toBeDefined();
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test("the Datadog definitions are valid JSON and never tag a metric by session", () => {
    const definitionFiles = [
      "log-pipeline.json",
      "log-facets.json",
      "log-metrics.json",
      "monitors.json",
      "dashboard.json",
    ];
    const definitions = definitionFiles.map((name) =>
      JSON.parse(read(`infra/datadog/definitions/${name}`)),
    );
    expect(definitions).toHaveLength(definitionFiles.length);
    const metricDefinitions = definitions[2] as {
      requests: {
        data: {
          id: string;
          attributes: {
            compute: {
              aggregation_type: string;
              include_percentiles?: boolean;
            };
            filter: { query: string };
            group_by?: { path: string; tag_name?: string }[];
          };
        };
      }[];
    };
    for (const metric of metricDefinitions.requests) {
      for (const group of metric.data.attributes.group_by ?? []) {
        expect(group.path).not.toContain("session_id");
        expect(group.tag_name).not.toBe("session_id");
      }
    }
    expect(metricDefinitions.requests.map(({ data }) => data.id)).toEqual(
      expect.arrayContaining([
        "werft.checkpoint.capture.duration_ms",
        "werft.checkpoint.bundle_bytes",
        "werft.checkpoint.untracked_bytes",
        "werft.checkpoint.untracked_uploads",
        "werft.checkpoint.manifest_bytes",
        "werft.checkpoint.put_count",
        "werft.checkpoint.uploaded_bytes",
        "werft.checkpoint.reused_count",
        "werft.checkpoint.conflict_count",
        "werft.terminate.acceptance.duration_ms",
        "werft.session.create.duration_ms",
        "werft.control.effect.duration_ms",
      ]),
    );
    for (const id of [
      "werft.checkpoint.capture.duration_ms",
      "werft.terminate.acceptance.duration_ms",
      "werft.session.create.duration_ms",
      "werft.control.effect.duration_ms",
    ]) {
      expect(
        metricDefinitions.requests.find(({ data }) => data.id === id)?.data
          .attributes.compute,
      ).toMatchObject({
        aggregation_type: "distribution",
        include_percentiles: true,
      });
    }
    expect(
      metricDefinitions.requests.find(
        ({ data }) => data.id === "werft.terminate.acceptance.duration_ms",
      )?.data.attributes.filter.query,
    ).toContain("@event:api.request.completed");
    expect(
      metricDefinitions.requests.find(
        ({ data }) => data.id === "werft.control.effect.duration_ms",
      )?.data.attributes.group_by,
    ).toContainEqual({
      path: "@fields.operation",
      tag_name: "operation",
    });
    const facets = definitions[1] as {
      excluded_high_cardinality_attributes: string[];
    };
    expect(facets.excluded_high_cardinality_attributes).toContain(
      "@session_id",
    );
    const monitors = definitions[3] as {
      requests: { type: string; options: { thresholds?: unknown } }[];
    };
    expect(
      monitors.requests.find(({ type }) => type === "service check")?.options
        .thresholds,
    ).toBeDefined();
  });

  test("Datadog database checks are read-only SELECT queries", () => {
    const config = Bun.YAML.parse(
      read("infra/datadog/conf.d/postgres.d/conf.yaml"),
    ) as {
      instances: { custom_queries: { query: string }[] }[];
    };
    const queries = config.instances[0]?.custom_queries ?? [];
    expect(queries.length).toBeGreaterThanOrEqual(4);
    for (const { query } of queries) {
      expect(query.trim()).toMatch(/^SELECT\b/i);
      expect(query).not.toMatch(
        /\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE|GRANT|REVOKE)\b/i,
      );
      expect(query).not.toMatch(/\bsession_id\b/i);
    }
  });

  test("each Werft monitor reads a metric a definition makes, alerts at its own threshold, and the guide grants the tables the checks read and no other", () => {
    const checks = Bun.YAML.parse(
      read("infra/datadog/conf.d/postgres.d/conf.yaml"),
    ) as {
      instances: {
        custom_queries: {
          query: string;
          metric_prefix: string;
          columns: { name: string; type: string }[];
        }[];
      }[];
    };
    const queries = checks.instances[0]?.custom_queries ?? [];
    const defined = new Set([
      ...(
        JSON.parse(read("infra/datadog/definitions/log-metrics.json")) as {
          requests: { data: { id: string } }[];
        }
      ).requests.map(({ data }) => data.id),
      ...queries.flatMap(({ metric_prefix, columns }) =>
        columns
          .filter(({ type }) => type !== "tag")
          .map(({ name }) => `${metric_prefix}.${name}`),
      ),
    ]);
    const monitors = (
      JSON.parse(read("infra/datadog/definitions/monitors.json")) as {
        requests: {
          name: string;
          type: string;
          query: string;
          options: { thresholds?: { critical?: number } };
        }[];
      }
    ).requests.filter(({ type }) => type === "metric alert");
    for (const monitor of monitors) {
      const metric = /:(werft\.[a-z0-9_.]+)\{/.exec(monitor.query)?.[1];
      if (metric !== undefined) expect(defined, monitor.name).toContain(metric);
      expect(Number(/>\s*([0-9.]+)$/.exec(monitor.query)?.[1])).toBe(
        monitor.options.thresholds?.critical ?? Number.NaN,
      );
    }
    expect(
      monitors
        .map(({ query }) => /:(werft\.[a-z0-9_.]+)\{/.exec(query)?.[1])
        .filter((metric) =>
          [
            "werft.egress.denials_top_attempt_10m",
            "werft.egress.authorizer_refusals",
            "werft.tool.denials_10m",
          ].includes(metric ?? ""),
        ),
    ).toHaveLength(3);

    // A table, not EXTRACT(EPOCH FROM clock_timestamp() ...).
    const tables = queries.flatMap(({ query }) =>
      [...query.matchAll(/\bFROM\s+([a-z_]+)(?![a-z_(])/gi)].map(
        ([, table]) => table,
      ),
    );
    for (const page of ["", ".en", ".ja"]) {
      const grant = /GRANT SELECT ON TABLE ([^;]+) TO datadog;/.exec(
        read(
          `apps/docs/content/docs/run-server/self-hosting/observability${page}.mdx`,
        ),
      )?.[1];
      const granted = (grant ?? "").split(",").map((table) => table.trim());
      expect(granted.sort(), page).toEqual([...new Set(tables)].sort());
    }
  });

  // Labels stop at workspace and agent: an attempt or session id would make
  // a series per run and name who to look at, which the alert leaves to people.
  test("no Datadog check, log metric or monitor labels by attempt or session", () => {
    const perRun = /attempt|session/i;
    const checks = Bun.YAML.parse(
      read("infra/datadog/conf.d/postgres.d/conf.yaml"),
    ) as {
      instances: {
        custom_queries: {
          query: string;
          columns: { name: string; type: string }[];
        }[];
      }[];
    };
    for (const { query, columns } of checks.instances[0]?.custom_queries ??
      []) {
      for (const { name, type } of columns)
        if (type === "tag") expect(name).not.toMatch(perRun);
      // What the check reports: the select list before the outer FROM.
      let depth = 0;
      let end = query.length;
      for (let i = 0; i < query.length; i++) {
        if (query[i] === "(") depth++;
        else if (query[i] === ")") depth--;
        else if (depth === 0 && /^\sFROM\b/i.test(query.slice(i))) {
          end = i;
          break;
        }
      }
      expect(query.slice(0, end)).not.toMatch(/\b(?:attempt|session)_id\b/i);
    }
    const logMetrics = JSON.parse(
      read("infra/datadog/definitions/log-metrics.json"),
    ) as {
      requests: {
        data: {
          attributes: { group_by?: { path: string; tag_name: string }[] };
        };
      }[];
    };
    for (const { data } of logMetrics.requests)
      for (const { path, tag_name } of data.attributes.group_by ?? []) {
        expect(path).not.toMatch(perRun);
        expect(tag_name).not.toMatch(perRun);
      }
    const monitors = JSON.parse(
      read("infra/datadog/definitions/monitors.json"),
    ) as { requests: { query: string }[] };
    for (const { query } of monitors.requests)
      for (const [, braces, call] of query.matchAll(
        /\bby\s*\{([^}]*)\}|\.by\(([^)]*)\)/g,
      ))
        expect(braces ?? call ?? "", query).not.toMatch(perRun);
  });

  // What a layer may set on a service the core defines. Everything else —
  // users, capabilities, read-only roots, memory limits, mounts, ports,
  // networks, restart policies, allowlists — stays in the core. The exception
  // is the test-ops layer's restart policy for postgres and the API: only a
  // single-server
  // install must come back by itself after a host restart, and the core is
  // shared with the local and CI stacks, which must not.
  test.each([
    [
      LOCAL_LAYERS[1],
      [
        "build",
        "command",
        "env_file",
        "environment",
        "depends_on",
        "healthcheck",
        "volumes",
      ],
      [
        "AWS_ENDPOINT_URL",
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "PLATFORM_SECRET_KEY",
        "SETTINGS_DOCUMENT",
      ],
    ],
    [
      TEST_OPS_LAYERS[1],
      ["image", "environment", "volumes", "restart"],
      [
        "WORKER_IMAGE",
        "SETTINGS_DOCUMENT",
        ...Object.keys(TEST_OPS_SECRETS),
        ...Object.keys(TEST_OPS_SETTINGS).filter(
          (name) =>
            name !== "PLATFORM_SETTINGS_DOCUMENT" && !S3_ONLY.includes(name),
        ),
      ],
    ],
    [REAL_MODEL, ["environment"], ["SETTINGS_DOCUMENT"]],
    [FAKE_MODEL, ["environment", "depends_on"], ["SETTINGS_DOCUMENT"]],
    [TEST_OPS_STORE_LAYERS.s3, ["environment"], S3_ONLY],
    [
      TEST_OPS_STORE_LAYERS.localstack,
      ["environment", "depends_on"],
      [
        "AWS_ENDPOINT_URL",
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        // What makes this layer a test installation whose API gives up the
        // checkpoints an emptied LocalStack lost; the s3 layer sets neither.
        "INSTALLATION_PROFILE",
        "CHECKPOINT_OBJECTS_LOST",
      ],
    ],
  ] as const)(
    "%s only adds to the core's services",
    (layer, fields, variables) => {
      const touched = Object.entries(servicesOf(layer)).filter(
        ([name]) => name in core,
      );
      expect(touched.length).toBeGreaterThan(0);
      for (const [name, service] of touched) {
        for (const field of Object.keys(service))
          expect({
            name,
            field,
            allowed: (fields as readonly string[]).includes(field),
          }).toEqual({
            name,
            field,
            allowed: true,
          });
        for (const variable of Object.keys(service.environment ?? {})) {
          expect({
            name,
            variable,
            allowed: (variables as readonly string[]).includes(variable),
          }).toEqual({
            name,
            variable,
            allowed: true,
          });
        }
      }
    },
  );

  test.each([TEST_OPS_LAYERS[1], TEST_OPS_STORE_LAYERS.s3])(
    "%s requires values and sets none",
    (layer) => {
      for (const [name, service] of Object.entries(servicesOf(layer))) {
        const values = Object.entries(
          (service.environment ?? {}) as Record<string, string>,
        ).filter(([variable]) => variable !== "SETTINGS_DOCUMENT");
        if (typeof service.image === "string") values.push(["", service.image]);
        for (const [variable, value] of values)
          expect({ name, value }).toEqual({
            name,
            value: expect.stringMatching(
              new RegExp(`^\\$\\{${variable || "[A-Z_]+"}:\\?[^}]+\\}$`),
            ),
          });
        expect({ name, volumes: service.volumes }).toEqual({
          name,
          volumes:
            name === "migrate" && layer === TEST_OPS_LAYERS[1]
              ? [
                  expect.stringMatching(
                    /^\$\{PLATFORM_SETTINGS_DOCUMENT:\?[^}]+\}:\/settings\/installation\.json:ro$/,
                  ),
                ]
              : undefined,
        });
      }
    },
  );

  test("the core builds nothing and runs no local dependency", () => {
    for (const [name, service] of Object.entries(core))
      expect({ name, build: service.build }).toEqual({
        name,
        build: undefined,
      });
    for (const name of LOCAL_DEPENDENCIES) expect(core[name]).toBeUndefined();
    expect(read(CORE)).not.toMatch(
      /AWS_ENDPOINT_URL|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY/,
    );
    // A checkout's env file is the local stack's alone.
    expect(read(CORE)).not.toMatch(/^ +env_file:/m);
  });

  test(
    "compose.yml is the core with the local layer, and renders as the tests merge them",
    () => {
      const entry = Bun.YAML.parse(read("infra/compose.yml")) as {
        name?: string;
        include?: { path?: string[] }[];
        services?: unknown;
      };
      expect(entry).toEqual({
        name: "werft",
        include: [
          { path: LOCAL_LAYERS.map((path) => path.replace(/^infra\//, "")) },
        ],
      });
      const { exitCode, stderr, model } = render(LOCAL_LAYERS);
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      // Without their overlays, the fake Messages API and the conversation
      // runtime stay behind their profiles.
      const merged = Object.fromEntries(
        Object.entries(localStack()).filter(
          ([, service]) =>
            !service.profiles?.includes("fake-model") &&
            !service.profiles?.includes("conversation-runtime"),
        ),
      );
      const services = model?.services ?? {};
      expect(Object.keys(services).sort()).toEqual(Object.keys(merged).sort());
      /**
       * A value as compose resolves it with nothing set: its default, and
       * the name of the project compose runs it under, which the scheduler
       * reads its own project's containers by.
       */
      const resolved = (value: string) =>
        value
          .replace(/\$\{[A-Z0-9_]+:?-([^}]*)\}/g, "$1")
          .replaceAll("${COMPOSE_PROJECT_NAME}", model?.name ?? "");
      expect(services.scheduler?.environment).toMatchObject({
        INSTALLATION_INSPECTED_PROJECT: model?.name,
      });
      for (const [name, service] of Object.entries(services)) {
        const layered = merged[name];
        // Only the keys compose files set: a developer's ../.env adds more
        // through env_file, and never wins over these.
        const environment =
          layered?.environment &&
          Object.fromEntries(
            Object.keys(layered.environment).map((key) => [
              key,
              service.environment?.[key],
            ]),
          );
        expect({
          name,
          build: service.build?.dockerfile,
          image: service.image !== undefined,
          profiles: service.profiles,
          ports: service.ports?.map(
            (port) => `${port.host_ip}:${port.published}:${port.target}`,
          ),
          environment,
        }).toEqual({
          name,
          build: layered?.build?.dockerfile,
          image: layered?.image !== undefined,
          profiles: layered?.profiles,
          ports: layered?.ports?.map((port) => resolved(String(port))),
          environment:
            layered?.environment &&
            Object.fromEntries(
              // A variable passed through by name stays unset.
              Object.entries(layered.environment).map(([key, value]) => [
                key,
                value === null ? null : resolved(String(value)),
              ]),
            ),
        });
      }
      // Relative paths still resolve from infra/, as every overlay assumes.
      expect(
        services.migrate?.volumes?.find(
          (volume) => volume.target === "/settings",
        )?.source,
      ).toBe(join(root, "tests/fixtures/settings"));
      // The local S3 server and its encryption seed survive container
      // replacement, and so does the fake GitHub App's key.
      expect(Object.keys(model?.volumes ?? {}).sort()).toEqual([
        "audit-export-key",
        "fake-github-key",
        "local-s3-data",
        "postgres-data",
        "push-scratch",
      ]);
      expect(services.localstack?.volumes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: "local-s3-data", target: "/data" }),
        ]),
      );
      expect(services.api?.depends_on?.["local-s3-init"]?.condition).toBe(
        "service_completed_successfully",
      );
      // The backup helper reads the region from the object store container.
      expect(services.localstack?.environment?.AWS_DEFAULT_REGION).toBe(
        services.api?.environment?.AWS_REGION,
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test("api, slack and the scheduler read the same worker image runtimes, and only the scheduler the previous image", () => {
    const runtimes = {
      WORKER_IMAGE_RUNTIME:
        '{"engine":"claude","sdkVersion":"0.3.280","cliVersion":"2.1.280","profileDigestScheme":1}',
      WORKER_IMAGE_PREVIOUS_RUNTIME:
        '{"engine":"claude","sdkVersion":"0.3.270","cliVersion":"2.1.270","profileDigestScheme":1}',
    };
    const previous = `registry.invalid/worker@sha256:${"d".repeat(64)}`;
    const { exitCode, stderr, model } = render(LOCAL_LAYERS, {
      ...runtimes,
      WORKER_IMAGE_PREVIOUS: previous,
    });
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    for (const service of ["api", "slack", "scheduler"]) {
      const environment = model?.services[service]?.environment ?? {};
      expect([service, environment]).toEqual([
        service,
        expect.objectContaining(runtimes),
      ]);
      expect(environment.WORKER_IMAGE_PREVIOUS).toBe(
        service === "scheduler" ? previous : undefined,
      );
    }
    // Unset is empty, which every reader takes as not configured.
    const unset = render(LOCAL_LAYERS).model?.services.scheduler?.environment;
    expect(unset?.WORKER_IMAGE_RUNTIME).toBe("");
    expect(unset?.WORKER_IMAGE_PREVIOUS).toBe("");
  });

  test("the rendered services share the compose egress port set", () => {
    const { exitCode, stderr, model } = render(LOCAL_LAYERS);
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    const proxy = model?.services["egress-proxy"]?.environment;
    const api = model?.services.api?.environment;
    const scheduler = model?.services.scheduler?.environment;
    const workerProxyUrl = new URL(
      String(scheduler?.EXECUTION_EGRESS_PROXY_URL),
    );
    const proxyAuthorizerUrl = new URL(String(proxy?.EGRESS_AUTHORIZER_URL));

    expect({
      forward: proxy?.EGRESS_PROXY_PORT,
      workerProxy: workerProxyUrl.port,
      credential: proxy?.EGRESS_CREDENTIAL_PORT,
      workerCredential: scheduler?.EXECUTION_EGRESS_CREDENTIAL_PORT,
      authorizer: api?.EGRESS_AUTHORIZER_PORT,
      proxyAuthorizer: proxyAuthorizerUrl.port,
    }).toEqual({
      forward: "3128",
      workerProxy: "3128",
      credential: "3129",
      workerCredential: "3129",
      authorizer: "3100",
      proxyAuthorizer: "3100",
    });
  });

  test("the egress proxy is told the worker gateway the scheduler hands workers, by default and when it is set", () => {
    const rendered = render(LOCAL_LAYERS).model?.services;
    expect([
      rendered?.["egress-proxy"]?.environment?.WORKER_GATEWAY_URL,
      rendered?.scheduler?.environment?.WORKER_GATEWAY_URL,
    ]).toEqual(["http://api:3200", "http://api:3200"]);
    const moved = render(LOCAL_LAYERS, {
      WORKER_GATEWAY_URL: "http://host.docker.internal:3200",
    }).model?.services;
    expect([
      moved?.["egress-proxy"]?.environment?.WORKER_GATEWAY_URL,
      moved?.scheduler?.environment?.WORKER_GATEWAY_URL,
    ]).toEqual([
      "http://host.docker.internal:3200",
      "http://host.docker.internal:3200",
    ]);
  });

  // Workers send spans there through the proxy, which opens it without
  // asking: as the installation's own address no workspace row opens it.
  test("the egress proxy is told the telemetry ingest the api hands workers, set or not", () => {
    const ingestOf = (environment?: Record<string, string>) => {
      const services = render(LOCAL_LAYERS, environment).model?.services;
      return [
        services?.["egress-proxy"]?.environment?.TRACE_INGEST_URL,
        services?.api?.environment?.TRACE_INGEST_URL,
      ];
    };
    const same = (url: string) => [url, url];
    expect(ingestOf()).toEqual(same("http://api:4319"));
    expect(ingestOf({ TRACE_INGEST_URL: "http://ingest:4319" })).toEqual(
      same("http://ingest:4319"),
    );
  });

  test.each([
    ["s3", S3_LAYERS, Object.keys(TEST_OPS_REQUIRED)],
    [
      "localstack",
      LOCALSTACK_LAYERS,
      Object.keys(TEST_OPS_REQUIRED).filter((name) => !S3_ONLY.includes(name)),
    ],
  ] as const)(
    "the test-ops layers on %s refuse to render without their required values",
    (_store, layers, required) => {
      for (const variable of required) {
        const { exitCode, stderr } = render(layers, {
          ...TEST_OPS_REQUIRED,
          [variable]: "",
        });
        expect({ variable, exitCode: exitCode === 0 }).toEqual({
          variable,
          exitCode: false,
        });
        expect(stderr).toContain(`${variable} must`);
      }
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test.each([
    ["s3", S3_LAYERS],
    ["localstack", LOCALSTACK_LAYERS],
  ] as const)(
    "the test-ops layers on %s hand no service a model key, even from the shell",
    (_store, layers) => {
      const { exitCode, stderr, model } = render(layers, {
        ...TEST_OPS_REQUIRED,
        ANTHROPIC_API_KEY: "shell-model-key",
      });
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      for (const [name, service] of Object.entries(model?.services ?? {}))
        expect({
          name,
          key: service.environment?.ANTHROPIC_API_KEY,
        }).toEqual({ name, key: undefined });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "the test-ops layers on s3 run the core's services only, on the values they were given",
    () => {
      const { exitCode, stderr, model } = render(S3_LAYERS, TEST_OPS_REQUIRED);
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const services = model?.services ?? {};
      expect(Object.keys(services).sort()).toEqual(coreServices);
      const expected: Record<string, string> = {
        migrate: APP_IMAGES.API_IMAGE,
        api: APP_IMAGES.API_IMAGE,
        scheduler: APP_IMAGES.API_IMAGE,
        reconciler: APP_IMAGES.API_IMAGE,
        slack: APP_IMAGES.API_IMAGE,
        "egress-proxy": APP_IMAGES.EGRESS_PROXY_IMAGE,
        worker: APP_IMAGES.WORKER_IMAGE,
      };
      for (const [name, service] of Object.entries(services)) {
        expect({ name, build: service.build }).toEqual({
          name,
          build: undefined,
        });
        if (name in expected)
          expect({ name, image: service.image }).toEqual({
            name,
            image: expected[name],
          });
        // The superuser's password is migrate's alone; every app connects
        // as werft_app, with its own.
        const databaseUrl = service.environment?.DATABASE_URL;
        if (databaseUrl)
          expect({ name, databaseUrl }).toEqual({
            name,
            databaseUrl:
              name === "migrate"
                ? `postgresql://postgres:${TEST_OPS_SECRETS.POSTGRES_PASSWORD}@postgres:5432/sessions`
                : `postgresql://werft_app:${TEST_OPS_SECRETS.POSTGRES_APP_PASSWORD}@postgres:5432/sessions`,
          });
      }
      expect(services.migrate?.environment?.POSTGRES_APP_PASSWORD).toBe(
        TEST_OPS_SECRETS.POSTGRES_APP_PASSWORD,
      );
      expect(services.scheduler?.environment?.WORKER_IMAGE).toBe(
        APP_IMAGES.WORKER_IMAGE,
      );
      expect(services.postgres?.environment?.POSTGRES_PASSWORD).toBe(
        TEST_OPS_SECRETS.POSTGRES_PASSWORD,
      );
      for (const name of ["api", "egress-proxy"])
        expect(services[name]?.environment?.EGRESS_AUTHORIZER_TOKEN).toBe(
          TEST_OPS_SECRETS.EGRESS_AUTHORIZER_TOKEN,
        );
      // The keys reach the API and nothing else, but for the bucket key the
      // maintenance jobs hold and delete objects with and the reconciler
      // copies them with.
      for (const [name, service] of Object.entries(services))
        for (const [variable, value] of Object.entries(API_KEYS))
          expect({
            name,
            variable,
            value: service.environment?.[variable],
          }).toEqual({
            name,
            variable,
            value: holdsKey(name, variable) ? value : undefined,
          });
      expect(
        services.migrate?.volumes?.map(
          (volume) => `${volume.source}:${volume.target}`,
        ),
      ).toContain(
        `${TEST_OPS_SETTINGS.PLATFORM_SETTINGS_DOCUMENT}:/settings/installation.json`,
      );
      expect(services.api?.volumes?.map(({ source }) => source)).toEqual([
        "push-scratch",
      ]);
      expect(services.api?.environment?.AWS_ENDPOINT_URL).toBeUndefined();
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "no app of the local stack is handed the superuser either: each connects as werft_app, which migrate prepares right after it migrates",
    () => {
      const { exitCode, stderr, model } = render(LOCAL_LAYERS);
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const services = model?.services ?? {};
      const app = "postgresql://werft_app:dev-app@postgres:5432/sessions";
      expect(
        Object.fromEntries(
          Object.entries(services).flatMap(([name, service]) =>
            service.environment?.DATABASE_URL
              ? [[name, service.environment.DATABASE_URL]]
              : [],
          ),
        ),
      ).toEqual({
        migrate: "postgresql://postgres:dev@postgres:5432/sessions",
        api: app,
        scheduler: app,
        reconciler: app,
        maintenance: app,
        slack: app,
      });
      expect(services.migrate?.environment?.POSTGRES_APP_PASSWORD).toBe(
        "dev-app",
      );
      // The role and export key steps are files of the checkout, mounted over
      // the image's own: the control-host image of the release before has
      // none. The snapshot carry is checked before the schema migration.
      expect((services.migrate?.command ?? []).join("\n")).toMatch(
        /set -e\n\s*bun run apps\/control-host\/src\/wiring\/installation-config-carry\.ts --before-migrate\n\s*bun run --cwd packages\/db db:migrate\n\s*bun run packages\/db\/src\/app-role\.ts\n/,
      );
      for (const file of ["app-role.ts", "sessions/audit-export-key.ts"])
        expect(
          services.migrate?.volumes?.map((volume) => ({
            source: volume.source,
            target: volume.target,
            read_only: volume.read_only,
          })),
        ).toContainEqual({
          source: join(root, "packages/db/src", file),
          target: `/app/packages/db/src/${file}`,
          read_only: true,
        });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test.each([
    ["local", LOCAL_LAYERS],
    ["test-ops", TEST_OPS_LAYERS],
  ] as const)(
    "[보안] the audit export's key of the %s stack is in one volume, which migrate writes last and the reconciler alone reads",
    (_, layers) => {
      const services = layeredServices<{ command?: string[] }>([...layers]);
      // Compose adds the layers' volumes up; `layeredServices` does not.
      expect(
        layers.flatMap((layer) =>
          Object.entries(servicesOf(layer)).flatMap(([name, { volumes }]) =>
            ((volumes ?? []) as unknown[])
              .map(String)
              .filter((volume) => volume.includes("audit-export-key:/"))
              .map((volume) => [name, volume]),
          ),
        ),
      ).toEqual([
        ["migrate", "audit-export-key:/run/werft/audit-export"],
        ["reconciler", "audit-export-key:/run/werft/audit-export:ro"],
      ]);
      expect((services.migrate?.command ?? []).join("\n").trimEnd()).toEndWith(
        "bun run packages/db/src/sessions/audit-export-key.ts --create",
      );
    },
  );

  // The first owner comes from a setup link now; an env file left over from
  // before still names BOOTSTRAP_TOKEN, and nothing may carry it in.
  test(
    "no test-ops service is handed a BOOTSTRAP_TOKEN, even from an env file that sets one",
    () => {
      const { exitCode, stderr, model } = render(LOCALSTACK_LAYERS, {
        ...TEST_OPS_REQUIRED,
        BOOTSTRAP_TOKEN: "x".repeat(40),
      });
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      for (const [name, service] of Object.entries(model?.services ?? {}))
        expect({
          name,
          names: Object.keys(service.environment ?? {}).filter((variable) =>
            variable.startsWith("BOOTSTRAP_TOKEN"),
          ),
        }).toEqual({ name, names: [] });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "a command that names no mode imports no settings document",
    () => {
      const { exitCode, stderr, model } = render(["compose.yaml"], {});
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(model?.services?.migrate?.environment?.SETTINGS_DOCUMENT).toBe("");
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  // the files `scripts/local.sh up` and `tests/e2e/run.sh --real-model`
  // start with, each rendered with a key in the caller's environment.
  test.each([
    [["compose.yaml", REAL_MODEL]],
    [[...LOCAL_LAYERS, "tests/e2e/compose.yml", REAL_MODEL]],
  ])(
    "%p hands the key to no service, with the real-model settings and no session cost or turn time",
    (files) => {
      const probe = `key-probe-${crypto.randomUUID()}`;
      const { exitCode, stderr, model } = render(files, {
        ANTHROPIC_API_KEY: probe,
      });
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const services = model?.services ?? {};
      expect(services.migrate?.environment?.SETTINGS_DOCUMENT).toBe(
        "/settings/real-model.json",
      );
      expect(services["fake-messages"]).toBeUndefined();
      expect(services.secrets).toBeUndefined();
      // The seed step stores it on the `anthropic` connection, by stdin.
      for (const [name, service] of Object.entries(services))
        expect({
          name,
          key: JSON.stringify(service).includes(probe),
        }).toEqual({
          name,
          key: false,
        });
      // The console's, saved as the owner by the script that started the
      // stack: no service is handed it.
      for (const [name, cost] of [
        ["migrate", ""],
        ["api", undefined],
        ["scheduler", undefined],
      ] as const)
        expect({
          name,
          cost: services[name]?.environment?.SESSION_COST_LIMIT_USD,
        }).toEqual({ name, cost });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test.each([
    ["the local stack", [...LOCAL_LAYERS]],
    ["the fake-model stack", [...LOCAL_LAYERS, FAKE_MODEL]],
    ["the mock-slack stack", [...LOCAL_LAYERS, "infra/compose.mock-slack.yml"]],
    ["test-ops on s3", [...TEST_OPS_LAYERS, TEST_OPS_STORE_LAYERS.s3]],
  ])(
    "%s hands PLATFORM_SECRET_KEY to the api and the slack role alone",
    (_, files) => {
      const masterKey = randomBytes(32).toString("hex");
      const { exitCode, stderr, model } = render(files, {
        ...(files.includes(TEST_OPS_LAYERS[1]) ? TEST_OPS_REQUIRED : {}),
        PLATFORM_SECRET_KEY: masterKey,
      });
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const holders = Object.entries(model?.services ?? {})
        .filter(([, service]) => JSON.stringify(service).includes(masterKey))
        .map(([name]) => name)
        .sort();
      console.log(`${files.join(" + ")}: master key on ${holders.join(", ")}`);
      expect(holders).toEqual(["api", "slack"]);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  // A stack whose key is in PLATFORM_SECRET_KEY_FILE: a set but empty
  // variable keeps the local layer's key out, or the two would differ.
  test(
    "the local stack takes an empty PLATFORM_SECRET_KEY as no key",
    () => {
      const keyOf = (variables: Record<string, string>) => {
        // Not the checkout's .env, which the api's env_file would read.
        const { exitCode, stderr, model } = render(
          [...LOCAL_LAYERS],
          variables,
          { noEnvResolution: true },
        );
        expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        return ["api", "slack"].map(
          (name) =>
            (model?.services[name]?.environment?.PLATFORM_SECRET_KEY ?? "")
              .length,
        );
      };
      expect(keyOf({ PLATFORM_SECRET_KEY: "" })).toEqual([0, 0]);
      expect(keyOf({})).toEqual([64, 64]);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  // `scripts/local.sh dev`: the control host roles run the checkout's source
  // read-only under the restarter, and the stack without the overlay is the
  // same as before.
  test(
    "the dev overlay runs the control host roles on the mounted source and leaves the base render alone",
    () => {
      const base = render(["compose.yaml", FAKE_MODEL]);
      const dev = render(["compose.yaml", FAKE_MODEL, "infra/compose.dev.yml"]);
      expect({ exitCode: dev.exitCode, stderr: dev.stderr }).toEqual({
        exitCode: 0,
        stderr: "",
      });
      const services = dev.model?.services ?? {};
      const source = [
        { source: "apps/control-host", target: "/app/apps/control-host" },
        { source: "packages", target: "/app/packages" },
        { source: "scripts/dev", target: "/app/scripts/dev" },
      ];
      const mounted = (name: string) =>
        (services[name]?.volumes ?? [])
          .filter(({ source }) => source?.startsWith(`${root}/`))
          .map(({ source, target, read_only }) => ({
            source: source?.slice(root.length + 1),
            target,
            read_only,
          }));
      for (const role of ["api", "scheduler", "reconciler"]) {
        const command = services[role]?.command ?? [];
        expect({
          role,
          head: command.slice(0, 2),
          tail: command.slice(-4),
        }).toEqual({
          role,
          head: ["bun", "scripts/dev/hot-restart.ts"],
          tail: ["bun", "run", "apps/control-host/src/main.ts", role],
        });
        expect({ role, mounted: mounted(role) }).toEqual({
          role,
          mounted: expect.arrayContaining(
            source.map((mount) => ({ ...mount, read_only: true })),
          ),
        });
      }
      // What the layers already mount stays.
      expect(
        services.scheduler?.volumes?.map(({ target }) => target),
      ).toContain("/var/run/docker.sock");
      expect(Object.keys(services)).not.toContain("slack");
      expect(Object.keys(services)).not.toContain("maintenance");

      const baseServices = base.model?.services ?? {};
      expect(Object.keys(baseServices)).toEqual(
        expect.arrayContaining(["slack", "maintenance"]),
      );
      for (const [name, service] of Object.entries(baseServices))
        expect({
          name,
          source: (service.volumes ?? []).some(
            ({ target }) => target === "/app/apps/control-host",
          ),
        }).toEqual({ name, source: false });
      // The image's own CMD.
      expect(baseServices.api?.command ?? null).toBeNull();
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  // `scripts/local.sh up --fake-model` and the free runs: with no key the
  // migrate imports the fake settings and the API waits on the fake Messages
  // API, whose checkout mount resolves to the repository from either project
  // directory, and on the fake MCP server. Their placeholder keys are stored
  // through the console after the first owner exists.
  test.each([
    [["compose.yaml", FAKE_MODEL]],
    [[...LOCAL_LAYERS, FAKE_MODEL, "tests/e2e/compose.yml"]],
  ])(
    "%p runs the fake Messages API with the fake settings, and no key",
    (files) => {
      const probe = `key-probe-${crypto.randomUUID()}`;
      const { exitCode, stderr, model } = render(files, {
        ANTHROPIC_API_KEY: probe,
      });
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(JSON.stringify(model)).not.toContain(probe);
      const services = model?.services ?? {};
      expect(services.migrate?.environment?.SETTINGS_DOCUMENT).toBe(
        "/settings/fake-model.json",
      );
      expect(services.secrets).toBeUndefined();
      for (const name of ["fake-messages", "fake-mcp"])
        expect({ name, on: services.api?.depends_on?.[name] }).toMatchObject({
          name,
          on: { condition: "service_healthy" },
        });
      expect(
        services["fake-messages"]?.volumes?.map(
          (volume) => `${volume.source}:${volume.target}`,
        ),
      ).toEqual([`${root}:/app`]);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  // where scripts/local.sh reads the ports to check and the worker
  // label to delete, also under the CI quickstart job's COMPOSE_FILE.
  const PORTS = ["3000", "3001", "4566", "5432"];
  const FAKE_PORTS = PORTS;
  test.each([
    [LOCAL_LAYERS, {}, "local", PORTS],
    [
      LOCAL_LAYERS,
      { EXECUTION_INSTALLATION_ID: "ap434local" },
      "ap434local",
      PORTS,
    ],
    [[...LOCAL_LAYERS, FAKE_MODEL], {}, "local", FAKE_PORTS],
    [
      ["compose.yaml", "tests/e2e/compose.ci-mirror.yml", FAKE_MODEL],
      {},
      "local",
      FAKE_PORTS,
    ],
  ] as const)(
    "%p rendered with %j names installation %p and its loopback ports",
    (files, variables, id, ports) => {
      const { exitCode, stderr, model } = render(files, variables);
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const services = model?.services ?? {};
      expect(services.scheduler?.environment?.EXECUTION_INSTALLATION_ID).toBe(
        id,
      );
      const proxy = services["egress-proxy"] as
        | { labels?: Record<string, string> }
        | undefined;
      expect(proxy?.labels?.["werft.egress-proxy"]).toBe(id);
      const published = Object.values(services).flatMap(
        (service) => service.ports?.map((port) => port.published) ?? [],
      );
      expect([...new Set(published)].sort()).toEqual([...ports]);
      expect(
        services.api?.ports?.map(({ host_ip, target }) => ({
          host_ip,
          target,
        })),
      ).toEqual([{ host_ip: "127.0.0.1", target: 3000 }]);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "the test-ops layers keep the independent volatile LocalStack and nothing else",
    () => {
      const required = Object.fromEntries(
        Object.entries(TEST_OPS_REQUIRED).filter(
          ([name]) => !S3_ONLY.includes(name),
        ),
      );
      const { exitCode, stderr, model } = render(LOCALSTACK_LAYERS, required);
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const services = model?.services ?? {};
      expect(Object.keys(services).sort()).toEqual(
        [...coreServices, "localstack"].sort(),
      );
      expect(services.localstack?.image).toBe(
        "localstack/localstack:3@sha256:b279c01f4cfb8f985a482e4014cabc1e2697b9d7a6c8c8db2e40f4d9f93687c7",
      );
      expect(
        services.localstack?.ports?.map(
          (port) => `${port.host_ip}:${port.published}:${port.target}`,
        ),
      ).toEqual(["127.0.0.1:4566:4566"]);
      expect(services.api?.environment?.AWS_ENDPOINT_URL).toBe(
        "http://localstack:4566",
      );
      // The bucket infra/localstack/init creates.
      expect(services.api?.environment?.S3_BUCKET).toBe("claude-sessions");
      for (const name of ["api", "scheduler"])
        expect(Object.keys(services[name]?.depends_on ?? {})).toContain(
          "localstack",
        );
      // LocalStack's key signs for the API, the maintenance jobs and the
      // reconciler alone.
      for (const [name, service] of Object.entries(services)) {
        if (name === "localstack") continue;
        for (const variable of S3_ONLY.slice(1))
          expect({
            name,
            variable,
            set: service.environment?.[variable] !== undefined,
          }).toEqual({ name, variable, set: holdsKey(name, variable) });
      }
      expect(services.api?.volumes?.map(({ source }) => source)).toEqual([
        "push-scratch",
      ]);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test("every service the API waits on before it is ready starts without waiting for a ready API", () => {
    const services = core as Record<
      string,
      {
        environment?: Record<string, unknown>;
        depends_on?: Record<string, { condition?: string }>;
      }
    >;
    const names = String(
      services.api?.environment?.INSTALLATION_COMPONENT_HOSTS,
    )
      .split(",")
      // `?` marks one the API does not wait on.
      .filter((name) => !name.endsWith("?") && name !== "api");
    expect(names).toEqual(
      expect.arrayContaining(["scheduler", "reconciler", "slack"]),
    );
    for (const name of names) {
      const condition = services[name]?.depends_on?.api?.condition;
      expect([name, condition]).not.toEqual([name, "service_healthy"]);
    }
  });

  test("the slack role still renders alone in its profile", () => {
    // Compose refuses a required dependency on a service of another profile.
    expect(core.slack).toMatchObject({
      depends_on: { api: { condition: "service_started", required: false } },
    });
  });
});

describe("worker compatibility runs before a release, not on every pull request", () => {
  type Workflow = {
    on: Record<string, { paths?: string[]; inputs?: Record<string, unknown> }>;
    jobs: Record<
      string,
      { uses?: string; if?: string; with?: Record<string, string> }
    >;
  };
  const parse = (file: string) =>
    Bun.YAML.parse(readFileSync(join(root, file), "utf8")) as Workflow;
  const compat = parse(".github/workflows/worker-compat.yml");
  const images = parse(".github/workflows/images.yml");

  test("a release calls it with the release being made", () => {
    expect(Object.keys(compat.on.workflow_call?.inputs ?? {})).toEqual([
      "release_tag",
    ]);
    const callers = Object.entries(images.jobs).filter(
      ([, job]) => job.uses === "./.github/workflows/worker-compat.yml",
    );
    expect(callers.map(([name]) => name)).toEqual(["worker-compat-release"]);
    expect(images.jobs["worker-compat-release"]?.with?.release_tag).toBe(
      "${{ needs.release-detect.outputs.tag }}",
    );
  });
});
