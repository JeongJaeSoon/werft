// Loaded before every `bun test` run (bunfig.toml `[test] preload`): tests read
// the files made from the API's definitions.
import { generateApi } from "../../scripts/generate-api.ts";

generateApi();
