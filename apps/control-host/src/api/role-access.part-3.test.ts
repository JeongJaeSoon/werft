import { servePGlite } from "@werft-ai/testkit/pglite-wire";
import { testRoles } from "../testing/role-answers.ts";

testRoles(servePGlite, ["teamMember"], ["member"], ["guest"]);
