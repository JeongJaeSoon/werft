import { describe, expect, test } from "bun:test";
import {
  filesAddingInternalRoute,
  internalRouteMatcher,
} from "./internal-route.ts";

const ORIGIN = "http://egress-proxy:3129";
const ROUTED =
  '"is-number": ["is-number@7.0.0", "http://egress-proxy:3129/packages/npm/is-number/-/is-number-7.0.0.tgz", {}],';

function diffOf(file: string, lines: string[]): string {
  return [
    `diff --git a/${file} b/${file}`,
    "index 1111111..2222222 100644",
    `--- a/${file}`,
    `+++ b/${file}`,
    "@@ -1,0 +2,2 @@",
    ...lines,
  ].join("\n");
}

describe("an added internal registry address", () => {
  const matcher = internalRouteMatcher([ORIGIN]);

  test("names the file whose added line holds the route address", () => {
    expect(
      filesAddingInternalRoute(diffOf("bun.lock", [`+${ROUTED}`]), matcher),
    ).toEqual(["bun.lock"]);
  });

  test("a removed line, or the same path on another host, passes", () => {
    const diff = [
      diffOf("bun.lock", [`-${ROUTED}`]),
      diffOf("docs/registry.md", [
        "+See https://registry.example.com/packages/npm/left-pad/ for our mirror.",
        "+http://egress-proxy:3130/packages/npm/left-pad/",
      ]),
    ].join("\n");
    expect(filesAddingInternalRoute(diff, matcher)).toEqual([]);
  });

  test("an address with userinfo, as Bundler's mirror carries a token, is the route", () => {
    const diff = diffOf("Gemfile.lock", [
      "+  remote: http://werft:token@egress-proxy:3129/packages/rubygems/",
    ]);
    expect(filesAddingInternalRoute(diff, matcher)).toEqual(["Gemfile.lock"]);
  });

  test("the route on a worker's own relay is the route, whatever its port", () => {
    const diff = [
      diffOf("bun.lock", [
        '+"is-number": ["is-number@7.0.0", "http://127.0.0.1:49152/packages/npm/is-number/-/is-number-7.0.0.tgz", {}],',
      ]),
      diffOf("README.md", ["+Open http://127.0.0.1:3000/packages/left-pad/"]),
    ].join("\n");
    expect(filesAddingInternalRoute(diff, matcher)).toEqual(["bun.lock"]);
  });

  test("a Python lockfile's index or file on the route is the route", () => {
    const diff = [
      diffOf("uv.lock", [
        '+source = { registry = "http://egress-proxy:3129/packages/pypi/simple/" }',
      ]),
      diffOf("pdm.lock", [
        '+    {url = "http://egress-proxy:3129/packages/pypi-files/packages/ab/cd/demo-1.0.tar.gz"},',
      ]),
    ].join("\n");
    expect(filesAddingInternalRoute(diff, matcher)).toEqual([
      "uv.lock",
      "pdm.lock",
    ]);
  });

  test("a crate or a Maven repository on the route is the route", () => {
    const diff = [
      diffOf("Cargo.lock", [
        '+source = "sparse+http://127.0.0.1:49152/packages/crates/"',
      ]),
      diffOf("vendor.sh", [
        "+curl http://127.0.0.1:49152/packages/crates-files/crates/demo/1.0.0/download",
      ]),
      diffOf("pom.xml", ["+<url>http://127.0.0.1:49152/packages/maven/</url>"]),
    ].join("\n");
    expect(filesAddingInternalRoute(diff, matcher)).toEqual([
      "Cargo.lock",
      "vendor.sh",
      "pom.xml",
    ]);
  });

  test("the route's host written in capitals is the same route", () => {
    const diff = diffOf("package-lock.json", [
      '+      "resolved": "http://EGRESS-PROXY:3129/packages/npm/left-pad/-/left-pad-1.3.0.tgz",',
    ]);
    expect(filesAddingInternalRoute(diff, matcher)).toEqual([
      "package-lock.json",
    ]);
  });

  test("with no origin known, the route path on any host is taken for one", () => {
    const wide = internalRouteMatcher([]);
    const diff = diffOf("docs/registry.md", [
      "+See https://registry.example.com/packages/npm/left-pad/ for our mirror.",
    ]);
    expect(filesAddingInternalRoute(diff, wide)).toEqual(["docs/registry.md"]);
    expect(filesAddingInternalRoute(diff, matcher)).toEqual([]);
  });

  test("an added line that starts with ++ is a line, not the next file's header", () => {
    const diff = [
      diffOf("a.txt", ["+++ not a header"]),
      diffOf("b.txt", [`+${ROUTED}`]),
    ].join("\n");
    expect(filesAddingInternalRoute(diff, matcher)).toEqual(["b.txt"]);
  });

  test("names each file once, and twenty at most", () => {
    const diff = Array.from({ length: 25 }, (_, at) =>
      diffOf(`p${at}/bun.lock`, [`+${ROUTED}`, `+${ROUTED}`]),
    ).join("\n");
    const files = filesAddingInternalRoute(diff, matcher);
    expect(files).toHaveLength(20);
    expect(new Set(files).size).toBe(20);
  });
});
