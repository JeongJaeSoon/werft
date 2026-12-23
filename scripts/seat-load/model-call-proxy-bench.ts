/**
 * What recording a model call costs the call itself: the wait for the first
 * byte and for the whole answer through the egress proxy of `--before` (a
 * checkout from before the record) and of this checkout, called in turn. The
 * record's route answers, refuses with 500 or never answers. The provider and
 * the control host are fakes in this process; each proxy is its own.
 *
 *   bun run scripts/seat-load/model-call-proxy-bench.ts --before <checkout> --out <file> \
 *     [--runs 200] [--bursts 10] [--together 100]
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startModelCallFakes } from "@werft-ai/testkit/fakes/model-calls";

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2)
  args.set(Bun.argv[i] ?? "", Bun.argv[i + 1] ?? "");
const HERE = join(import.meta.dir, "../..");
const HOST = "upstream.test";

const proxyRoot = args.get("--proxy-of");
if (proxyRoot !== undefined) await serveProxy(proxyRoot);
else await bench();

/** The credential proxy of a checkout, with its reporter when it has one. */
async function serveProxy(root: string): Promise<void> {
  const source = (name: string) => join(root, "apps/egress-proxy/src", name);
  const { startCredentialProxy } = await import(source("credential.ts"));
  const { createProxyLogger } = await import(source("logger.ts"));
  const authorizer = {
    url: args.get("--authorizer") ?? "",
    token: randomBytes(24).toString("hex"),
  };
  const logger = createProxyLogger("error");
  const reporter = source("model-call-report.ts");
  const server = startCredentialProxy({
    authorizer,
    hostname: "127.0.0.1",
    logger,
    policy: {
      allow: [],
      allowPrivate: [{ host: HOST, port: Number(args.get("--upstream-port")) }],
    },
    port: 0,
    resolve: async (host: string) => (host === HOST ? ["127.0.0.1"] : []),
    ...(existsSync(reporter) && {
      reportModelCall: (await import(reporter)).createModelCallReporter({
        authorizerUrl: authorizer.url,
        token: authorizer.token,
        logger,
      }),
    }),
  });
  console.log(server.port);
}

async function bench(): Promise<void> {
  const before = args.get("--before");
  const out = args.get("--out");
  if (!before || !out)
    throw new Error(
      "usage: model-call-proxy-bench.ts --before <checkout> --out <file>",
    );
  const RUNS = Number(args.get("--runs") ?? 200);
  const BURSTS = Number(args.get("--bursts") ?? 10);
  const TOGETHER = Number(args.get("--together") ?? 100);

  // 40 ms to the first event, then ten more 5 ms apart: long enough to
  // stream, short enough for what the proxy adds to show.
  const answer = () => {
    const event = (type: string, more: object = {}) =>
      new TextEncoder().encode(
        `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`,
      );
    return new Response(
      new ReadableStream({
        async start(controller) {
          await Bun.sleep(40);
          controller.enqueue(
            event("message_start", {
              message: { model: "m-call", usage: { input_tokens: 9 } },
            }),
          );
          for (let part = 0; part < 10; part += 1) {
            await Bun.sleep(5);
            controller.enqueue(
              event("content_block_delta", { delta: { text: "word" } }),
            );
          }
          controller.enqueue(
            event("message_delta", { usage: { output_tokens: 9 } }),
          );
          controller.enqueue(event("message_stop"));
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const start = async (
    name: string,
    root: string,
    takes?: () => Response | Promise<Response>,
  ) => {
    const fakes = startModelCallFakes({
      answers: [answer],
      credential: randomBytes(24).toString("hex"),
      grant: { session_id: "sess-1", attempt_id: "att-1" },
      upstreamHost: HOST,
      takes,
    });
    const child = Bun.spawn(
      [
        ...["bun", "run", import.meta.path, "--proxy-of", root],
        ...["--authorizer", fakes.url, "--upstream-port", String(fakes.port)],
      ],
      { cwd: root, stdout: "pipe", stderr: "inherit" },
    );
    const { value } = await child.stdout.getReader().read();
    const port = Number(new TextDecoder().decode(value));
    if (!(port > 0)) throw new Error(`the ${name} proxy did not start`);
    const token = randomBytes(24).toString("hex");
    return {
      name,
      fakes,
      call: async () => {
        const from = performance.now();
        const response = await fetch(
          `http://127.0.0.1:${port}/provider/v1/messages`,
          {
            method: "POST",
            headers: { "x-api-key": token },
            body: JSON.stringify({
              model: "m-call",
              max_tokens: 64,
              messages: [],
            }),
          },
        );
        if (!response.ok || response.body === null)
          throw new Error(
            `${name}: ${response.status} ${await response.text()}`,
          );
        let first = 0;
        for await (const _ of response.body) first ||= performance.now() - from;
        return { first, whole: performance.now() - from };
      },
      stop: () => {
        child.kill();
        fakes.stop();
      },
    };
  };
  const sides = [
    await start("기록 앞(main)", before),
    await start("기록함", HERE),
    await start(
      "기록이 500으로 실패",
      HERE,
      () => new Response(null, { status: 500 }),
    ),
    await start("기록에 답이 없음", HERE, () => new Promise(() => {})),
  ];
  const quantile = (values: number[], p: number) =>
    (
      [...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1] ??
      Number.NaN
    ).toFixed(1);
  const lines: string[] = [];
  const say = (line: string) => {
    lines.push(line);
    console.log(line);
  };
  const table = async (
    title: string,
    rounds: number,
    round: (
      call: (typeof sides)[number]["call"],
    ) => ReturnType<(typeof sides)[number]["call"]>[],
  ) => {
    const seen = sides.map(() => ({
      first: [] as number[],
      whole: [] as number[],
    }));
    for (let run = -5; run < rounds; run += 1) {
      for (const [index, side] of sides.entries()) {
        for (const { first, whole } of await Promise.all(round(side.call))) {
          if (run < 0) continue;
          seen[index]?.first.push(first);
          seen[index]?.whole.push(whole);
        }
      }
    }
    say(`### ${title}`);
    say("");
    say(
      "| proxy | 부른 수 | 첫 바이트 p50 | p95 | 끝까지 p50 | p95 | 받은 기록 |",
    );
    say("|---|---:|---:|---:|---:|---:|---:|");
    for (const [index, side] of sides.entries()) {
      const { first, whole } = seen[index] ?? { first: [], whole: [] };
      const ids = new Set(side.fakes.calls.map((call) => call.exchange_id));
      say(
        `| ${side.name} | ${first.length} | ${quantile(first, 0.5)} | ${quantile(first, 0.95)} | ${quantile(whole, 0.5)} | ${quantile(whole, 0.95)} | ${ids.size} |`,
      );
    }
    say("");
  };
  try {
    await table("하나씩", RUNS, (call) => [call()]);
    await table(`${TOGETHER}개를 함께`, BURSTS, (call) =>
      Array.from({ length: TOGETHER }, () => call()),
    );
    // Let the records still waiting go, and count them all.
    await Bun.sleep(3_000);
    for (const { name, fakes } of sides) {
      const ids = new Set(fakes.calls.map((call) => call.exchange_id));
      say(`- ${name}: 끝난 뒤 3초까지 받은 기록 ${ids.size}`);
    }
  } finally {
    for (const side of sides) side.stop();
    await writeFile(out, `${lines.join("\n")}\n`);
  }
}
