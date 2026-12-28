// argv: the runner's temp folder, then the sides. Both versions on copies of
// one database, asked in turn. Then each person once more with every
// statement's times and plan written down.
import { mkdir } from "node:fs/promises";
import { $ } from "bun";

const [temp, ...sides] = process.argv.slice(2) as [string, ...string[]];
const out = `${temp}/results`;
await mkdir(out, { recursive: true });
const ROUNDS = 10;
const PLAIN = "/v1/agents?limit=100";
const SUMMARY = `${PLAIN}&include=summary`;
const psql = (database: string, text: string) =>
  $`docker exec -i measure-pg psql -U postgres -d ${database} -v ON_ERROR_STOP=1 -At -c ${text}`.text();
const p50 = (values: number[]) =>
  [...values].sort((a, b) => a - b)[values.length >> 1]!;
const add = (into: Record<string, number[]>, key: string, value: number) => {
  into[key] ??= [];
  into[key].push(value);
};

for (const size of [700, 50_000]) {
  await psql("postgres", `CREATE DATABASE seed_${size}`);
  const prepared =
    await $`bun apps/control-host/measure/prepare.ts seed_${size} ${size}`
      .cwd(`${temp}/before`)
      .text();
  const people: Record<string, string> = JSON.parse(
    prepared.trim().split("\n").at(-1)!,
  );
  const names = Object.keys(people);
  const ports: Record<string, number> = {};
  const servers = [];
  for (const [i, side] of sides.entries()) {
    await psql(
      "postgres",
      `CREATE DATABASE ${side}_${size} TEMPLATE seed_${size}`,
    );
    ports[side] = 7001 + i;
    servers.push(
      Bun.spawn(
        [
          "bun",
          "apps/control-host/measure/serve.ts",
          `${side}_${size}`,
          String(ports[side]),
        ],
        { cwd: `${temp}/${side}`, stdout: "inherit", stderr: "inherit" },
      ),
    );
  }
  await psql("postgres", "CHECKPOINT");
  const ask = async (side: string, who: string, path = SUMMARY) => {
    const began = performance.now();
    const answer = await fetch(`http://127.0.0.1:${ports[side]}${path}`, {
      headers: { cookie: people[who]! },
    });
    const body = await answer.text();
    if (!answer.ok) console.log(side, who, answer.status, body.slice(0, 300));
    return { ms: performance.now() - began, body };
  };
  for (const side of sides) {
    for (let i = 0; ; i++) {
      const up = await fetch(`http://127.0.0.1:${ports[side]}/`).then(
        () => true,
        () => false,
      );
      if (up) break;
      if (i > 120) throw new Error(`${side} never came up`);
      await Bun.sleep(500);
    }
  }
  const times: Record<string, number[]> = {};
  const bodies: Record<string, Set<string>> = {};
  for (let round = -2; round < ROUNDS; round++) {
    for (const who of names) {
      for (const side of round % 2 ? [...sides].reverse() : sides) {
        const { ms, body } = await ask(side, who);
        bodies[who] ??= new Set();
        bodies[who].add(body);
        const plain = await ask(side, who, PLAIN);
        if (round < 0) continue;
        add(times, `${who} ${side}`, ms);
        add(times, `${who} ${side} plain`, plain.ms);
      }
    }
  }
  console.log(`\n### ${size} sessions, ms, p50 / max of ${ROUNDS}\n`);
  console.log(
    `| who | ${sides.map((s) => `${s} | ${s}, no summary`).join(" | ")} | distinct answers |`,
  );
  console.log(`|${" --- |".repeat(sides.length * 2 + 2)}`);
  const cell = (key: string) =>
    `${Math.round(p50(times[key]!))} / ${Math.round(Math.max(...times[key]!))}`;
  for (const who of names) {
    console.log(
      `| ${who} | ${sides.map((s) => `${cell(`${who} ${s}`)} | ${cell(`${who} ${s} plain`)}`).join(" | ")} | ${bodies[who]!.size} |`,
    );
  }
  await Bun.write(`${out}/times-${size}.json`, JSON.stringify(times));
  // Equal answers say nothing where every figure is zero.
  for (const who of names) {
    const text = [...bodies[who]!].join("");
    const sum = (key: string) =>
      [...text.matchAll(new RegExp(`"${key}":(\\d+)`, "g"))].reduce(
        (total, [, n]) => total + Number(n),
        0,
      );
    console.log(
      `${who}: running ${sum("running_count")}, needs input ${sum("needs_input_count")}, parked ${sum("parked_wait_count")}`,
    );
  }

  for (const setting of [
    "auto_explain.log_min_duration = 0",
    "auto_explain.log_analyze = on",
    "log_min_duration_statement = 0",
  ]) {
    await psql("postgres", `ALTER SYSTEM SET ${setting}`);
  }
  await psql("postgres", "SELECT pg_reload_conf()");
  for (const side of sides) {
    // New connections, so that nothing is warm but the data.
    await psql(
      "postgres",
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${side}_${size}'`,
    );
    for (const who of names) {
      for (let i = 0; i < 2; i++) await ask(side, who).catch(() => undefined);
      const from = new Date().toISOString();
      await ask(side, who);
      await Bun.sleep(300);
      const log = await $`docker logs --since ${from} measure-pg`.quiet();
      await Bun.write(
        `${out}/plans-${size}-${side}-${who}.log`,
        log.stderr.toString(),
      );
    }
  }
  await psql("postgres", "ALTER SYSTEM RESET ALL");
  await psql("postgres", "SELECT pg_reload_conf()");
  for (const server of servers) server.kill();
}
process.exit(0);
