import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readDocsPage } from "./docs-page.ts";
import pages from "./fixtures/self-hosting-pages.json";

const root = join(
  import.meta.dir,
  "../apps/docs/content/docs/run-server/self-hosting",
);

function blocks(path: string, languages: string) {
  const text = readDocsPage(join(root, `${path}.mdx`));
  return [
    ...text.matchAll(
      new RegExp(
        `^\x60\x60\x60(?:${languages})\\n([\\s\\S]*?)^\x60\x60\x60$`,
        "gm",
      ),
    ),
  ].map((match) => match[1] ?? "");
}

describe("self-hosting command fixtures", () => {
  test("shell examples parse after replacing reader placeholders", () => {
    let checked = 0;
    for (const page of pages) {
      for (const block of blocks(page.path, "bash|sh")) {
        const input = block.replace(/<[^>\n]+>/g, "fixture");
        const result = spawnSync("bash", ["-n"], { input, encoding: "utf8" });
        expect(`${page.path}: ${result.stderr}`).toBe(`${page.path}: `);
        expect(result.status).toBe(0);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(40);
  });

  test("JSON examples remain valid documents", () => {
    for (const page of pages) {
      for (const block of blocks(page.path, "json"))
        expect(() => JSON.parse(block)).not.toThrow();
    }
  });

  test("deployment builds keep the control host on the release target", () => {
    const block = blocks("build-images", "bash").find((block) =>
      block.includes("export API_IMAGE="),
    );
    expect(block).toBeDefined();
    const result = spawnSync("bash", [], {
      input: [
        'docker() { printf "%s\\n" "$*"; }',
        block?.replace(/<[^>\n]+>/g, "fixture"),
      ].join("\n"),
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "build -f apps/control-host/Dockerfile --target release",
    );
    expect(result.stdout).toContain("-t fixture/werft-control-host:rc .");
    expect(result.stdout).toContain(
      "compose -f infra/compose.yml --profile worker build worker egress-proxy",
    );
    expect(result.stdout).not.toMatch(/compose[^\n]*build[^\n]*\bapi\b/);
  });

  test("the published-chart kind trial needs no repository checkout", () => {
    for (const suffix of ["", ".en", ".ja"]) {
      const text = readFileSync(join(root, `try-locally${suffix}.mdx`), "utf8");
      const start = text.indexOf("### 2.");
      const end = text.indexOf("### 3.", start);
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      const section = text.slice(start, end);
      const commands = [
        ...section.matchAll(/^\x60\x60\x60bash\n([\s\S]*?)^\x60\x60\x60$/gm),
      ]
        .map((match) => match[1] ?? "")
        .join("\n");
      expect(commands).toContain("kind create cluster --name werft-try");
      for (const checkout of ["git clone", "deploy/", "infra/", "cd werft"])
        expect(commands).not.toContain(checkout);
      expect(section).toContain("(#3-chart-시험용-db와-object-store)");
    }
  });

  // A reader of a chart up to v0.4.0 saves these blocks instead of copying
  // the chart's examples/, so they must be those files.
  test("the chart trial's examples come from the published chart, and the fallback blocks are those files", () => {
    const examples = join(import.meta.dir, "../deploy/helm/werft/examples");
    const files = ["test-deps.yaml", "values-test.yaml"].map((name) =>
      readFileSync(join(examples, name), "utf8"),
    );
    for (const suffix of ["", ".en", ".ja"]) {
      const path = `try-locally${suffix}`;
      const text = readFileSync(join(root, `${path}.mdx`), "utf8");
      const step3 = text.slice(text.indexOf("### 3."), text.indexOf("### 4."));
      expect(step3).toContain(
        'helm pull oci://ghcr.io/jeongjaesoon/werft --version "$VERSION" --untar --untardir werft-chart',
      );
      expect(step3).toContain(
        "cp werft-chart/werft/examples/test-deps.yaml werft-chart/werft/examples/values-test.yaml .",
      );
      expect(step3).toContain("kubectl -n werft apply -f test-deps.yaml");
      const start = text.search(
        /^## (?:examples가 없는 chart|[^\n]*\[#examples가-없는-chart\])$/m,
      );
      expect(start, path).toBeGreaterThan(-1);
      const fallback = text.slice(start);
      const yaml = [
        ...fallback.matchAll(/^\x60\x60\x60yaml\n([\s\S]*?)^\x60\x60\x60$/gm),
      ].map((match) => match[1]);
      expect(yaml, path).toEqual(files);
      // The steps above the fallback give no file of their own to save.
      expect(text.slice(0, start), path).not.toContain("\x60\x60\x60yaml");
    }
  });

  // An agent running the install is stopped by any command that names the
  // env file, so step 2 runs init-config, which needs no file name.
  test.each([
    ["single-server", "### 2.", "### 3."],
    ["try-locally", "### 4.", "#### "],
  ] as const)(
    "%s makes the env file with init-config, naming no env file",
    (page, startMarker, endMarker) => {
      for (const suffix of ["", ".en", ".ja"]) {
        const text = readFileSync(join(root, `${page}${suffix}.mdx`), "utf8");
        const start = text.indexOf(startMarker);
        const end = text.indexOf(endMarker, start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        const commands = [
          ...text
            .slice(start, end)
            .matchAll(/^\x60\x60\x60bash\n([\s\S]*?)^\x60\x60\x60$/gm),
        ]
          .map((match) => match[1] ?? "")
          .join("\n");
        expect(commands).toContain("scripts/test-ops.sh init-config");
        expect(commands).not.toContain(".env");
      }
    },
  );

  test("the kind trial verify block exits non-zero when any request fails", () => {
    const run = (suffix: string, failing: string[]) => {
      const text = readFileSync(join(root, `try-locally${suffix}.mdx`), "utf8");
      const block = [
        ...text.matchAll(/^\x60\x60\x60bash\n([\s\S]*?)^\x60\x60\x60$/gm),
      ]
        .map((match) => match[1] ?? "")
        .find((block) => block.includes("/readyz"));
      expect(block).toBeDefined();
      return spawnSync("bash", [], {
        input: [
          "kubectl() { sleep 30; }",
          `curl() { case "$*" in ${failing.map((path) => `*${path}`).join("|") || "NONE"}) return 22 ;; esac; }`,
          "sleep() { :; }",
          block,
        ].join("\n"),
        encoding: "utf8",
        timeout: 10000,
      }).status;
    };
    for (const suffix of ["", ".en", ".ja"]) {
      expect(run(suffix, [])).toBe(0);
      expect(run(suffix, ["/readyz"])).not.toBe(0);
      expect(run(suffix, ["/docs"])).not.toBe(0);
    }
  });

  test("the worker pre-pull block prints every worker image reference", () => {
    const block = blocks("kubernetes", "bash").find((block) =>
      block.includes("crictl pull"),
    );
    expect(block).toBeDefined();
    // The two entries as `helm show values` prints images.workers of a
    // packaged chart: one JSON object per list item.
    const values = [
      "  workers:",
      '    - {"repository":"ghcr.io/jeongjaesoon/werft-worker","digest":"sha256:aa","runtime":{"engine":"claude"},"releasedAt":"2026-11-23T23:52:04Z"}',
      '    - {"repository":"ghcr.io/jeongjaesoon/werft-worker-codex","digest":"sha256:bb","runtime":{"engine":"codex"},"releasedAt":"2026-11-23T23:52:04Z"}',
    ].join("\n");
    const result = spawnSync("bash", [], {
      input: [
        `helm() { printf '%s\\n' '${values}'; }`,
        "sudo() { :; }",
        block,
      ].join("\n"),
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      "ghcr.io/jeongjaesoon/werft-worker@sha256:aa\nghcr.io/jeongjaesoon/werft-worker-codex@sha256:bb\n",
    );
  });

  test("a failed readiness check stops its own port-forward and returns failure", () => {
    const block = blocks("kubernetes", "bash").find((block) =>
      block.includes("PF=$!"),
    );
    expect(block).toBeDefined();
    // Only the fixture's recorded child PID is killed. No cluster, network or
    // Docker service is used; the document's cleanup branch runs unchanged.
    const input = [
      "kubectl() { exec /bin/sleep 30; }",
      "curl() { return 1; }",
      "seq() { printf '1\\n'; }",
      "sleep() { :; }",
      block,
      "RESULT=$?",
      'wait "$PF" 2>/dev/null || true',
      'if kill -0 "$PF" 2>/dev/null; then echo "child survived"; exit 99; fi',
      'echo "recorded child stopped; readiness result=$RESULT"',
      'exit "$RESULT"',
    ].join("\n");
    const result = spawnSync("bash", [], {
      input,
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "recorded child stopped; readiness result=1",
    );
  });
});
