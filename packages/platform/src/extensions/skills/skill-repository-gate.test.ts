import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { CanonicalBundleFile } from "../bundles/bundle-validator.ts";
import type {
  SecretFinding,
  SecretScanResult,
} from "../bundles/secret-scan.ts";
import { gateSkillVersion } from "./skill-gate.ts";
import type { SkillGateRun } from "./skill-gate-runner.ts";
import {
  judgeRepositoryVersion,
  type RepositorySkillGate,
} from "./skill-repository-gate.ts";

const text = (value: string) => new TextEncoder().encode(value);
const file = (
  path: string,
  content: string | Uint8Array,
): CanonicalBundleFile =>
  ({
    path,
    mode: 0o644,
    bytes: typeof content === "string" ? text(content) : content,
    sha256: createHash("sha256")
      .update(typeof content === "string" ? text(content) : content)
      .digest("hex"),
  }) as CanonicalBundleFile;
const SKILL = `---\nname: pdf\ndescription: Reads PDFs\n---\nRead it.\n`;

function setup(
  over: {
    run?: SkillGateRun;
    scan?: SecretScanResult;
    findings?: SecretFinding[];
    allowed?: (workspaceId: string) => Promise<ReadonlySet<string>>;
    modules?: () => Promise<ReadonlySet<string> | null>;
  } = {},
) {
  const scanned: string[][] = [];
  const hosts: ReadonlySet<string>[] = [];
  const asked: string[] = [];
  const gate: RepositorySkillGate = {
    runner: {
      async run(input) {
        hosts.push(input.allowedHosts);
        return over.run ?? { kind: "judged", result: gateSkillVersion(input) };
      },
    },
    secrets: {
      async scan(files) {
        scanned.push(files.map((one) => one.path));
        return over.scan ?? { kind: "scanned", findings: over.findings ?? [] };
      },
    },
    allowedHosts: async (workspaceId) => {
      asked.push(workspaceId);
      return over.allowed === undefined
        ? new Set(["example.com"])
        : over.allowed(workspaceId);
    },
    pythonModules: over.modules ?? (async () => null),
  };
  const judge = (after: CanonicalBundleFile[], workspaceId = WORKSPACE) =>
    judgeRepositoryVersion(gate, {
      workspaceId,
      before: null,
      after,
      repositoryRootFiles: ["LICENSE"],
    });
  return { judge, scanned, hosts, asked };
}

const WORKSPACE = "11111111-1111-4111-8111-111111111111";

describe("judging a repository skill's version", () => {
  test("passes what the rules and the scanner both let through, with the rules' warnings", async () => {
    const { judge, scanned, hosts, asked } = setup();
    const result = await judge([file("skills/pdf/SKILL.md", SKILL)]);
    if (result.kind !== "passed") throw new Error(result.kind);
    expect(result.warnings.map((one) => one.rule)).toEqual(["license_missing"]);
    expect(scanned).toEqual([["skills/pdf/SKILL.md"]]);
    // The skill's workspace's allowed hosts, read for the run.
    expect(asked).toEqual([WORKSPACE]);
    expect(hosts).toEqual([new Set(["example.com"])]);
  });

  test("a script's host is allowlisted only by its own workspace's hosts", async () => {
    const other = "22222222-2222-4222-8222-222222222222";
    const { judge } = setup({
      allowed: async (workspaceId) =>
        new Set(workspaceId === other ? ["data.example.org"] : []),
    });
    const skill = [
      file("skills/pdf/SKILL.md", SKILL),
      file(
        "skills/pdf/scripts/fetch.js",
        'const url = "https://data.example.org/x";\n',
      ),
    ];
    const hostWarnings = (result: Awaited<ReturnType<typeof judge>>) =>
      result.kind === "passed"
        ? result.warnings.filter((one) => one.rule === "host_not_allowlisted")
        : [];
    expect(hostWarnings(await judge(skill, other))).toEqual([]);
    expect(hostWarnings(await judge(skill))).toEqual([
      {
        rule: "host_not_allowlisted",
        paths: ["skills/pdf/scripts/fetch.js"],
        samples: ["data.example.org"],
      },
    ]);
  });

  test("a list that cannot be read is no pass, and the gate is not run", async () => {
    const { judge, hosts, scanned } = setup({
      allowed: async () => {
        throw new Error("connection refused");
      },
    });
    expect(await judge([file("skills/pdf/SKILL.md", SKILL)])).toEqual({
      kind: "unavailable",
      detail: "allowed hosts unreadable",
    });
    expect(hosts).toEqual([]);
    expect(scanned).toEqual([]);
  });

  test("a script's imports are judged against the image's modules as read for the run", async () => {
    const skill = [
      file("skills/pdf/SKILL.md", SKILL),
      file("skills/pdf/scripts/fill.py", "import json\nimport reportlab\n"),
    ];
    const modulesOf = async (modules: ReadonlySet<string> | null) => {
      const result = await setup({ modules: async () => modules }).judge(skill);
      if (result.kind !== "passed") throw new Error(result.kind);
      return result.notices;
    };
    expect(await modulesOf(new Set(["json"]))).toEqual([
      {
        rule: "module_missing",
        paths: ["skills/pdf/scripts/fill.py"],
        samples: ["reportlab"],
      },
    ]);
    expect(await modulesOf(new Set(["json", "reportlab"]))).toEqual([]);
    expect(await modulesOf(null)).toEqual([
      {
        rule: "modules_unjudged",
        paths: ["skills/pdf/scripts/fill.py"],
        samples: [],
      },
    ]);
  });

  test("modules that cannot be read are no pass, and the gate is not run", async () => {
    const { judge, hosts, scanned } = setup({
      modules: async () => {
        throw new Error("connection refused");
      },
    });
    expect(await judge([file("skills/pdf/SKILL.md", SKILL)])).toEqual({
      kind: "unavailable",
      detail: "image modules unreadable",
    });
    expect(hosts).toEqual([]);
    expect(scanned).toEqual([]);
  });

  test("a file type the rules refuse blocks without the scanner being given it", async () => {
    const { judge, scanned } = setup();
    const result = await judge([
      file("skills/pdf/SKILL.md", SKILL),
      file("skills/pdf/tool.bin", new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0])),
    ]);
    expect(result).toMatchObject({
      kind: "blocked",
      blocks: [{ rule: "file_type", paths: ["skills/pdf/tool.bin"] }],
    });
    expect(scanned).toEqual([]);
  });

  test("a secret blocks, by the scanner's rule, the file and the line, never the value", async () => {
    const { judge } = setup({
      findings: [
        { rule: "aws-access-token", path: "skills/pdf/a.md", line: 3 },
        { rule: "aws-access-token", path: "skills/pdf/a.md", line: 9 },
        { rule: "generic-api-key", path: "skills/pdf/SKILL.md", line: 1 },
      ],
    });
    expect(
      await judge([
        file("skills/pdf/SKILL.md", SKILL),
        file("skills/pdf/a.md", "x\n"),
      ]),
    ).toEqual({
      kind: "blocked",
      blocks: [
        {
          rule: "secret",
          paths: [
            "skills/pdf/a.md:3",
            "skills/pdf/a.md:9",
            "skills/pdf/SKILL.md:1",
          ],
          samples: ["aws-access-token", "generic-api-key"],
        },
      ],
    });
  });

  test.each([
    ["timeout", "gate timeout"],
    ["tool_failed", "gate tool_failed"],
  ] as const)("a gate run that is %s is no pass", async (reason, detail) => {
    const { judge, scanned } = setup({ run: { kind: "failed", reason } });
    expect(await judge([file("skills/pdf/SKILL.md", SKILL)])).toEqual({
      kind: "unavailable",
      detail,
    });
    expect(scanned).toEqual([]);
  });

  test.each(["timeout", "output_limit", "tool_failed"] as const)(
    "a scan that ends %s is no pass",
    async (reason) => {
      const { judge } = setup({ scan: { kind: "failed", reason } });
      expect(await judge([file("skills/pdf/SKILL.md", SKILL)])).toEqual({
        kind: "unavailable",
        detail: `secret scan ${reason}`,
      });
    },
  );
});
