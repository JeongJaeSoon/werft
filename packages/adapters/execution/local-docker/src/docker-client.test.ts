import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type ContainerCreateBody,
  DockerApiError,
  DockerClient,
  DockerTimeoutError,
  isTransientPullFailure,
  parseDockerHost,
  parseImageReference,
} from "./docker-client.ts";

describe("parseImageReference", () => {
  test("keeps registry ports in the name and reads tags or digests", () => {
    expect(parseImageReference("busybox:1.36")).toEqual({
      name: "busybox",
      tag: "1.36",
    });
    expect(parseImageReference("busybox")).toEqual({
      name: "busybox",
      tag: "latest",
    });
    expect(parseImageReference("localhost:5000/org/worker:tag")).toEqual({
      name: "localhost:5000/org/worker",
      tag: "tag",
    });
    expect(parseImageReference("localhost:5000/org/worker")).toEqual({
      name: "localhost:5000/org/worker",
      tag: "latest",
    });
    expect(parseImageReference("ghcr.io/org/worker@sha256:abc")).toEqual({
      name: "ghcr.io/org/worker",
      tag: "sha256:abc",
    });
  });
});

describe("parseDockerHost", () => {
  test("accepts the DOCKER_HOST spellings", () => {
    expect(parseDockerHost("unix:///var/run/docker.sock")).toEqual({
      kind: "unix",
      socketPath: "/var/run/docker.sock",
    });
    expect(parseDockerHost("tcp://127.0.0.1:2375")).toEqual({
      baseUrl: "http://127.0.0.1:2375",
      kind: "http",
    });
    expect(parseDockerHost("https://docker.internal:2376")).toEqual({
      baseUrl: "https://docker.internal:2376",
      kind: "http",
    });
  });

  test("rejects unknown schemes and an empty socket path", () => {
    expect(() => parseDockerHost("unix://")).toThrow("socket path");
    expect(() => parseDockerHost("/var/run/docker.sock")).toThrow("unix://");
  });
});

describe("DockerClient.createContainer", () => {
  test("limits the log of any container it makes, and sends the rest as given", async () => {
    const sent: unknown[] = [];
    const daemon = Bun.serve({
      port: 0,
      async fetch(request) {
        sent.push(await request.json());
        return Response.json({ Id: "made" }, { status: 201 });
      },
    });
    const body: ContainerCreateBody = {
      Cmd: ["true"],
      Env: [],
      HostConfig: {
        CapDrop: ["ALL"],
        Memory: 1,
        Mounts: [],
        NanoCpus: 1,
        NetworkMode: "none",
        PidsLimit: 1,
        ReadonlyRootfs: true,
        RestartPolicy: { Name: "no" },
        SecurityOpt: [],
        Tmpfs: {},
      },
      Image: "helper",
      Labels: {},
      User: "0:0",
    };
    try {
      await new DockerClient(`tcp://127.0.0.1:${daemon.port}`).createContainer(
        "helper",
        body,
      );
    } finally {
      daemon.stop(true);
    }
    expect(sent).toEqual([
      {
        ...body,
        HostConfig: {
          ...body.HostConfig,
          LogConfig: {
            Config: { "max-file": "5", "max-size": "50m" },
            Type: "json-file",
          },
        },
      },
    ]);
  });
});

describe("DockerClient deadlines", () => {
  test("waits out the stop grace, and only the stop", async () => {
    // A daemon that takes longer than the request deadline to answer, the
    // way a stop does while the container drains.
    const daemon = Bun.serve({
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/stop") || path.endsWith("/version")) {
          await Bun.sleep(150);
        }
        return new Response(null, { status: 204 });
      },
    });
    try {
      const client = new DockerClient(
        `tcp://127.0.0.1:${daemon.port}`,
        "v1.43",
        { timeoutMs: 50 },
      );

      await expect(
        client.stopAndRemoveContainer("worker-1", 1),
      ).resolves.toBeUndefined();
      await expect(client.version()).rejects.toBeInstanceOf(DockerTimeoutError);
    } finally {
      daemon.stop(true);
    }
  });
});

describe("DockerClient.pullImage", () => {
  type Answer = "ok" | 404 | 500 | 502 | 503;
  type Outcome = { requests: number; status: number | null };

  // Each pull is answered with the next of `answers`, the last one repeating.
  // A pull or a 404 ends it; a 5xx is asked again, 3 times in all, and the
  // last error is the one thrown.
  function expectedPull(answers: Answer[]): Outcome {
    const at = (index: number) => answers[Math.min(index, answers.length - 1)];
    for (let index = 0; index < 3; index += 1) {
      const answer = at(index);
      if (answer === "ok") return { requests: index + 1, status: null };
      if (answer === 404) return { requests: index + 1, status: 404 };
    }
    return { requests: 3, status: at(2) as number };
  }

  const answer = fc.oneof(
    { weight: 2, arbitrary: fc.constantFrom<Answer>(500, 502, 503) },
    { weight: 1, arbitrary: fc.constantFrom<Answer>("ok", 404) },
  );

  test("asks again after registry errors, 3 times in all, and ends at a pull or a 404", async () => {
    let answers: Answer[] = [];
    let count = 0;
    const daemon = Bun.serve({
      port: 0,
      fetch() {
        const answer = answers[Math.min(count, answers.length - 1)] ?? "ok";
        count += 1;
        return new Response(answer === "ok" ? '{"status":"done"}' : "{}", {
          status: answer === "ok" ? 200 : answer,
        });
      },
    });
    // The deadline is far past any answer, so no count here depends on the
    // clock; which failures count as a stall is checked on its own below.
    const client = new DockerClient(`tcp://127.0.0.1:${daemon.port}`, "v1.43", {
      timeoutMs: 60_000,
    });
    try {
      await assertProperty(
        fc.asyncProperty(
          // No pull asks a fourth time, so three answers are enough; one or
          // two stand for a registry that keeps giving its last one. Errors
          // weigh more and half the lists are full, so that runs of them
          // reach the third pull.
          fc
            .tuple(answer, answer, answer, fc.integer({ min: 1, max: 4 }))
            .map(([first, second, third, length]) =>
              [first, second, third].slice(0, Math.min(length, 3)),
            ),
          fc.constant<Outcome | undefined>(undefined),
          async (given, written) => {
            answers = given;
            count = 0;
            const status = await client.pullImage("busybox").then(
              () => null,
              (error: unknown) => {
                if (!(error instanceof DockerApiError)) throw error;
                return error.status;
              },
            );
            expect({ requests: count, status }).toEqual(
              written ?? expectedPull(given),
            );
          },
        ),
        {
          runs: 100,
          examples: [
            [[500, 502, "ok"], { requests: 3, status: null }],
            [[503], { requests: 3, status: 503 }],
            [[404], { requests: 1, status: 404 }],
          ],
        },
      );
    } finally {
      daemon.stop(true);
    }
  });

  test("a failure told in the progress stream fails the pull, once it was asked 3 times", async () => {
    let count = 0;
    let goodFrom = Number.POSITIVE_INFINITY;
    const progress = '{"status":"Pulling fs layer"}\r\n';
    const daemon = Bun.serve({
      port: 0,
      fetch() {
        count += 1;
        return new Response(
          count >= goodFrom
            ? `${progress}{"status":"error pulling is no error"}\r\n`
            : `${progress}{"errorDetail":{"message":"unexpected EOF"},"error":"unexpected EOF"}\r\n`,
        );
      },
    });
    const client = new DockerClient(`tcp://127.0.0.1:${daemon.port}`, "v1.43", {
      timeoutMs: 60_000,
    });
    try {
      await expect(client.pullImage("busybox")).rejects.toThrow(
        "unexpected EOF",
      );
      expect(count).toBe(3);
      count = 0;
      goodFrom = 2;
      await client.pullImage("busybox");
      expect(count).toBe(2);
    } finally {
      daemon.stop(true);
    }
  });

  test("takes a deadline that passed, before the answer or while it drained, for a stall", () => {
    const drained = new DOMException(
      "The operation timed out.",
      "TimeoutError",
    );
    expect(
      isTransientPullFailure(
        new DockerTimeoutError("POST", "/images/create", 1),
      ),
    ).toBe(true);
    expect(isTransientPullFailure(drained)).toBe(true);
    expect(
      isTransientPullFailure(new DockerApiError(500, "POST", "/", "")),
    ).toBe(true);
    expect(
      isTransientPullFailure(new DockerApiError(404, "POST", "/", "")),
    ).toBe(false);
    expect(isTransientPullFailure(new TypeError("fetch failed"))).toBe(false);
  });
});
