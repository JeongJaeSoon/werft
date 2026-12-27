// One finished session on each stack, for seed-scale.sql to copy.
import { scripted } from "../tests/e2e/client.ts";
import { SIDES, stacks } from "./lib.ts";

for (const side of SIDES) {
  const { api, auth, agentId } = stacks[side];
  const made = await fetch(`${api}/v1/sessions`, {
    method: "POST",
    headers: { ...auth, "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({
      agent_id: agentId,
      message: scripted("template", [], "done"),
    }),
  });
  if (made.status !== 201) throw new Error(`POST ${made.status}`);
  const { session_id } = (await made.json()) as { session_id: string };
  for (let i = 0; ; i++) {
    const read = await fetch(`${api}/v1/sessions/${session_id}`, {
      headers: auth,
    });
    if (((await read.json()) as { status: string }).status === "idle") break;
    if (i > 200) throw new Error(`${side}: the session never finished`);
    await Bun.sleep(500);
  }
}
