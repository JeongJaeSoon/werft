/**
 * Saves a test stack's execution settings (Workspace settings > Runtime > Session rules)
 * as its owner, for what the stack needs other than the product's defaults.
 * The owner's session cookie comes on stdin, so it is in no argument. Fails
 * unless each value is saved as given.
 *
 *   <cookie> | bun scripts/lib/execution-settings.ts <api url> '{"worker_idle_sec":120}'
 */
const [apiUrl, document] = process.argv.slice(2);
if (!apiUrl || !document) {
  throw new Error("usage: execution-settings.ts <api url> <json>");
}
const values = JSON.parse(document) as Record<string, unknown>;
const cookie = (await Bun.stdin.text()).trim();
if (!cookie) throw new Error("no session cookie on stdin");
const response = await fetch(`${apiUrl}/v1/installation-config`, {
  method: "PATCH",
  headers: {
    cookie,
    "content-type": "application/json",
    "x-requested-with": "werft-web",
  },
  body: JSON.stringify(values),
});
const text = await response.text();
if (response.status !== 200) {
  throw new Error(
    `PATCH /v1/installation-config answered ${response.status}: ${text.slice(0, 200)}`,
  );
}
const entries = JSON.parse(text) as Record<
  string,
  { value?: unknown; saved?: boolean } | undefined
>;
for (const [key, value] of Object.entries(values)) {
  if (entries[key]?.saved !== true || entries[key]?.value !== value) {
    throw new Error(`${key} is not saved as ${JSON.stringify(value)}`);
  }
}
