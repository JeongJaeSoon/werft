// The seed and the request on PGlite, to see that both work before a runner does.
import * as schema from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { appOn } from "./app.ts";
import { seed } from "./seed.ts";

const client = await migratedPGlite();
const db = drizzle(client, { schema });
const people = await seed(db as never, Number(process.argv[2] ?? 700)).catch(
  (error) => {
    console.log(
      String(error.cause?.message ?? error).slice(0, 400),
      String(error.query ?? "").slice(0, 200),
      error.cause?.where,
      error.cause?.detail,
    );
    process.exit(1);
  },
);
await client.exec("VACUUM ANALYZE");
const app = appOn(db as never);
for (const [who, cookie] of Object.entries(people)) {
  for (let i = 0; i < 2; i++) {
    const began = performance.now();
    const answer = await app.request("/v1/agents?include=summary&limit=100", {
      headers: { cookie },
    });
    const body = await answer.json();
    console.log(
      who,
      answer.status,
      Math.round(performance.now() - began),
      JSON.stringify(
        body.items?.map(
          (a) =>
            a.summary && [
              a.summary.session_count,
              a.summary.cost_usd,
              a.summary.awaiting_me_count,
              a.summary.running_count,
              a.summary.needs_input_count,
              a.summary.parked_wait_count,
            ],
        ) ?? body,
      ),
    );
  }
}
await client.close();
