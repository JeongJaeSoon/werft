import type { SessionExtension } from "@werft-ai/contracts";
import type { SessionAttachment } from "../mcp/session-attachments.ts";

/** A skill the session pinned when it started, as the worker loads it. */
export type AttachedSkill = Pick<
  SessionExtension,
  "name" | "digest" | "scope"
> & {
  pluginName?: string;
};

export function attachedSkills(
  attachments: readonly SessionAttachment[],
): AttachedSkill[] {
  return attachments.flatMap((attachment) =>
    attachment.kind === "skill" ? [attachment.skill] : [],
  );
}
