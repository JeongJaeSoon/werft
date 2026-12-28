/**
 * Whether an installation's database takes the owner's password that is in
 * its settings now, for test-ops.sh
 *
 *   bun run scripts/lib/database-login.ts <port> < <render>
 *
 * <port> is the published port of the running postgres. <render> is
 * `docker compose config --format json`: it holds secrets, so it comes on
 * stdin and no value of it is printed. Exit 0 when the database takes the
 * password, 3 when it refuses it, 1 when it could not be asked.
 */

import { Client } from "pg";

export type DatabaseRender = {
  services: {
    postgres?: { environment?: Record<string, string | null> };
  };
};

const INVALID_PASSWORD = "28P01";

export async function databaseTakesPassword(
  render: DatabaseRender,
  port: number,
): Promise<boolean> {
  const environment = render.services.postgres?.environment ?? {};
  // From the host, as the other steps connect: inside the container the
  // image trusts every local connection whatever the password.
  const client = new Client({
    connectionTimeoutMillis: 5_000,
    database: environment.POSTGRES_DB ?? undefined,
    host: "127.0.0.1",
    password: environment.POSTGRES_PASSWORD ?? "",
    port,
    user: environment.POSTGRES_USER ?? undefined,
  });
  // One that drops after the answer is not a reason to fail.
  client.on("error", () => {});
  try {
    await client.connect();
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === INVALID_PASSWORD) return false;
    throw new Error(
      `could not log in to the database on port ${port}: ${(error as Error).message}`,
    );
  } finally {
    await client.end().catch(() => {});
  }
}

if (import.meta.main) {
  const render = (await Bun.stdin.json()) as DatabaseRender;
  if (!(await databaseTakesPassword(render, Number(process.argv[2]))))
    process.exit(3);
}
