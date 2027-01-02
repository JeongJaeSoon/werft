import { servePGlite } from "@werft-ai/testkit/pglite-wire";
import { testRoles } from "../testing/role-answers.ts";

testRoles(
  servePGlite,
  ["read", "write", "approve", "recover", "control", "anonymous"],
  ["agentKey"],
  ["personalKey"],
  ["primary"],
);
