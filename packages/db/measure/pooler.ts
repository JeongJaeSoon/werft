// The after stack's own API image, run once more behind PgBouncer.
import { $ } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import { say, stacks, stats } from "../../../measure/lib.ts";
import { withoutJit } from "../src/without-jit.ts";

const { project, cookie, postgres } = stacks.after;
const api = (
  await $`docker ps -q --filter label=com.docker.compose.project=${project} --filter label=com.docker.compose.service=api`.text()
).trim();
const [detail] = await $`docker inspect ${api}`.quiet().json();
const settings: Record<string, string> = Object.fromEntries(
  (detail.Config.Env as string[]).map((line) => [
    line.slice(0, line.indexOf("=")),
    line.slice(line.indexOf("=") + 1),
  ]),
);
const url = new URL(settings.DATABASE_URL!);
const port = (await $`docker port ${postgres} 5432`.text())
  .trim()
  .split(":")
  .at(-1)!;
const networks = Object.keys(detail.NetworkSettings.Networks);
const temp = process.env.RUNNER_TEMP!;

const names =
  "extra_float_digits,statement_timeout,lock_timeout,idle_in_transaction_session_timeout";
const setups = [
  {
    name: "Passes no connection setting on",
    ignore: `${names},options`,
    port: 6431,
  },
  { name: "Told each setting's name", ignore: names, port: 6432 },
];
await say("\n### Behind PgBouncer\n");
await say((await $`pgbouncer --version`.text()).split("\n")[0]!);

for (const setup of setups) {
  const dir = `${temp}/pgbouncer-${setup.port}`;
  await $`mkdir -p ${dir}`;
  await Bun.write(
    `${dir}/pgbouncer.ini`,
    [
      "[databases]",
      `sessions = host=127.0.0.1 port=${port} dbname=${url.pathname.slice(1)} user=${decodeURIComponent(url.username)} password=${decodeURIComponent(url.password)}`,
      "[pgbouncer]",
      "listen_addr = 0.0.0.0",
      `listen_port = ${setup.port}`,
      "unix_socket_dir =",
      "auth_type = any",
      "pool_mode = session",
      "default_pool_size = 80",
      "max_client_conn = 200",
      `ignore_startup_parameters = ${setup.ignore}`,
      `logfile = ${dir}/log`,
      `pidfile = ${dir}/pid`,
      "",
    ].join("\n"),
  );
  await $`pgbouncer -d ${dir}/pgbouncer.ini`.quiet();
  await Bun.sleep(1000);

  const connection = {
    host: "127.0.0.1",
    port: setup.port,
    user: "any",
    database: "sessions",
  };
  const asking = new Client({ ...connection, options: "-c jit=off" });
  asking.on("error", () => {});
  let option: string;
  try {
    await asking.connect();
    const { rows } = await asking.query("SHOW jit");
    option = `connects, and jit is ${rows[0].jit}`;
    await asking.end();
  } catch (error) {
    option = `refused: ${(error as Error).message}`;
  }
  const client = new Client(connection);
  await client.connect();
  const db = drizzle(client) as any;
  const jit = async (on: any) =>
    (await on.execute(sql`SHOW jit`)).rows[0].jit as string;
  const inside = await withoutJit(db, jit);
  const outside = await jit(db);
  await client.end();

  const name = `measure-pooler-${setup.port}`;
  const flags = Object.keys(settings).flatMap((key) => ["-e", key]);
  const entry: string[] = detail.Config.Entrypoint ?? [];
  const command = [...entry.slice(1), ...(detail.Config.Cmd ?? [])];
  await $`docker create --name ${name} --user ${detail.Config.User || "0"} --network ${networks[0]} --add-host pooler:host-gateway --volumes-from ${api} -p 127.0.0.1::3000 ${flags} ${entry[0] ? ["--entrypoint", entry[0]] : []} ${detail.Config.Image} ${command}`
    .env({
      ...process.env,
      ...settings,
      PATH: process.env.PATH!,
      HOME: process.env.HOME!,
      DATABASE_URL: `postgres://any@pooler:${setup.port}/sessions`,
    } as Record<string, string>)
    .quiet();
  for (const network of networks.slice(1))
    await $`docker network connect ${network} ${name}`.quiet();
  await $`docker start ${name}`.quiet();
  const published = (await $`docker port ${name} 3000`.text())
    .trim()
    .split("\n")[0]!
    .split(":")
    .at(-1);
  const at = `http://127.0.0.1:${published}`;
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    up = await fetch(`${at}/readyz`).then(
      (r) => r.ok,
      () => false,
    );
    if (!up) await Bun.sleep(1000);
  }

  await say(
    `\n**${setup.name}** (\`ignore_startup_parameters = ${setup.ignore}\`)\n`,
  );
  await say(`- startup option \`-c jit=off\`: ${option}`);
  await say(
    `- \`withoutJit\`: jit ${inside} in its transaction, ${outside} on the connection`,
  );
  await say(`- API ready: ${up}`);
  if (up) {
    for (const path of [
      "/v1/sessions/counts",
      "/v1/agents?limit=100&include=summary",
      "/v1/sessions?limit=50",
    ]) {
      const ms: number[] = [];
      let status = 0;
      for (let i = 0; i < 9; i++) {
        const began = performance.now();
        const response = await fetch(at + path, { headers: { cookie } });
        await response.arrayBuffer();
        status = response.status;
        if (i > 0) ms.push(performance.now() - began);
      }
      const s = stats(ms);
      await say(`- \`${path}\`: ${status}, ${s.p50} / ${s.max} ms (${s.n})`);
    }
  } else {
    const log = await $`docker logs ${name}`.nothrow().quiet();
    for (const line of `${log.stdout}${log.stderr}`
      .split("\n")
      .filter((l) => /error|unsupported/i.test(l))
      .slice(-5))
      console.log(line.slice(0, 400));
  }
  const refused = (await Bun.file(`${dir}/log`).text())
    .split("\n")
    .filter((line) => /unsupported/.test(line)).length;
  await say(`- startup packets PgBouncer refused: ${refused}`);
  await $`docker rm -f ${name}`.quiet();
}
