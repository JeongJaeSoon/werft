// argv: database, port. The agent list of this checkout over HTTP.
import * as schema from "@werft-ai/db";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import { drizzle } from "drizzle-orm/node-postgres";
import { createApiPool } from "../src/api/pool.ts";
import { appOn } from "./app.ts";

const [database, port] = process.argv.slice(2);
const pool = createApiPool(
  `postgresql://postgres@127.0.0.1:5432/${database}`,
  new StructuredLogger({ sinks: [new MemoryLogSink()] }),
);
const app = appOn(drizzle(pool, { schema }));
Bun.serve({
  port: Number(port),
  hostname: "127.0.0.1",
  idleTimeout: 120,
  fetch: (request) => app.fetch(request),
});
console.log("up", database);
