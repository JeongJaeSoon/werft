import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  agedReadOf,
  crateIndexPath,
  crateListing,
  GO_LIST_LOOKUPS,
  gemListing,
  goEncode,
  goInfoOf,
  goRetracted,
  goRetractionSources,
  goRetractionsOf,
  goVersionsToCheck,
  infoDigest,
  isPackageFile,
  unjudgedPackagePath,
} from "./package-age-registries.ts";

describe("an encoded path", () => {
  const PLAIN = [
    ["npm", "/left-pad"],
    ["npm", "/@types/node"],
    ["npm", "/left-pad/1.3.0"],
    ["npm", "/left-pad/-/left-pad-1.3.0.tgz"],
    ["rubygems", "/info/mixpanel-ruby"],
    ["rubygems", "/gems/mixpanel-ruby-3.6.0.gem"],
    ["rubygems", "/downloads/nokogiri-1.16.0-x86_64-linux.gem"],
    ["go", "/github.com/aws/smithy-go/@v/list"],
    ["go", "/github.com/aws/smithy-go/@latest"],
    ["go", "/github.com/aws/smithy-go/@v/v1.28.13.info"],
    ["go", "/github.com/aws/smithy-go/@v/v1.28.13.zip"],
    ["pypi", "/simple/demo-pkg/"],
    ["pypi-files", "/packages/ab/cd/demo_pkg-1.0-py3-none-any.whl"],
  ] as const;

  test("reads as the plain path, whichever of its characters are encoded", () => {
    assertProperty(
      fc.property(
        fc.constantFrom(...PLAIN),
        fc.array(fc.boolean(), { minLength: 64, maxLength: 64 }),
        fc.boolean(),
        ([registry, path], picks, lower) => {
          const encoded = [...path]
            .map((char, at) => {
              if (!picks[at % 64]) return char;
              const hex = char.charCodeAt(0).toString(16).padStart(2, "0");
              return `%${lower ? hex : hex.toUpperCase()}`;
            })
            .join("");
          const plain = agedReadOf(registry, path);
          expect(plain).not.toBeNull();
          expect(agedReadOf(registry, encoded)).toEqual(plain);
        },
      ),
    );
  });

  test("encoded twice reads as nothing", () => {
    expect(
      agedReadOf("rubygems", "/gems/mixpanel%252Druby-3.6.0.gem"),
    ).toBeNull();
    expect(
      agedReadOf("go", "/github.com/aws/smithy-go/%2540v/v1.28.13.zip"),
    ).toBeNull();
    expect(agedReadOf("npm", "/left-pad/-/left%252Dpad-1.3.0.tgz")).toBeNull();
  });
});

describe("unjudgedPackagePath", () => {
  test("is a package file or listing shape, never another endpoint", () => {
    for (const [registry, path] of [
      ["rubygems", "/info/mixpanel-ruby/"],
      ["rubygems", "/gems/mixpanel-ruby.gem"],
      ["go", "/github.com/aws/smithy-go/@v/list/"],
      ["go", "/github.com/aws/smithy-go/@latest/"],
      ["npm", "/left-pad/-/other-1.0.0.tgz"],
      ["npm", "/left-pad/-/left-pad-1.0.0.tgz;x=1"],
      ["rubygems", "/GEMS/mixpanel-ruby-3.6.0.gem"],
      ["rubygems", "/Info/mixpanel-ruby/"],
      ["go", "/github.com/aws/smithy-go/@V/list"],
      ["go", "/github.com/aws/smithy-go/@LATEST"],
      ["go", "/some/github.com/aws/smithy-go/@v/v1.28.13.zip"],
      // On PyPI any path agedReadOf cannot read waits.
      ["pypi", "/simple/"],
      ["pypi", "/pypi/requests/json"],
      ["pypi-files", "/packages/ab/cd/requests-latest.tar.gz"],
      ["crates", "/se/rd/other"],
      ["crates-files", "/crates/serde/serde-1.0.0.crate"],
      ["maven", "/org/example/lib/1.0/other-1.0.jar"],
    ] as const) {
      expect({
        path,
        unjudged: unjudgedPackagePath(registry, path, true),
        read: agedReadOf(registry, path),
      }).toEqual({ path, unjudged: true, read: null });
    }
    for (const [registry, path] of [
      ["rubygems", "/versions"],
      ["rubygems", "/api/v1/versions/rack.json"],
      ["go", "/sumdb/sum.golang.org/supported"],
      ["npm", "/-/v1/search"],
    ] as const) {
      expect({
        path,
        unjudged: unjudgedPackagePath(registry, path, true),
      }).toEqual({ path, unjudged: false });
    }
  });

  test("with no wait, PyPI's pages that serve no file are told from its files", () => {
    expect(unjudgedPackagePath("pypi", "/pypi/requests/json", false)).toBe(
      false,
    );
    expect(
      unjudgedPackagePath("pypi-files", "/packages/a/x-latest.zip", false),
    ).toBe(true);
  });
});

describe("agedReadOf", () => {
  test("npm reads keep their package document and tarball", () => {
    expect(agedReadOf("npm", "/@types%2fnode")).toEqual({
      registry: "npm",
      kind: "listing",
      name: "@types/node",
    });
    expect(agedReadOf("npm", "/left-pad/-/left-pad-1.3.0.tgz")).toEqual({
      registry: "npm",
      kind: "download",
      name: "left-pad",
      version: "1.3.0",
    });
  });

  test("a RubyGems /info is a listing and a .gem a download keyed as /info keys it", () => {
    expect(agedReadOf("rubygems", "/info/aws-sdk-s3")).toEqual({
      registry: "rubygems",
      kind: "listing",
      name: "aws-sdk-s3",
    });
    expect(
      agedReadOf("rubygems", "/gems/nokogiri-1.19.7-x86_64-linux-gnu.gem"),
    ).toEqual({
      registry: "rubygems",
      kind: "download",
      name: "nokogiri",
      version: "1.19.7-x86_64-linux-gnu",
    });
    expect(agedReadOf("rubygems", "/downloads/aws-sdk-s3-1.2.0.gem")).toEqual({
      registry: "rubygems",
      kind: "download",
      name: "aws-sdk-s3",
      version: "1.2.0",
    });
    for (const [file, name, version] of [
      ["demo-3d-1.2.0", "demo-3d", "1.2.0"],
      ["demo-1.2.0.pre1", "demo", "1.2.0.pre1"],
    ]) {
      expect(agedReadOf("rubygems", `/gems/${file}.gem`)).toMatchObject({
        kind: "download",
        name,
        version,
      });
    }
    for (const [file, ...readings] of [
      ["demo-2-1.2.0", ["demo", "2-1.2.0"], ["demo-2", "1.2.0"]],
      ["demo-2-next-1.0", ["demo", "2-next-1.0"], ["demo-2-next", "1.0"]],
      [
        "demo-1.2.0-arm64-darwin-20",
        ["demo", "1.2.0-arm64-darwin-20"],
        ["demo-1.2.0-arm64-darwin", "20"],
      ],
    ] as const) {
      expect(agedReadOf("rubygems", `/gems/${file}.gem`)).toMatchObject({
        kind: "gem",
        readings: readings.map(([name, version]) => ({ name, version })),
      });
    }
    expect(
      agedReadOf("rubygems", `/gems/demo${"-1".repeat(9)}.gem`),
    ).toBeNull();
    for (const other of [
      "/versions",
      "/gems/rack.gem",
      "/quick/Marshal.4.8/rack-1.0.0.gemspec.rz",
    ]) {
      expect(agedReadOf("rubygems", other)).toBeNull();
    }
  });

  test("Go paths decode the module and version and keep the proxy's spelling", () => {
    const base = "/github.com/!burnt!sushi/toml/@v/";
    expect(agedReadOf("go", "/github.com/!burnt!sushi/toml/@v/list")).toEqual({
      registry: "go",
      kind: "listing",
      name: "github.com/BurntSushi/toml",
      version: null,
      base,
    });
    expect(
      agedReadOf("go", "/github.com/!burnt!sushi/toml/@latest"),
    ).toMatchObject({
      kind: "dated",
      version: null,
    });
    expect(agedReadOf("go", `${base}v1.4.0.info`)).toMatchObject({
      kind: "dated",
      version: "v1.4.0",
    });
    for (const ext of ["mod", "zip"]) {
      expect(agedReadOf("go", `${base}v1.4.0.${ext}`)).toMatchObject({
        kind: "download",
        version: "v1.4.0",
      });
    }
    expect(agedReadOf("go", "/github.com/x/y")).toBeNull();
    expect(agedReadOf("gosum", "/lookup/github.com/x/y@v1.0.0")).toBeNull();
    expect(goEncode("github.com/BurntSushi/toml")).toBe(
      "github.com/!burnt!sushi/toml",
    );
  });

  test("a PyPI project index is a listing and a file a download of PyPI's, named as PEP 503 names it", () => {
    expect(agedReadOf("pypi", "/simple/Demo_Pkg/")).toEqual({
      registry: "pypi",
      kind: "listing",
      name: "demo-pkg",
    });
    expect(
      agedReadOf(
        "pypi-files",
        "/packages/ab/cd/Demo_Pkg-2.0rc1-1-cp312-cp312-manylinux_2_17_x86_64.whl",
      ),
    ).toEqual({
      registry: "pypi",
      kind: "download",
      name: "demo-pkg",
      version: "2.0rc1",
    });
    expect(
      agedReadOf(
        "pypi-files",
        "/packages/ab/cd/demo.pkg-1.0.post1.tar.gz.metadata",
      ),
    ).toEqual({
      registry: "pypi",
      kind: "download",
      name: "demo-pkg",
      version: "1.0.post1",
    });
    for (const [registry, other] of [
      ["pypi", "/simple/"],
      ["pypi", "/simple/demo/extra/"],
      ["pypi", "/pypi/demo/json"],
      ["pypi-files", "/packages/ab/cd/demo-latest.tar.gz"],
      ["pypi-files", "/packages/ab/cd/demo-1.0.exe"],
      ["pypi-files", "/packages/ab/cd/demo-1.0-py3-none.whl"],
    ] as const) {
      expect({ other, read: agedReadOf(registry, other) }).toEqual({
        other,
        read: null,
      });
    }
  });
});

describe("crates.io", () => {
  test("a crate's index path is by the length of its name, and names it", () => {
    for (const [name, path] of [
      ["a", "/1/a"],
      ["Cc", "/2/cc"],
      ["syn", "/3/s/syn"],
      ["serde_json", "/se/rd/serde_json"],
    ] as const) {
      expect(crateIndexPath(name)).toBe(path);
      expect(agedReadOf("crates", path)).toEqual({
        registry: "crates",
        kind: "listing",
        name: name.toLowerCase(),
      });
    }
    expect(
      agedReadOf("crates-files", "/crates/serde_json/1.0.0+a/download"),
    ).toEqual({
      registry: "crates",
      kind: "download",
      name: "serde_json",
      version: "1.0.0+a",
    });
  });

  test("its lines are its versions, with their times and hashes", () => {
    const line = (vers: string, more = {}) =>
      JSON.stringify({ name: "demo", vers, cksum: "0".repeat(64), ...more });
    const old = line("1.0.0", { pubtime: "2026-11-01T00:00:00Z" });
    const listing = crateListing(`${old}\n${line("1.1.0")}\n`);
    const hashes = [`sha256:${"0".repeat(64)}`];
    expect(listing?.releases).toEqual(
      new Map([
        ["1.0.0", { at: Date.parse("2026-11-01T00:00:00Z"), hashes }],
        ["1.1.0", { at: undefined, hashes }],
      ]),
    );
    expect(listing?.without(new Set(["1.1.0"]))).toBe(`${old}\n`);
    expect(crateListing("<html>")).toBeNull();
    expect(crateListing('{"name":"demo"}\n')).toBeNull();
  });
});

describe("Maven Central", () => {
  test("a path names its artifact and version, a metadata file its artifact", () => {
    for (const file of ["lib-1.0.jar", "lib-1.0-sources.jar", "lib-1.0.pom"]) {
      expect(agedReadOf("maven", `/org/example/lib/1.0/${file}`)).toEqual({
        registry: "maven",
        kind: "download",
        name: "org.example:lib",
        version: "1.0",
      });
    }
    for (const file of ["maven-metadata.xml", "maven-metadata.xml.sha1"]) {
      expect(agedReadOf("maven", `/org/example/lib/${file}`)).toEqual({
        registry: "maven",
        kind: "listing",
        name: "org.example:lib",
      });
    }
    for (const other of [
      "/org/example/lib/1.0/lib-1.1.jar",
      "/lib/1.0/lib-1.0.jar",
      "/org/example/lib/",
    ]) {
      expect(agedReadOf("maven", other)).toBeNull();
    }
  });
});

test("isPackageFile tells the package from what describes it", () => {
  for (const [registry, path, is] of [
    ["go", "/m/@v/v1.0.0.zip", true],
    ["go", "/m/@v/v1.0.0.mod", false],
    ["pypi", "/packages/a/x-1.0.tar.gz", true],
    ["pypi", "/packages/a/x-1.0-py3-none-any.whl.metadata", false],
    ["maven", "/o/a/1/a-1.jar", true],
    ["maven", "/o/a/1/a-1.pom", false],
    ["maven", "/o/a/1/a-1.jar.sha1", false],
    ["npm", "/a/-/a-1.0.0.tgz", true],
  ] as const) {
    expect({ path, is: isPackageFile(registry, path) }).toEqual({ path, is });
  }
});

describe("RubyGems /info", () => {
  const info = [
    "---",
    `1.0.0 |checksum:${"a".repeat(64)},created_at:2026-11-01T00:00:00Z`,
    "1.1.0 racc:~> 1.4|checksum:bb,ruby:>= 3.2,created_at:2026-11-30T00:00:00Z",
    "0.9.0 |checksum:cc",
    "",
  ].join("\n");

  test("its lines are its versions, with their times and hashes; a line without a time has none", () => {
    expect(gemListing(info)?.releases).toEqual(
      new Map([
        [
          "1.0.0",
          {
            at: Date.parse("2026-11-01T00:00:00Z"),
            hashes: [`sha256:${"a".repeat(64)}`],
          },
        ],
        ["1.1.0", { at: Date.parse("2026-11-30T00:00:00Z"), hashes: [] }],
        ["0.9.0", { at: undefined, hashes: [] }],
      ]),
    );
    expect(gemListing("not an index")).toBeNull();
  });

  test("without some versions it is its other lines as they were", () => {
    expect(gemListing(info)?.without(new Set(["1.1.0", "0.9.0"]))).toBe(
      `---\n1.0.0 |checksum:${"a".repeat(64)},created_at:2026-11-01T00:00:00Z\n`,
    );
  });

  test("the digest is spelled as rubygems.org spells it", () => {
    const body = new TextEncoder().encode("---\n");
    expect(infoDigest(body)).toBe(
      `sha-256="${createHash("sha256").update(body).digest("base64")}"`,
    );
  });
});

describe("Go", () => {
  test(".info reads the version and time", () => {
    const body = new TextEncoder().encode(
      '{"Version":"v1.0.0","Time":"2026-11-01T00:00:00Z","Origin":{}}',
    );
    expect(goInfoOf(body)).toEqual({
      version: "v1.0.0",
      at: Date.parse("2026-11-01T00:00:00Z"),
    });
    expect(goInfoOf(new TextEncoder().encode("{}"))).toBeNull();
    expect(goInfoOf(new TextEncoder().encode("nope"))).toBeNull();
  });

  test("only the highest versions are looked up", () => {
    const versions = Array.from({ length: 30 }, (_, i) => `v1.${i}.0`);
    const checked = goVersionsToCheck(versions);
    expect(checked).toHaveLength(GO_LIST_LOOKUPS);
    expect(checked[0]).toBe("v1.29.0");
    expect(checked.at(-1)).toBe(`v1.${30 - GO_LIST_LOOKUPS}.0`);
  });
});

describe("Go retractions", () => {
  test("the go.mod read for them is the highest version's and go's latest: the highest release, module-aware first", () => {
    const sources = (versions: string[]) =>
      goRetractionSources(goVersionsToCheck(versions)).sort();
    expect(sources(["v1.0.0", "v1.1.0"])).toEqual(["v1.1.0"]);
    expect(sources(["v1.1.0", "v1.1.1", "v1.2.0-rc.1"])).toEqual([
      "v1.1.1",
      "v1.2.0-rc.1",
    ]);
    expect(sources(["v1.1.1", "v2.0.0+incompatible"])).toEqual([
      "v1.1.1",
      "v2.0.0+incompatible",
    ]);
    expect(
      sources([
        "v1.1.1",
        "v1.2.0-rc.1",
        "v2.0.0+incompatible",
        "v3.0.0-rc.1+incompatible",
      ]),
    ).toEqual([
      "v1.1.1",
      "v1.2.0-rc.1",
      "v2.0.0+incompatible",
      "v3.0.0-rc.1+incompatible",
    ]);
    expect(sources(["v1.0.0-rc.1", "v1.0.0-rc.2"])).toEqual(["v1.0.0-rc.2"]);
    expect(sources([])).toEqual([]);
  });

  test("a single version, a span, a block and comments are read", () => {
    const mod = [
      "module example.com/mod // the module",
      "",
      "go 1.21",
      "",
      "require (",
      "\texample.com/dep v1.2.3 // retract v9.9.9",
      ")",
      "",
      "// retract v8.0.0",
      "retract v1.0.0 // published by mistake",
      'retract "v1.0.1"',
      "retract [v1.1.0, v1.1.5]",
      "retract (",
      "\t// broken build",
      "\tv1.2.0",
      "\t[ v1.3.0-rc.1 , v1.3.0 ] // a bad span",
      ")",
      "retract(",
      "\tv1.4.0",
      ")",
    ].join("\n");
    expect(goRetractionsOf(mod)).toEqual([
      { low: "v1.0.0", high: "v1.0.0" },
      { low: "v1.0.1", high: "v1.0.1" },
      { low: "v1.1.0", high: "v1.1.5" },
      { low: "v1.2.0", high: "v1.2.0" },
      { low: "v1.3.0-rc.1", high: "v1.3.0" },
      { low: "v1.4.0", high: "v1.4.0" },
    ]);
    expect(goRetractionsOf("module example.com/mod\n\ngo 1.21\n")).toEqual([]);
  });

  test("a body that is no go.mod, or a directive not understood, reads as nothing", () => {
    for (const body of [
      "file",
      "retract v1.0.0\n",
      "module example.com/mod\nretract 1.0.0\n",
      "module example.com/mod\nretract [v1.0.0]\n",
      "module example.com/mod\nretract [v1.0.0, v1.1.0\n",
      "module example.com/mod\nretract v1.0.0 v1.1.0\n",
      "module example.com/mod\nretract (\n\tv1.0.0\n",
      "module example.com/mod\nretract (\n\tlatest\n)\n",
    ]) {
      expect(goRetractionsOf(body)).toBeNull();
    }
  });

  test("a version is retracted inside a span, ends included, by semver order", () => {
    const retractions = [
      { low: "v1.0.0", high: "v1.0.0" },
      { low: "v1.2.0", high: "v1.10.0" },
    ];
    const retracted = [
      "v0.9.0",
      "v1.0.0",
      "v1.0.1",
      "v1.2.0",
      "v1.9.0",
      "v1.10.0",
      "v1.10.1",
      "v1.2.0-rc.1",
    ].filter((version) => goRetracted(version, retractions));
    expect(retracted).toEqual(["v1.0.0", "v1.2.0", "v1.9.0", "v1.10.0"]);
  });
});
