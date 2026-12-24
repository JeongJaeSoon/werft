import { refuseRemovedCommand } from "./removed-command.ts";

refuseRemovedCommand(
  "Nothing was revoked. List and revoke conversation runtimes at /conversation-runtimes in the console, or GET /v1/conversation-runtime-tokens and POST /v1/conversation-runtime-tokens/{token_id}/revoke.",
);
