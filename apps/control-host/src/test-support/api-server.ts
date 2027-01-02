// Test fixtures only: the API as an installation runs it, over one PGlite.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { servePGlite } from "@werft-ai/testkit/pglite-wire";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { bucketServer } from "../testing/bucket-server.ts";

const LISTENING = /"API listening".*?"port":(\d+)/;

/** For the one listener that takes no 0. */
function unusedPort(): number {
  const taken = Bun.serve({ port: 0, fetch: () => new Response() });
  const { port } = taken;
  void taken.stop(true);
  return port as number;
}

export type ApiServer = Awaited<ReturnType<typeof startApiServer>>;

export async function startApiServer() {
  const client = await migratedPGlite();
  const database = await servePGlite(client);
  const bucket = bucketServer(true);
  const server = Bun.spawn([process.execPath, "run", "src/main.ts", "api"], {
    cwd: join(import.meta.dir, "..", ".."),
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...bucket.environment,
      CHECKPOINT_OBJECT_PROTECTION: "unversioned",
      CHECKPOINT_OBJECT_ENCRYPTION_CHECK: "warn",
      DATABASE_URL: database.url,
      EXECUTION_SLOT_LIMIT: "10",
      SESSION_COST_LIMIT_USD: "25",
      STORAGE_LIMIT_BYTES: "1073741824",
      PORT: "0",
      INTERNAL_API_PORT: "0",
      TRACE_INGEST_PORT: String(unusedPort()),
      CONSOLE_ORIGIN: "https://console.example.invalid",
      PACKAGE_ADVISORIES_URL: "https://127.0.0.1:1/",
      PLATFORM_SECRET_KEY: randomBytes(32).toString("hex"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  let said = "";
  let listens = false;
  const { promise: url, resolve, reject } = Promise.withResolvers<string>();
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      if (listens) continue;
      said += decoder.decode(chunk, { stream: true });
      const port = LISTENING.exec(said)?.[1];
      if (!port) continue;
      listens = true;
      resolve(`http://127.0.0.1:${port}`);
    }
  };
  void Promise.all([read(server.stdout), read(server.stderr)]).then(() =>
    reject(new Error(`the API did not start:\n${said}`)),
  );
  const pool = new Pool({ connectionString: database.url, max: 1 });
  return {
    url: await url,
    db: drizzle(pool, { schema }) as Database,
    async close() {
      server.kill();
      await server.exited;
      await pool.end();
      database.close();
      await bucket.stop();
      await client.close();
    },
  };
}
