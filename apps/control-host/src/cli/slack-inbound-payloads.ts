import { refuseRemovedCommand } from "./removed-command.ts";

refuseRemovedCommand(
  "There is nothing to run instead: the payload of a Slack event is cleared once it is processed, and the reconciler clears the ones an earlier release kept.",
);
