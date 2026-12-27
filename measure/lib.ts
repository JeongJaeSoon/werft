import { appendFile } from "node:fs/promises";
import { $ } from "bun";

export type Side = "before" | "after";
export const SIDES: Side[] = ["before", "after"];
const temp = process.env.RUNNER_TEMP!;

export type Stack = {
  agentId: string;
  api: string;
  auth: Record<string, string>;
  cookie: string;
  project: string;
  postgres: string;
};

async function stackOf(side: Side): Promise<Stack> {
  const raw = await Bun.file(`${temp}/${side}.json`).json();
  const postgres = (
    await $`docker ps -q --filter label=com.docker.compose.project=${raw.project} --filter label=com.docker.compose.service=postgres`.text()
  ).trim();
  return {
    agentId: raw.agentId,
    api: raw.apiUrl,
    auth: {
      authorization: `Bearer ${raw.apiKey}`,
      "content-type": "application/json",
    },
    cookie: raw.approveCookie,
    project: raw.project,
    postgres,
  };
}

export const stacks: Record<Side, Stack> = {
  before: await stackOf("before"),
  after: await stackOf("after"),
};

export async function query(stack: Stack, statement: string) {
  return (
    await $`docker exec ${stack.postgres} psql -U postgres -d sessions -At -c ${statement}`.text()
  ).trim();
}

/** Before and after in turn, the first of the two swapped every round. */
export async function inTurn(
  rounds: number,
  step: (side: Side, round: number) => Promise<void>,
) {
  for (let round = 0; round < rounds; round++) {
    for (const side of round % 2 ? [...SIDES].reverse() : SIDES) {
      await step(side, round);
    }
  }
}

export function stats(values: number[]) {
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  const p50 = v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
  return { n: v.length, p50: Math.round(p50), max: Math.round(v.at(-1)!) };
}

export async function say(line: string) {
  console.log(line);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) await appendFile(summary, `${line}\n`);
}

export type Sample = { side: Side; what: string; ms: number };

/** One row for each measure. */
export async function table(title: string, samples: Sample[]) {
  await say(`\n### ${title}\n`);
  await say("| what | before p50 / max (n) | after p50 / max (n) |");
  await say("| --- | --- | --- |");
  for (const what of new Set(samples.map((s) => s.what))) {
    const cells = SIDES.map((side) => {
      const ms = samples
        .filter((s) => s.side === side && s.what === what)
        .map((s) => s.ms);
      if (ms.length === 0) return "none";
      const r = stats(ms);
      return `${r.p50} / ${r.max} (${r.n})`;
    });
    await say(`| ${what} | ${cells.join(" | ")} |`);
  }
}

export const keep = (name: string, value: unknown) =>
  Bun.write(`${temp}/results/${name}.json`, JSON.stringify(value, null, 1));
