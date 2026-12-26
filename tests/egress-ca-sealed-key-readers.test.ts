import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { EGRESS_CA_KEY_USE } from "../packages/db/src/sessions/egress-ca.ts";

// Walks every product source, so it sits here: a change anywhere under apps/
// or packages/ that starts reading the sealed key has to run it. Not seen: a
// whole-row select().from(egressCas) in another file, and raw SQL SELECT *.
describe("where the egress CA's sealed key is read", () => {
  const ROOT = join(import.meta.dir, "..");
  // Asks only whether any authority has a sealed key.
  const CUSTODY = "packages/db/src/secrets/key-custody.ts";
  const STORE = "packages/db/src/sessions/egress-ca.ts";
  const SCHEMA = "packages/db/src/sessions/schema-executions.ts";
  // Names every column there is, and reads none.
  const COLUMNS = "packages/db/src/testing/words-at-deletion.ts";

  async function productSources(): Promise<Map<string, string>> {
    const sources = new Map<string, string>();
    const glob = new Bun.Glob("{apps,packages}/*/**/*.{ts,tsx}");
    for await (const path of glob.scan({ cwd: ROOT })) {
      if (path.includes("node_modules/") || /\.test\.tsx?$/.test(path))
        continue;
      sources.set(path, await Bun.file(join(ROOT, path)).text());
    }
    return sources;
  }

  test("[보안] only the store names the sealed key columns, beside the schema that declares them", async () => {
    const naming: string[] = [];
    for (const [path, text] of await productSources()) {
      if (/\bkey(Nonce|Ciphertext)\b|\bkey_(nonce|ciphertext)\b/.test(text)) {
        naming.push(path);
      }
    }
    expect(naming.sort()).toEqual([CUSTODY, STORE, SCHEMA, COLUMNS]);
  }, 30_000);

  test("[보안] the derivation label is one constant, used in the store alone", async () => {
    const sources = await productSources();
    const using = [...sources]
      .filter(([, text]) => text.includes("EGRESS_CA_KEY_USE"))
      .map(([path]) => path);
    expect(using).toEqual([STORE]);
    expect(EGRESS_CA_KEY_USE).toBe("egress-ca");
    const literal = `"${EGRESS_CA_KEY_USE}"`;
    // Written out once, where the constant is; no other file that derives a
    // key writes it at all.
    const store = sources.get(STORE) ?? "";
    expect(store.split(literal).length - 1).toBe(1);
    expect(
      [...sources]
        .filter(
          ([, text]) =>
            /\b(derivedSecretKey|useKey|SealBinding)\b/.test(text) &&
            text.includes(literal),
        )
        .map(([path]) => path),
    ).toEqual([STORE]);
    // Sealing and opening both go under the one binding that names the
    // constant, for the key and for a key service, and nothing else does.
    expect(store.match(/\buse: EGRESS_CA_KEY_USE\b/g)?.length).toBe(2);
    expect(store.match(/\bEGRESS_CA_KEY_USE\b/g)?.length).toBe(3);
    expect(store.match(/\bkeys\.(seal|open)\(/g)?.length).toBe(2);
    expect(store.match(/\bkeys\.(seal|open)\(\s*bindingOf\(/g)?.length).toBe(2);
  }, 30_000);
});
