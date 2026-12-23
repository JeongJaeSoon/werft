import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// The scripts that start and delete a paid EKS cluster, run against a stand-in
// `aws` that is first on PATH: it writes down each call and answers from
// `answers`, so no test can reach AWS.

const dir = join(import.meta.dir, "../deploy/eks-probe");
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
});

type Answer = { out?: string; exit?: number };

// Not shaped like a number, so that none is in the repository.
const ACCOUNT = "the-probe-account";
const WHOSE = "sts get-caller-identity";

/** Runs a script for ACCOUNT; the first answer whose key starts the call is given. */
async function run(
  script: string,
  given: Record<string, Answer>,
  { account = ACCOUNT, args = [] as string[], typed = "werft-eks-probe" } = {},
) {
  const answers = { [WHOSE]: { out: ACCOUNT }, ...given };
  const folder = mkdtempSync(join(tmpdir(), "eks-probe-"));
  folders.push(folder);
  const log = join(folder, "calls");
  const stand = (name: string, body: string) => {
    writeFileSync(join(folder, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(folder, name), 0o755);
  };
  const cases = Object.entries<Answer>(answers).map(
    ([call, { out = "", exit = 0 }], index) => {
      writeFileSync(join(folder, `answer-${index}`), out);
      return `"${call}"*) cat "${folder}/answer-${index}"; exit ${exit} ;;`;
    },
  );
  stand("aws", `echo "$*" >>"${log}"\ncase "$*" in\n${cases.join("\n")}\nesac`);
  stand("kubectl", "exit 0");
  stand("sleep", "exit 0");
  const child = Bun.spawn(["bash", join(dir, script), account, ...args], {
    env: {
      PATH: `${folder}${delimiter}${process.env.PATH}`,
      HOME: folder,
      OUT_DIR: join(folder, "out"),
    },
    stdin: new Blob([`${typed}\n`]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const calls = existsSync(log)
    ? readFileSync(log, "utf8").trimEnd().split("\n")
    : [];
  return { calls, exit, text: out + err };
}

const booked = (hours: number, change: object = {}) => ({
  out: JSON.stringify({
    State: "ENABLED",
    ScheduleExpression: `at(${new Date(Date.now() + hours * 3_600_000).toISOString().slice(0, 19)})`,
    ScheduleExpressionTimezone: "UTC",
    Target: {
      Arn: "arn:aws:scheduler:::aws-sdk:cloudformation:deleteStack",
      Input: '{"StackName":"werft-eks-probe"}',
    },
    ...change,
  }),
});
const get = (hours: number) =>
  `scheduler get-schedule --name werft-eks-probe-delete-${hours}h`;
const READY = {
  [get(6)]: booked(6),
  [get(7)]: booked(7),
  [get(8)]: booked(8),
  "service-quotas": { out: "5.0" },
};
const HERE = ["192.0.2.1/32"];
const created = (calls: string[]) =>
  calls.findIndex((call) => call.startsWith("cloudformation create-stack"));

describe.each([
  ["schedule.sh", []],
  ["up.sh", HERE],
  ["measure.sh", []],
  ["down.sh", []],
])("%s", (script, args) => {
  test("calls AWS only after its name is typed, below the account", async () => {
    const { calls, exit, text } = await run(script, READY, {
      args,
      typed: "yes",
    });
    expect(exit).toBe(1);
    expect(calls).toEqual([]);
    expect(text).toContain(`AWS account: ${ACCOUNT}\n`);
  });

  test("does not start without an account", async () => {
    const { calls, exit, text } = await run(script, READY, {
      account: "",
      args,
    });
    expect(exit).not.toBe(0);
    expect(calls).toEqual([]);
    expect(text).toContain("the number of the AWS account to use");
  });

  test.each<[string, Answer]>([
    ["are another account's", { out: "another-account" }],
    ["cannot be asked about", { exit: 254 }],
  ])("asks AWS nothing more when the credentials %s", async (_, answer) => {
    const { calls, exit } = await run(
      script,
      { ...READY, [WHOSE]: answer },
      { args },
    );
    expect(exit).toBe(1);
    expect(calls).toEqual([`${WHOSE} --query Account --output text`]);
  });
});

describe("up.sh", () => {
  test("creates the stack after it has read all three deletes", async () => {
    const { calls, exit } = await run("up.sh", READY, { args: HERE });
    expect(exit).toBe(0);
    for (const hours of [6, 7, 8]) {
      const read = calls.findIndex((call) => call.startsWith(get(hours)));
      expect(read).toBeGreaterThanOrEqual(0);
      expect(read).toBeLessThan(created(calls));
    }
  });

  test.each<[string, Record<string, Answer>]>([
    ["one is not booked", { [get(7)]: { exit: 254 } }],
    ["one is switched off", { [get(8)]: booked(8, { State: "DISABLED" }) }],
    ["the first is an old run's, about to fire", { [get(6)]: booked(1) }],
    [
      "one deletes another stack",
      {
        [get(6)]: booked(6, {
          Target: {
            Arn: "arn:aws:scheduler:::aws-sdk:cloudformation:deleteStack",
            Input: '{"StackName":"werft-eks-probe-empty"}',
          },
        }),
      },
    ],
    ["the account has too few vCPU", { "service-quotas": { out: "1.0" } }],
  ])("creates no stack when %s", async (_, answers) => {
    const { calls, exit } = await run(
      "up.sh",
      { ...READY, ...answers },
      { args: HERE },
    );
    expect(exit).toBe(1);
    expect(created(calls)).toBe(-1);
  });
});

describe("schedule.sh", () => {
  test("books the deletes only after a schedule has deleted the empty stack", async () => {
    const { calls, exit } = await run("schedule.sh", {});
    expect(exit).toBe(0);
    const at = (text: string) => calls.findIndex((c) => c.includes(text));
    expect(at("--name werft-eks-probe-try")).toBeLessThan(at("list-stacks"));
    expect(at("list-stacks")).toBeLessThan(at("werft-eks-probe-delete-6h"));
    expect(calls.filter((c) => c.includes("create-schedule")).length).toBe(4);
  });

  test("books none when the empty stack stays", async () => {
    const { calls, exit } = await run("schedule.sh", {
      "cloudformation list-stacks": {
        out: "werft-eks-probe-empty\tCREATE_COMPLETE",
      },
    });
    expect(exit).toBe(1);
    expect(calls.filter((c) => c.includes("-delete-"))).toEqual([]);
  });
});

describe("down.sh", () => {
  const dropped = (calls: string[]) =>
    calls.filter((call) => call.startsWith("scheduler delete-schedule"));

  test("clears the booked deletes once nothing is left", async () => {
    const { calls, exit, text } = await run("down.sh", {});
    expect(exit).toBe(0);
    expect(text).toContain("Nothing is left.");
    expect(dropped(calls).length).toBe(4);
  });

  const QUESTIONS = [
    "cloudformation list-stacks",
    "eks list-clusters",
    "ec2 describe-instances",
    "ec2 describe-volumes",
    "ec2 describe-network-interfaces",
    "ec2 describe-addresses",
    "ec2 describe-nat-gateways",
    "elbv2 describe-load-balancers",
    "ec2 describe-vpcs",
    "ec2 describe-subnets",
    "ec2 describe-route-tables",
    "ec2 describe-internet-gateways",
    "ec2 describe-security-groups",
    "ec2 describe-launch-templates",
    "resourcegroupstaggingapi get-resources",
  ];
  test.each(QUESTIONS)(
    "fails and keeps the booked deletes when %s finds something or cannot be asked",
    async (question) => {
      const found: Record<string, Answer> = {
        [question]: { out: "arn:aws:sqs:us-west-2:0:left" },
        "elbv2 describe-tags": { out: "arn:aws:sqs:us-west-2:0:left" },
      };
      for (const answers of [found, { [question]: { exit: 254 } }]) {
        const { calls, exit } = await run("down.sh", answers);
        expect(exit).toBe(1);
        expect(dropped(calls)).toEqual([]);
      }
    },
  );

  test("passes over what the tag index lists after it is deleted", async () => {
    const { exit } = await run("down.sh", {
      "resourcegroupstaggingapi get-resources": {
        out: "arn:aws:ec2:us-west-2:0:instance/i-0\tarn:aws:eks:us-west-2:0:cluster/werft-eks-probe",
      },
    });
    expect(exit).toBe(0);
  });

  test("fails when a booked delete stays", async () => {
    const { exit } = await run("down.sh", {
      "scheduler list-schedules": { out: "werft-eks-probe-delete-6h" },
    });
    expect(exit).toBe(1);
  });
});

test("measure.sh finds its Pod and the pins it takes from deploy/kata-check", () => {
  const script = readFileSync(join(dir, "measure.sh"), "utf8");
  const names = [...script.matchAll(/\$\(pin (\w+)\)/g)].map((m) => m[1]);
  expect(names.length).toBe(4);
  const pins = readFileSync(join(dir, "../kata-check/run.sh"), "utf8");
  for (const name of names) {
    expect(pins).toMatch(new RegExp(`^${name}="[^"]+"$`, "m"));
  }
  expect(script).toContain('"$HERE/session.yaml"');
  const pod = Bun.YAML.parse(
    readFileSync(join(dir, "session.yaml"), "utf8"),
  ) as {
    spec: { containers: { name: string }[] };
  };
  expect(pod.spec.containers.map((c) => c.name)).toEqual(["worker", "docker"]);
});

describe("session.yaml", () => {
  const pod = Bun.YAML.parse(
    readFileSync(join(dir, "session.yaml"), "utf8"),
  ) as {
    spec: Record<string, unknown> & {
      containers: { securityContext?: { privileged?: boolean } }[];
      volumes?: Record<string, unknown>[];
    };
  };

  test("has no privileged container and no host namespace", () => {
    for (const c of pod.spec.containers) {
      expect(c.securityContext?.privileged).not.toBe(true);
    }
    for (const key of ["hostNetwork", "hostPID", "hostIPC"]) {
      expect(pod.spec[key]).toBeUndefined();
    }
  });

  test("mounts no host path", () => {
    const volumes = pod.spec.volumes ?? [];
    expect(volumes.length).toBeGreaterThan(0);
    for (const volume of volumes) {
      expect(volume.hostPath).toBeUndefined();
    }
  });
});
