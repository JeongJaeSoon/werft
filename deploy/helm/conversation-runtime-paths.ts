// render-check's copy of the paths the runtime enrolls on and the operator's
// socket. Importing them from contracts and control-host would put both
// packages in the helm-chart job's paths; tests/images.test.ts keeps these
// equal to the sources.
export const ENROLL_AUDIENCE = "werft-conversation-runtime";
export const ENROLL_SOCKET = "/run/werft-conversation-runtime/enroll.sock";
export const ENROLL_TOKEN_PATH =
  "/var/run/secrets/werft/conversation-runtime/token";
export const OPERATOR_TURN_SOCKET = "/tmp/werft-conversation-turns.sock";
