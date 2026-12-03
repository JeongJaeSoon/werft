import { describe, expect, test } from "bun:test";
import {
  askWholeDocument,
  etagOf,
  heldReply,
  isBunClient,
  npmReadOf,
  oldEnoughByDate,
  packagePathOf,
  ReleaseTimes,
  tarballsUnaddressed,
  withholdYoung,
} from "./package-age.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-03T00:00:00Z");
const CUTOFF = NOW - 7 * DAY;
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

describe("withholdYoung", () => {
  test("takes out young releases and their times, and leaves the rest untouched", () => {
    const kept = {
      dist: { integrity: "sha512-old", signatures: [{ sig: "s" }] },
    };
    const result = withholdYoung(
      {
        name: "p",
        "dist-tags": { latest: "2.0.0", beta: "2.1.0-beta.1", legacy: "1.0.0" },
        versions: {
          "1.0.0": kept,
          "1.1.0-rc.1": {},
          "1.2.0": {},
          "2.0.0": {},
          "2.1.0-beta.1": {},
        },
        time: {
          created: ago(400),
          modified: ago(1),
          "1.0.0": ago(400),
          "1.1.0-rc.1": ago(300),
          "1.2.0": ago(30),
          "2.0.0": ago(2),
          "2.1.0-beta.1": ago(1),
        },
      },
      CUTOFF,
    );
    expect(result?.held).toEqual([
      { version: "2.0.0", publishedAt: ago(2) },
      { version: "2.1.0-beta.1", publishedAt: ago(1) },
    ]);
    expect(Object.keys(result?.doc.versions as object)).toEqual([
      "1.0.0",
      "1.1.0-rc.1",
      "1.2.0",
    ]);
    expect((result?.doc.versions as Record<string, unknown>)["1.0.0"]).toBe(
      kept,
    );
    expect(result?.doc.time).toEqual({
      created: ago(400),
      modified: ago(1),
      "1.0.0": ago(400),
      "1.1.0-rc.1": ago(300),
      "1.2.0": ago(30),
    });
    // latest skips a prerelease; another tag may land on one.
    expect(result?.doc["dist-tags"]).toEqual({
      latest: "1.2.0",
      beta: "1.2.0",
      legacy: "1.0.0",
    });
  });

  test("drops a tag no release left can stand for, and holds a release with no time", () => {
    const result = withholdYoung(
      {
        "dist-tags": { latest: "1.0.0" },
        versions: { "1.0.0": {}, "0.9.0": {} },
        time: { "1.0.0": ago(1) },
      },
      CUTOFF,
    );
    expect(result?.held.map((held) => held.version)).toEqual([
      "1.0.0",
      "0.9.0",
    ]);
    expect(result?.held[1]?.publishedAt).toBe("unknown");
    expect(result?.doc["dist-tags"]).toEqual({});
    expect(result?.doc.versions).toEqual({});
  });

  test("is null for a body that is no package document", () => {
    expect(withholdYoung(null, CUTOFF)).toBeNull();
    expect(withholdYoung({ name: "p" }, CUTOFF)).toBeNull();
    expect(withholdYoung("[]", CUTOFF)).toBeNull();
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

  test("a file date passes a download only when it is past the cutoff", () => {
    expect(oldEnoughByDate(new Date(CUTOFF - 1).toUTCString(), CUTOFF)).toBe(
      true,
    );
    expect(oldEnoughByDate(new Date(NOW).toUTCString(), CUTOFF)).toBe(false);
    expect(oldEnoughByDate(null, CUTOFF)).toBe(false);
    expect(oldEnoughByDate("yesterday", CUTOFF)).toBe(false);
  });

  test("release times are kept up to their limit, the oldest going first", () => {
    const times = new ReleaseTimes(3);
    times.remember(
      "npm",
      "a",
      new Map([
        ["1", 1],
        ["2", 2],
      ]),
    );
    times.remember(
      "npm",
      "b",
      new Map([
        ["1", 3],
        ["2", 4],
      ]),
    );
    expect(times.get("npm", "a", "1")).toBeUndefined();
    expect(times.get("npm", "a", "2")).toBe(2);
    expect(times.get("npm", "b", "2")).toBe(4);
    // The same name on another registry is another package.
    expect(times.get("rubygems", "b", "2")).toBeUndefined();
  });

  test("the refusal names the release, its date and when it is taken", async () => {
    const reply = heldReply("p", "2.0.0", NOW - 2 * DAY, 7);
    expect(reply.status).toBe(403);
    expect(await reply.json()).toEqual({
      error: `p@2.0.0 was published ${ago(2)}; this installation takes a release once it is 7 days old (from ${new Date(NOW + 5 * DAY).toISOString()})`,
    });
    const go = heldReply("example.com/m", "v1.2.0", NOW - 2 * DAY, 7, "go");
    expect(go.status).toBe(403);
    expect(go.headers.get("content-type")).toStartWith("text/plain");
    expect(await go.text()).toBe(
      `example.com/m@v1.2.0 was published ${ago(2)}; this installation takes a release once it is 7 days old (from ${new Date(NOW + 5 * DAY).toISOString()})\n`,
    );
  });

  test("the validator follows the bytes", () => {
    const one = etagOf(new TextEncoder().encode("{}"));
    expect(one).toMatch(/^"werft-[0-9a-f]{32}"$/);
    expect(etagOf(new TextEncoder().encode("{}"))).toBe(one);
    expect(etagOf(new TextEncoder().encode("{ }"))).not.toBe(one);
  });
});

describe("a package document as Bun is given it", () => {
  test("is Bun's when the user agent says so", () => {
    expect(isBunClient(new Headers({ "user-agent": "Bun/1.3.14" }))).toBe(true);
    for (const agent of ["npm/11.6.2 node/v24.11.1", "pnpm/10.0.0", ""]) {
      expect(isBunClient(new Headers({ "user-agent": agent }))).toBe(false);
    }
    expect(isBunClient(new Headers())).toBe(false);
  });

  test("loses only the public registry's tarball addresses, keeping the integrity", () => {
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
    expect(tarballsUnaddressed(doc)).toBe(true);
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
    expect(tarballsUnaddressed(doc)).toBe(false);
    expect(tarballsUnaddressed(null)).toBe(false);
    expect(tarballsUnaddressed({ versions: "none" })).toBe(false);
  });
});
