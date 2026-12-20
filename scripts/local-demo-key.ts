// scripts/local.sh demo-key hands this text to `bun -e` in fake-git: the
// demo owner's session cookie comes on stdin and the scopes by name, so
// neither is in any argv, and the key alone goes to stdout.
const api = process.env.DEMO_KEY_API || "http://api:3000";
const scopes = (process.env.DEMO_KEY_SCOPES ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const cookie = (await Bun.stdin.text()).trim();
const res = await fetch(`${api}/v1/api-keys`, {
  method: "POST",
  headers: {
    cookie,
    "content-type": "application/json",
    "idempotency-key": crypto.randomUUID(),
    "x-requested-with": "werft-web",
  },
  body: JSON.stringify({ kind: "personal", scopes }),
});
const body: {
  secret?: unknown;
  key?: { id?: string; expires_at?: string | null };
  error?: { code?: string };
} = await res.json().catch(() => ({}));
if (res.status !== 201 || typeof body.secret !== "string") {
  console.error(
    `the demo owner could not make a key (${res.status} ${body.error?.code ?? ""})`,
  );
  process.exit(1);
}
console.error(`key_id ${body.key?.id}`);
console.error(`expires_at ${body.key?.expires_at ?? "never"}`);
process.stdout.write(`${body.secret}\n`);

export {};
