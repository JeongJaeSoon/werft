import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type ApiDefinition, componentOf, schemaOf } from "./define.ts";
import { API } from "./index.ts";

describe("the API's definitions", () => {
  test("are each in one feature file, and index.ts takes every file", async () => {
    const ids: string[] = [];
    for (const file of new Bun.Glob("*/**/*.ts").scanSync(import.meta.dir))
      for (const api of Object.values(
        await import(join(import.meta.dir, file)),
      ))
        ids.push(...Object.keys(api as object));
    const { appApi } = await import("./app.ts");
    ids.push(...Object.keys(appApi));
    expect(ids.sort()).toEqual(Object.keys(API).sort());
  });

  test("describe a parameter of their own only where it has no other description", () => {
    const unused: string[] = [];
    for (const [id, definition] of Object.entries<ApiDefinition>(API)) {
      const shapes = [definition.params, definition.query].flatMap((schema) => {
        const found = schema && schemaOf(schema);
        return found && "shape" in found
          ? [found.shape as Record<string, { description?: string }>]
          : [];
      });
      for (const name of Object.keys(definition.parameters ?? {}))
        if (!shapes.some((shape) => shape[name] && !shape[name].description))
          unused.push(`${id} ${name}`);
    }
    expect(unused).toEqual([]);
  });

  test("give each path parameter a schema", () => {
    for (const [id, { path, params }] of Object.entries<ApiDefinition>(API))
      expect([id, Object.keys(params?.shape ?? {}).sort()]).toEqual([
        id,
        [...path.matchAll(/\{(\w+)\}/g)].map(([, name = ""]) => name).sort(),
      ]);
  });

  test("name a schema by its contracts export, or by the name given", () => {
    const named = Object.values<ApiDefinition>(API).flatMap(({ body }) =>
      body ? [componentOf(body)] : [],
    );
    expect(named).toContain("CreateTeamRequest");
    expect(named.filter((name) => /Schema$|^[a-z]/.test(name))).toEqual([]);
  });
});
