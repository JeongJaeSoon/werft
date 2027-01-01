import { describe, expect, test } from "bun:test";
import {
  askWholeDocument,
  etagOf,
  maliciousError,
  npmListing,
  npmReadOf,
  packagePathOf,
  packageRefusal,
  ReleaseTimes,
  routeTarballs,
  tarballsFor,
  tooNewError,
} from "./package-age.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-03T00:00:00Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

describe("packagePathOf", () => {
  test("decodes once, in either case of hex", () => {
    for (const [encoded, plain] of [
      ["/gems/mixpanel%2Druby-3.6.0.gem", "/gems/mixpanel-ruby-3.6.0.gem"],
      ["/gems/mixpanel%2druby-3.6.0.gem", "/gems/mixpanel-ruby-3.6.0.gem"],
      ["/info/%6Dixpanel-ruby", "/info/mixpanel-ruby"],
      [
        "/github.com/aws/smithy-go/%40v/v1.28.13.zip",
        "/github.com/aws/smithy-go/@v/v1.28.13.zip",
      ],
      [
        "/github.com/aws/smithy-go/@v/v1.28.13%2Ezip",
        "/github.com/aws/smithy-go/@v/v1.28.13.zip",
      ],
      ["/@types%2fnode", "/@types/node"],
      ["/left-pad", "/left-pad"],
    ] as const) {
      expect(packagePathOf(encoded)).toBe(plain);
    }
  });

  test("refuses a path encoded twice, one that does not decode, or one that decodes to more than a path", () => {
    for (const path of [
      "/gems/mixpanel%252Druby-3.6.0.gem",
      "/github.com/aws/smithy-go/%2540v/v1.28.13.zip",
      "/%E0%A4%A",
      "/left-pad%3Fwrite=true",
      "/left-pad%23x",
      "/left-pad%5C..",
      "/left%20pad",
    ]) {
      expect(packagePathOf(path)).toBeNull();
    }
  });
});

describe("npmReadOf", () => {
  test("tells a package document and a download from other endpoints", () => {
    expect(npmReadOf("/left-pad")).toEqual({
      kind: "packument",
      name: "left-pad",
    });
    expect(npmReadOf("/@types%2fnode")).toEqual({
      kind: "packument",
      name: "@types/node",
    });
    expect(npmReadOf("/@types/node")).toEqual({
      kind: "packument",
      name: "@types/node",
    });
    expect(npmReadOf("/left-pad/-/left-pad-1.3.0.tgz")).toEqual({
      kind: "tarball",
      name: "left-pad",
      version: "1.3.0",
    });
    expect(npmReadOf("/@types/node/-/node-22.1.0-rc.1.tgz")).toEqual({
      kind: "tarball",
      name: "@types/node",
      version: "22.1.0-rc.1",
    });
    expect(npmReadOf("/undici-types/")).toEqual({
      kind: "packument",
      name: "undici-types",
    });
    expect(npmReadOf("/@types%2fnode/")).toEqual({
      kind: "packument",
      name: "@types/node",
    });
    expect(npmReadOf("/left-pad/1.3.0")).toEqual({
      kind: "manifest",
      name: "left-pad",
    });
    expect(npmReadOf("/@types%2fnode/latest")).toEqual({
      kind: "manifest",
      name: "@types/node",
    });
    for (const other of [
      "/-/v1/search",
      "/-/npm/v1/keys",
      "/left-pad/-",
      "/left-pad/1.3.0/extra",
      "/left-pad/-/other-1.0.0.tgz",
      "/left-pad/-/left-pad-.tgz",
      "/%E0%A4%A",
    ]) {
      expect(npmReadOf(other)).toBeNull();
    }
  });
});

describe("npmListing", () => {
  test("names each version's time and hashes", () => {
    const listing = npmListing({
      versions: {
        "1.0.0": { dist: { integrity: "sha512-q83v", shasum: "a".repeat(40) } },
        "1.1.0": {},
      },
      time: { "1.0.0": ago(30), "1.1.0": "yesterday" },
    });
    expect(listing?.releases).toEqual(
      new Map([
        [
          "1.0.0",
          {
            at: Date.parse(ago(30)),
            hashes: ["sha512:abcdef", `sha1:${"a".repeat(40)}`],
          },
        ],
        ["1.1.0", { at: undefined, hashes: [] }],
      ]),
    );
  });

  test("without some versions, their times go too and the rest is untouched", () => {
    const kept = {
      dist: { integrity: "sha512-old", signatures: [{ sig: "s" }] },
    };
    const listing = npmListing({
      name: "p",
      "dist-tags": { latest: "2.0.0", beta: "2.1.0-beta.1", legacy: "1.0.0" },
      versions: {
        "1.0.0": kept,
        "1.1.0-rc.1": {},
        "1.2.0": {},
        "2.0.0": {},
        "2.1.0-beta.1": {},
      },
      time: { modified: ago(1), "1.0.0": ago(400), "2.0.0": ago(2) },
    });
    expect(
      JSON.parse(listing?.without(new Set(["2.0.0", "2.1.0-beta.1"])) ?? ""),
    ).toEqual({
      name: "p",
      // latest skips a prerelease; another tag may land on one.
      "dist-tags": { latest: "1.2.0", beta: "1.2.0", legacy: "1.0.0" },
      versions: { "1.0.0": kept, "1.1.0-rc.1": {}, "1.2.0": {} },
      time: { modified: ago(1), "1.0.0": ago(400) },
    });
  });

  test("drops a tag no release left can stand for", () => {
    const listing = npmListing({
      "dist-tags": { latest: "1.0.0" },
      versions: { "1.0.0": {} },
    });
    expect(JSON.parse(listing?.without(new Set(["1.0.0"])) ?? "")).toEqual({
      "dist-tags": {},
      versions: {},
    });
  });

  test("is null for a body that is no package document", () => {
    for (const body of [null, { name: "p" }, "[]"]) {
      expect(npmListing(body)).toBeNull();
    }
  });
});

describe("the rest of the wait", () => {
  test("a package document is asked whole and never revalidated", () => {
    const headers = new Headers({
      accept:
        "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8",
      "if-none-match": '"abc"',
      "if-modified-since": "Wed, 02 Dec 2026 08:19:29 GMT",
      range: "bytes=0-10",
      "npm-session": "s",
    });
    askWholeDocument("npm", headers);
    expect(Object.fromEntries(headers)).toEqual({
      accept: "application/json",
      "npm-session": "s",
    });
    const info = new Headers({
      accept: "*/*",
      "if-none-match": '"abc"',
      range: "bytes=22775-",
    });
    askWholeDocument("rubygems", info);
    expect(Object.fromEntries(info)).toEqual({ accept: "*/*" });
  });

  test("releases are kept up to their limit, the oldest going first, one with no time never", () => {
    const times = new ReleaseTimes(3);
    const at = (...ms: (number | undefined)[]) =>
      new Map(ms.map((one, i) => [String(i + 1), { at: one }]));
    times.remember("npm", "a", at(1, 2, undefined));
    times.remember("npm", "b", at(3, 4));
    expect(times.get("npm", "a", "1")).toBeUndefined();
    expect(times.get("npm", "a", "2")).toEqual({ at: 2 });
    expect(times.get("npm", "a", "3")).toBeUndefined();
    expect(times.get("npm", "b", "2")).toEqual({ at: 4 });
    // The same name on another registry is another package.
    expect(times.get("rubygems", "b", "2")).toBeUndefined();
  });

  test("a release keeps its hashes for as long as it may have to wait", () => {
    const times = new ReleaseTimes();
    const hashes = ["sha1:aa"];
    const [young, old] = [Date.now() - DAY, Date.now() - 500 * DAY];
    times.remember(
      "npm",
      "a",
      new Map([
        ["1", { at: young, hashes }],
        ["2", { at: old, hashes }],
      ]),
    );
    expect(times.get("npm", "a", "1")).toEqual({ at: young, hashes });
    expect(times.get("npm", "a", "2")).toEqual({ at: old });
  });

  test("a malicious version's refusal names it, its advisory and what to do next", async () => {
    const some = packageRefusal(
      maliciousError(
        { name: "p", version: "1.0.1" },
        { id: "MAL-2026-1", everyVersion: false },
      ),
    );
    expect(some.status).toBe(403);
    const { error } = (await some.json()) as { error: string };
    expect(JSON.parse(error)).toEqual({
      error: {
        code: "package_malicious",
        type: "werft_setting",
        message:
          "Werft did not download p@1.0.1: it is known to be malicious (MAL-2026-1). Other versions of it are not. A workspace owner can review it on this screen of Werft's console: in English Package security, in Korean 패키지 보안, in Japanese パッケージセキュリティ.",
        next: "fix_call",
      },
    });
    const every = { id: "MAL-2026-2", everyVersion: true };
    expect(
      maliciousError({ name: "example.com/m", version: "v1.0.0" }, every)
        .message,
    ).toContain(
      "example.com/m@v1.0.0: it is known to be malicious (MAL-2026-2). Every version of it is.",
    );
    expect(maliciousError({ name: "p" }, every).message).toContain(
      "p: it is known to be malicious (MAL-2026-2). Every version of it is.",
    );
  });

  test("the refusal names the release, its date and when it is taken", async () => {
    const reply = packageRefusal(tooNewError("p", "2.0.0", NOW - 2 * DAY, 7));
    expect(reply.status).toBe(403);
    const from = new Date(NOW + 5 * DAY).toISOString();
    const told = (name: string) =>
      `Werft left ${name} out: it was published on ${ago(2)}, and this installation uses a release once it is 7 days old. It can be installed from ${from}.`;
    const { error } = (await reply.json()) as { error: string };
    expect(JSON.parse(error)).toEqual({
      error: {
        code: "release_too_new",
        type: "werft_setting",
        message: told("p 2.0.0"),
        next: "retry_later",
        retry_after: from,
      },
    });
    const go = packageRefusal(
      tooNewError("example.com/m", "v1.2.0", NOW - 2 * DAY, 7),
      "go",
    );
    expect(go.status).toBe(403);
    expect(go.headers.get("content-type")).toStartWith("text/plain");
    expect(await go.text()).toContain(told("example.com/m v1.2.0"));
  });

  test("the validator follows the bytes", () => {
    const one = etagOf(new TextEncoder().encode("{}"));
    expect(one).toMatch(/^"werft-[0-9a-f]{32}"$/);
    expect(etagOf(new TextEncoder().encode("{}"))).toBe(one);
    expect(etagOf(new TextEncoder().encode("{ }"))).not.toBe(one);
  });
});

describe("the tarball addresses of a package document", () => {
  test("go by the client that asks", () => {
    for (const [agent, way] of [
      ["Bun/1.3.14", "unaddressed"],
      ["pnpm/10.18.0 npm/? node/v24.11.1 darwin arm64", "routed"],
      ["got (https://github.com/sindresorhus/got)", "routed"],
      ["npm/11.6.2 node/v24.11.1", null],
      ["", null],
    ] as const) {
      expect(tarballsFor(new Headers({ "user-agent": agent }))).toBe(way);
    }
    expect(tarballsFor(new Headers())).toBeNull();
  });

  test("on the public registry are sent through the route, with nothing else changed", () => {
    const doc = {
      versions: {
        "1.0.0": {
          dist: {
            integrity: "sha512-one",
            tarball: "https://registry.npmjs.org/@a/b/-/b-1.0.0.tgz",
          },
        },
        "1.1.0": { dist: { tarball: "https://mirror.example.test/b.tgz" } },
      },
    };
    expect(routeTarballs(doc, "http://127.0.0.1:9/packages/npm/")).toBe(true);
    expect(doc.versions).toEqual({
      "1.0.0": {
        dist: {
          integrity: "sha512-one",
          tarball: "http://127.0.0.1:9/packages/npm/@a/b/-/b-1.0.0.tgz",
        },
      },
      "1.1.0": { dist: { tarball: "https://mirror.example.test/b.tgz" } },
    });
  });

  test("on the public registry are taken out for Bun, keeping the integrity", () => {
    const doc: { versions: Record<string, unknown> } = {
      versions: {
        "1.0.0": {
          dist: {
            integrity: "sha512-one",
            tarball: "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz",
          },
        },
        "1.1.0": {
          dist: {
            integrity: "sha512-mirror",
            tarball: "https://mirror.example.test/left-pad-1.1.0.tgz",
          },
        },
        "1.2.0": {
          dist: {
            tarball: "http://registry.npmjs.org/left-pad/-/left-pad-1.2.0.tgz",
          },
        },
        "1.3.0": null,
      },
    };
    expect(routeTarballs(doc, null)).toBe(true);
    expect(doc.versions).toEqual({
      "1.0.0": { dist: { integrity: "sha512-one" } },
      "1.1.0": {
        dist: {
          integrity: "sha512-mirror",
          tarball: "https://mirror.example.test/left-pad-1.1.0.tgz",
        },
      },
      "1.2.0": {
        dist: {
          tarball: "http://registry.npmjs.org/left-pad/-/left-pad-1.2.0.tgz",
        },
      },
      "1.3.0": null,
    });
    expect(routeTarballs(doc, null)).toBe(false);
    expect(routeTarballs(null, null)).toBe(false);
    expect(routeTarballs({ versions: "none" }, null)).toBe(false);
  });
});
