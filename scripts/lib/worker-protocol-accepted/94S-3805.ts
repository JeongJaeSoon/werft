import type { Accepted } from "../worker-protocol-accepted.ts";

const TURN = "conversation-runtime/next-turn response";

export default [
  `  ${TURN} $.turn<0>.memory_folders: the receiver refuses this key (additionalProperties: false)`,
  // memoryPathSchema's own checks, on the paths in that key.
  ...["57aaae1646abed70", "f4e480b535cb30bd", "b009782f19137028"].map(
    (check) =>
      `${TURN}: code-only check $.turn.memory_folders.files[].path refine ${check} is new or changed; JSON Schema cannot show what it accepts`,
  ),
].map((problem) => ({
  problem,
  why: "handed only to a runtime that names it in takes",
  proof: "packages/platform/src/conversations/conversation-turns.test.ts",
})) satisfies Accepted[];
