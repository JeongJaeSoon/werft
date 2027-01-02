import {
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { workerScratch } from "./workspace.ts";
import { openDirectories } from "./workspace-tree.ts";

/**
 * Where the package managers look for their user configuration under the
 * engine's HOME. Only these are written: a repository's own files are the
 * session's work, and changing them would show up in its diff.
 */
export const PACKAGE_MANAGER_FILES = {
  npm: ".npmrc",
  yarn: ".yarnrc.yml",
  bundler: ".bundle/config",
  go: ".config/go/env",
  pip: ".config/pip/pip.conf",
  cargo: ".cargo/config.toml",
  maven: ".m2/settings.xml",
  mavenrc: ".mavenrc",
  gradle: ".gradle/init.d/werft.gradle",
} as const;

const UV_FILE = ".config/uv/uv.toml";

/**
 * Where the package managers put what they download, install for the user
 * and compile, under the engine's HOME.
 */
export const PACKAGE_DIRECTORIES = [
  ".cache",
  ".local",
  ".npm",
  ".yarn",
  "go",
  ".cargo/bin",
  ".cargo/git",
  ".cargo/registry",
  ".m2/repository",
  ".m2/wrapper",
  ".gradle/caches",
  ".gradle/daemon",
  ".gradle/jdks",
  ".gradle/native",
  ".gradle/wrapper",
] as const;

/**
 * The session's `TMPDIR`: pip and Go run what they build there, and the Docker
 * backend's /tmp runs nothing.
 */
export const temporaryDirectory = (home: string) => join(home, ".cache/tmp");

/** GitHub Packages owners per registry, lowercase, as the claim names them. */
export type GitHubOwners = { npm: string[]; rubygems: string[] };

// Bundler's own spelling of a setting's name in its config file. It reads
// the name back lowercased, so a Gemfile source must name the owner in
// lowercase to meet its mirror.
function bundlerKey(setting: string): string {
  return `BUNDLE_${setting.replaceAll(".", "__").replaceAll("-", "___").toUpperCase()}`;
}

/**
 * Sends Maven Central to the packages route wherever a build names it, and
 * leaves every other repository as the build has it.
 */
const gradleInit = (route: string) => `def route = "${route}"
def central = ~'^https?://(repo\\\\.maven\\\\.apache\\\\.org|repo\\\\.apache\\\\.maven\\\\.org|repo1\\\\.maven\\\\.org|maven-central(-eu|-asia)?\\\\.storage(-download)?\\\\.googleapis\\\\.com)/maven2/?$'
def toRoute = { repositories ->
    repositories.withType(MavenArtifactRepository).configureEach { repo ->
        if (repo.url.toString() ==~ central) {
            repo.url = uri(route)
            repo.allowInsecureProtocol = true
        }
    }
}
beforeSettings { settings ->
    toRoute(settings.buildscript.repositories)
    toRoute(settings.pluginManagement.repositories)
    toRoute(settings.dependencyResolutionManagement.repositories)
}
beforeProject { project ->
    toRoute(project.buildscript.repositories)
    toRoute(project.repositories)
}
`;

/**
 * The user-level configuration that points the package managers at the
 * worker's relay (credential-relay.ts) for the egress proxy's packages route,
 * keyed by the file under HOME. The relay adds the attempt's token, so no
 * file holds one. Go gets no `direct` fallback and its checksum database
 * through the route as well, so nothing leaves for a VCS host or
 * sum.golang.org on its own; `-mod=readonly` keeps a build from rewriting
 * go.mod to versions the lockfile does not name, and `-modcacherw` leaves the
 * modules it downloads removable (`releasePackageDirectories`).
 */
export function packageManagerFiles(
  relayOrigin: string,
  github: GitHubOwners = { npm: [], rubygems: [] },
  privateModules: readonly string[] = [],
): Record<keyof typeof PACKAGE_MANAGER_FILES, string> {
  const base = `${relayOrigin}/packages`;
  const npmGitHub =
    github.npm.length === 0
      ? []
      : [
          // npm resolves a tarball's location against the default registry,
          // so GitHub's `/download/@owner/...` reaches the npm route, where
          // the authorizer hands it to GitHub Packages.
          "replace-registry-host=always",
          ...github.npm.map(
            (owner) => `@${owner}:registry=${base}/github-npm/`,
          ),
        ];
  return {
    // Else npm asks for its own newest version beside any command, and breaks
    // the answer off as the command ends: a package nobody asked for would be
    // told as one that could not be checked.
    npm: [
      `registry=${base}/npm/`,
      "update-notifier=false",
      ...npmGitHub,
      "",
    ].join("\n"),
    bundler: [
      "---",
      `BUNDLE_MIRROR__HTTPS://RUBYGEMS__ORG/: "${base}/rubygems"`,
      ...github.rubygems.map(
        (owner) =>
          `${bundlerKey(`mirror.https://rubygems.pkg.github.com/${owner}/`)}: "${base}/github-rubygems/${owner}"`,
      ),
      "",
    ].join("\n"),
    go: [
      `GOPROXY=${base}/go`,
      `GOSUMDB=sum.golang.org ${base}/gosum`,
      "GOFLAGS=-mod=readonly -modcacherw",
      // The session's own repositories, through the repository route with
      // git (repository-routes.ts); GOPRIVATE also keeps them off the
      // checksum database.
      ...(privateModules.length === 0
        ? []
        : [`GOPRIVATE=${privateModules.join(",")}`]),
      "",
    ].join("\n"),
    // pip trusts a loopback http index without being told to. Debian's pip
    // refuses to install beside the system's packages; the session's user
    // cannot write there, so an install outside a venv goes to `~/.local`.
    pip: [
      "[global]",
      `index-url = ${base}/pypi/simple/`,
      "break-system-packages = true",
      "",
    ].join("\n"),
    // Yarn 2 and later, which read no `.npmrc`.
    yarn: [
      `npmRegistryServer: "${base}/npm"`,
      "unsafeHttpWhitelist:",
      `  - "${new URL(relayOrigin).hostname}"`,
      "",
    ].join("\n"),
    cargo: [
      "[source.crates-io]",
      'replace-with = "werft"',
      "",
      "[source.werft]",
      `registry = "sparse+${base}/crates/"`,
      "",
    ].join("\n"),
    maven: `<settings>
  <mirrors>
    <mirror>
      <id>werft</id>
      <mirrorOf>central</mirrorOf>
      <url>${base}/maven/</url>
    </mirror>
  </mirrors>
</settings>
`,
    // Java takes its user's home from the password file, not from HOME.
    mavenrc: 'MAVEN_OPTS="$MAVEN_OPTS -Duser.home=$HOME"\n',
    gradle: gradleInit(`${base}/maven/`),
  };
}

/**
 * What only a variable tells: Gradle, a Java program too, where its
 * configuration is, and Maven's wrapper where to fetch Maven itself.
 */
export const packageManagerVariables = (home: string, relayOrigin: string) => ({
  GRADLE_USER_HOME: join(home, ".gradle"),
  MVNW_REPOURL: `${relayOrigin}/packages/maven`,
});

/** The first uv that can take a proxy for PyPI; an older one refuses the file. */
const UV_WITH_PROXY_INDEX = ">=0.13.13";

/** The version in the name of a uv distribution on PyPI; null for any other file. */
export function uvVersionOfFile(file: string): string | null {
  return (
    /^uv-(\d+\.\d+\.\d+)(?:-[^/]+\.whl|\.tar\.gz)$/.exec(file)?.[1] ?? null
  );
}

/**
 * uv's configuration, there only while the uv that last came into the
 * session, the image's or one downloaded since, can read it. With no uv yet
 * it is there: a newer one may come some other way than PyPI.
 */
export function uvConfiguration(home: string, installed: string | null) {
  let version = installed;
  let base: string | null = null;
  const apply = async () => {
    if (base === null) return;
    const path = join(home, UV_FILE);
    if (
      version !== null &&
      !Bun.semver.satisfies(version, UV_WITH_PROXY_INDEX)
    ) {
      await rm(path, { force: true });
      return;
    }
    await replaceFile(
      path,
      [
        'preview-features = ["proxy-index"]',
        "",
        "[[proxy-index]]",
        'name = "werft"',
        `url = "${base}/pypi/simple/"`,
        `artifact-base-url = "${base}/pypi-files/packages/"`,
        'proxy-for = "https://pypi.org/simple"',
        "",
      ].join("\n"),
    );
  };
  return {
    write(relayOrigin: string): Promise<void> {
      base = `${relayOrigin}/packages`;
      return apply();
    },
    /** Called with each file the session downloads from PyPI. */
    async downloaded(file: string): Promise<void> {
      const next = uvVersionOfFile(file);
      if (next === null) return;
      version = next;
      await apply();
    },
    /** The uv the session's commands now find; null for the one it came with. */
    async runs(next: string | null): Promise<void> {
      version = next ?? installed;
      await apply();
    },
  };
}

/** The version of the uv the session's commands find; null without one. */
export async function installedUv(path: string | undefined) {
  const uv = Bun.which("uv", { PATH: path ?? "" });
  if (uv === null) return null;
  const child = Bun.spawn([uv, "--version"], {
    env: {},
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 5_000,
  });
  const said = await new Response(child.stdout).text();
  return /^uv (\d+\.\d+\.\d+)/.exec(said)?.[1] ?? null;
}

/**
 * Moves `PACKAGE_DIRECTORIES` onto the workspace volume, as links into a
 * `workerScratch` directory: HOME is a small tmpfs paid for out of the
 * worker's memory, and on the Docker backend nothing in it may run. A capture
 * never takes them, and a reused volume starts without them. Called once the
 * workspace is in place, which clears its `.git` or makes it. Without a
 * `.git` to hold them HOME is left as it is, as is a directory already there.
 */
export async function placePackageDirectories(
  home: string,
  workspaceRoot: string,
): Promise<void> {
  try {
    const scratch = await workerScratch(workspaceRoot, "packages");
    for (const name of scratch === undefined ? [] : PACKAGE_DIRECTORIES) {
      const path = join(home, name);
      const found = await lstat(path).catch(() => null);
      if (found !== null && !found.isSymbolicLink()) continue;
      if (found !== null) await unlink(path);
      const place = join(scratch as string, name);
      await mkdir(place, { recursive: true });
      await mkdir(dirname(path), { recursive: true });
      await symlink(place, path);
    }
  } finally {
    // The session starts without the links too, and needs its TMPDIR.
    await mkdir(temporaryDirectory(home), { recursive: true });
  }
}

/**
 * Makes what `placePackageDirectories` left on the volume removable by a
 * plain `rm`, once the engine is gone: after a rollback the next worker may be
 * of a version that clears it with one, and a session can have replaced the
 * `GOFLAGS` above.
 */
export async function releasePackageDirectories(
  workspaceRoot: string,
): Promise<void> {
  const gitDirectory = join(workspaceRoot, ".git");
  const found = await lstat(gitDirectory).catch(() => null);
  if (found?.isDirectory() !== true) return;
  for (const entry of await readdir(gitDirectory)) {
    if (entry.startsWith("werft-packages-")) {
      await openDirectories(join(gitDirectory, entry));
    }
  }
}

/** Writes this claim's package manager configuration under HOME. */
export async function writePackageManagerConfig(
  home: string,
  relayOrigin: string,
  github?: GitHubOwners,
  privateModules: readonly string[] = [],
): Promise<void> {
  const contents = packageManagerFiles(relayOrigin, github, privateModules);
  for (const [manager, relative] of Object.entries(PACKAGE_MANAGER_FILES)) {
    await replaceFile(
      join(home, relative),
      contents[manager as keyof typeof PACKAGE_MANAGER_FILES],
    );
  }
}

async function replaceFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const staged = `${path}.${process.pid}.tmp`;
  await writeFile(staged, content, { mode: 0o600 });
  await rename(staged, path);
}
