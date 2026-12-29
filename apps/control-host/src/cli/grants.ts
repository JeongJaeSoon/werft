import { refuseRemovedCommand } from "./removed-command.ts";

refuseRemovedCommand(
  "A workspace owner stops a session with POST /v1/workspace/sessions/{session_id}/execution-revocation and lifts any such stop, one this command made too, with POST /v1/workspace/sessions/{session_id}/execution-restore.",
);
