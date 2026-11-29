import { expect, test } from "bun:test";
import { SURFACE_KIND_VALUES } from "../agents/surfaces.ts";
import { knownSurface, type OriginRef } from "./input-origin.ts";

test("a ref has no field to read outside the surface that made it", () => {
  const ref = { ts: "1792800000.000100" } as unknown as OriginRef;
  // @ts-expect-error: the place is the surface's to read, no one else's.
  expect(ref.ts).toBe("1792800000.000100");
});

test("a surface this build knows is itself, any other value none", () => {
  for (const surface of SURFACE_KIND_VALUES) {
    expect(knownSurface(surface)).toBe(surface);
  }
  for (const other of ["teams", "Slack", "", null, undefined, 1, {}]) {
    expect(knownSurface(other)).toBeNull();
  }
});
