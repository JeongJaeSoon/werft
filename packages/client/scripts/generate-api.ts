import { renameSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import openapiTS, { astToString } from "openapi-typescript";

const OPENAPI_DOCUMENT = join(import.meta.dir, "../../../docs/openapi.json");
const GENERATED_SCHEMA = join(import.meta.dir, "..", "src", "schema.gen.ts");

const HEADER = `// Generated from docs/openapi.json by \`bun run api:generate\`.
// Do not edit by hand.

`;

const ast = await openapiTS(pathToFileURL(OPENAPI_DOCUMENT));
// Moved into place whole: another process may be reading it.
await Bun.write(
  `${GENERATED_SCHEMA}.${process.pid}`,
  HEADER + astToString(ast),
);
renameSync(`${GENERATED_SCHEMA}.${process.pid}`, GENERATED_SCHEMA);
