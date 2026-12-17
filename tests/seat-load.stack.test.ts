import { describe, expect, test } from "bun:test";
import {
  execArgv,
  psqlArgv,
  stackName,
  stackOf,
} from "../scripts/seat-load/stack.ts";

const argsOf = (...pairs: string[]) => {
  const args = new Map<string, string>();
  for (let i = 0; i < pairs.length; i += 2)
    args.set(pairs[i] ?? "", pairs[i + 1] ?? "");
  return args;
};
const composeEnv = {
  E2E_API_URL: "http://127.0.0.1:43000",
  E2E_COMPOSE_PROJECT: "e2e-c6c381547d",
};
const kindArgs = [
  "--stack",
  "kind",
  "--namespace",
  "werft",
  "--api-url",
  "http://127.0.0.1:13000",
  "--kubeconfig",
  "/home/u/.cache/werft/kind/werft-dev/kubeconfig",
];
const SQL = "select 1";

describe("compose stack", () => {
  test("without --stack a run reads the compose stack from vars.sh, as before", () => {
    const stack = stackOf(
      argsOf("--scenario", "s.json", "--out", "r.json"),
      composeEnv,
    );
    expect(stack).toEqual({
      kind: "compose",
      apiUrl: "http://127.0.0.1:43000",
      project: "e2e-c6c381547d",
    });
    expect(psqlArgv(stack, SQL)).toEqual([
      "docker",
      "exec",
      "e2e-c6c381547d-postgres-1",
      "psql",
      "-U",
      "postgres",
      "-d",
      "sessions",
      "-At",
      "-c",
      SQL,
    ]);
    expect(
      execArgv(stack, "fake-messages", ["printenv", "FAKE_MESSAGES_BUCKET"]),
    ).toEqual([
      "docker",
      "exec",
      "e2e-c6c381547d-fake-messages-1",
      "printenv",
      "FAKE_MESSAGES_BUCKET",
    ]);
    expect(stackName(stack)).toBe("e2e-c6c381547d");
  });

  test("--stack compose is the same stack", () => {
    expect(stackOf(argsOf("--stack", "compose"), composeEnv)).toEqual(
      stackOf(argsOf(), composeEnv),
    );
  });

  test("a project outside e2e- is refused", () => {
    expect(() =>
      stackOf(argsOf(), {
        ...composeEnv,
        E2E_COMPOSE_PROJECT: "verify-ap-20261031-094644-90075",
      }),
    ).toThrow("source the vars.sh");
  });

  test("no API URL is refused", () => {
    expect(() =>
      stackOf(argsOf(), { E2E_COMPOSE_PROJECT: "e2e-c6c381547d" }),
    ).toThrow("source the vars.sh");
  });
});

describe("kind stack", () => {
  test("arguments name the stack; psql runs in deploy/postgres", () => {
    const stack = stackOf(argsOf(...kindArgs), {});
    expect(stack).toEqual({
      kind: "kind",
      apiUrl: "http://127.0.0.1:13000",
      namespace: "werft",
      kubeconfig: "/home/u/.cache/werft/kind/werft-dev/kubeconfig",
    });
    expect(psqlArgv(stack, SQL)).toEqual([
      "kubectl",
      "--kubeconfig=/home/u/.cache/werft/kind/werft-dev/kubeconfig",
      "-n",
      "werft",
      "exec",
      "deploy/postgres",
      "--",
      "psql",
      "-U",
      "postgres",
      "-d",
      "sessions",
      "-At",
      "-c",
      SQL,
    ]);
    expect(
      execArgv(stack, "fake-messages", ["printenv", "FAKE_MESSAGES_BUCKET"]),
    ).toEqual([
      "kubectl",
      "--kubeconfig=/home/u/.cache/werft/kind/werft-dev/kubeconfig",
      "-n",
      "werft",
      "exec",
      "deploy/fake-messages",
      "--",
      "printenv",
      "FAKE_MESSAGES_BUCKET",
    ]);
    expect(stackName(stack)).toBe("kind/werft");
  });

  test("a trailing slash leaves the API URL", () => {
    const args = argsOf(...kindArgs);
    args.set("--api-url", "https://werft.test:8443/");
    expect(stackOf(args, {}).apiUrl).toBe("https://werft.test:8443");
  });

  test("the compose variables do not stand in for kind arguments", () => {
    const args = argsOf(...kindArgs);
    args.delete("--api-url");
    expect(() => stackOf(args, composeEnv)).toThrow("--api-url");
  });

  test.each([
    ["--namespace", null, "--namespace"],
    ["--namespace", "Werft_NS", "--namespace"],
    ["--namespace", "-werft", "--namespace"],
    ["--kubeconfig", null, "--kubeconfig"],
    ["--kubeconfig", "", "--kubeconfig"],
    ["--api-url", null, "--api-url"],
    ["--api-url", "127.0.0.1:13000", "--api-url"],
    ["--api-url", "file:///etc/hosts", "--api-url"],
  ])("%s %p is refused", (flag, value, message) => {
    const args = argsOf(...kindArgs);
    if (value === null) args.delete(flag);
    else args.set(flag, value);
    expect(() => stackOf(args, {})).toThrow(message);
  });

  test("an unknown --stack is refused", () => {
    expect(() => stackOf(argsOf("--stack", "k8s"), composeEnv)).toThrow(
      "--stack must be compose or kind",
    );
  });
});
