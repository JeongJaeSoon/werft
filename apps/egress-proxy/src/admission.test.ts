import { expect, test } from "bun:test";
import { DEFAULT_ADMISSION_WAIT_MS } from "./admission.ts";

test("work past the counts waits twenty seconds by default, the undecided hold's span", () => {
  expect(DEFAULT_ADMISSION_WAIT_MS).toBe(20_000);
});
