import {
  agentIdParamsSchema,
  agentSkillListSchema,
  agentSkillParamsSchema,
  putSkillAttachmentRequestSchema,
  putSkillDefaultInstallRequestSchema,
  registerSkillRequestSchema,
  registerSkillResponseSchema,
  revertSkillResponseSchema,
  reviewSkillVersionRequestSchema,
  SKILL_UPLOAD_BODY_MAX_BYTES,
  skillAttachmentResponseSchema,
  skillDefaultInstallResponseSchema,
  skillListSchema,
  skillNameParamsSchema,
  skillVersionChangeResponseSchema,
  skillVersionFilesSchema,
  skillVersionParamsSchema,
} from "@werft-ai/contracts";
import type { SkillService } from "@werft-ai/platform";
import type { Context } from "hono";
import { z } from "zod";
import {
  type ApiEnvironment,
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../../app.ts";
import { mapped, requireParams } from "../../errors.ts";

// Only matched so a client still sending the removed mode is told what to send.
const removedOptionalModeSchema = z
  .object({ mode: z.literal("optional") })
  .loose();

async function attachmentBody(context: Context<ApiEnvironment>) {
  const body = await parseJsonBody(
    context,
    z.union([putSkillAttachmentRequestSchema, removedOptionalModeSchema]),
  );
  if (body.mode === "optional") {
    throw new ApiHttpError(
      400,
      "BAD_REQUEST",
      'Mode "optional" was removed: a skill is on or off for an agent. Send "required" to give the skill, on the workspace for every agent or on each agent that uses it.',
      false,
      undefined,
      { reason_code: "skill_mode_removed" },
    );
  }
  return body;
}

export function registerSkillRoutes(router: ApiRouter, service: SkillService) {
  apiRoute(router, "listSkills", async (context) => {
    const listed = await mapped(() => service.list(context.get("caller")));
    return jsonWithSchema(context, skillListSchema, listed);
  });

  apiRoute(router, "registerSkill", async (context) => {
    const body = await parseJsonBody(
      context,
      registerSkillRequestSchema,
      SKILL_UPLOAD_BODY_MAX_BYTES,
    );
    const registered = await mapped(() =>
      service.register(context.get("caller"), body),
    );
    return jsonWithSchema(
      context,
      registerSkillResponseSchema,
      registered,
      registered.outcome === "registered" ? 201 : 200,
    );
  });

  apiRoute(router, "revertSkill", async (context) => {
    const params = requireParams(context, skillNameParamsSchema);
    const reverted = await mapped(() =>
      service.revert(context.get("caller"), params.name),
    );
    return jsonWithSchema(context, revertSkillResponseSchema, reverted);
  });

  apiRoute(router, "getSkillVersionFiles", async (context) => {
    const params = requireParams(context, skillVersionParamsSchema);
    const files = await mapped(() =>
      service.files(context.get("caller"), params.id),
    );
    return jsonWithSchema(context, skillVersionFilesSchema, files);
  });

  apiRoute(router, "reviewSkillVersion", async (context) => {
    const params = requireParams(context, skillVersionParamsSchema);
    const body = await parseJsonBody(context, reviewSkillVersionRequestSchema);
    const reviewed = await mapped(() =>
      service.review(context.get("caller"), params.id, body),
    );
    return jsonWithSchema(context, skillVersionChangeResponseSchema, reviewed);
  });

  apiRoute(router, "archiveSkillVersion", async (context) => {
    const params = requireParams(context, skillVersionParamsSchema);
    const archived = await mapped(() =>
      service.archive(context.get("caller"), params.id),
    );
    return jsonWithSchema(context, skillVersionChangeResponseSchema, archived);
  });

  apiRoute(router, "putWorkspaceSkillAttachment", async (context) => {
    const params = requireParams(context, skillNameParamsSchema);
    const body = await attachmentBody(context);
    const attached = await mapped(() =>
      service.putWorkspaceAttachment(context.get("caller"), params.name, body),
    );
    return jsonWithSchema(context, skillAttachmentResponseSchema, attached);
  });

  apiRoute(router, "putSkillDefaultInstall", async (context) => {
    const params = requireParams(context, skillNameParamsSchema);
    const body = await parseJsonBody(
      context,
      putSkillDefaultInstallRequestSchema,
    );
    const saved = await mapped(() =>
      service.putDefaultInstall(context.get("caller"), params.name, body),
    );
    return jsonWithSchema(context, skillDefaultInstallResponseSchema, saved);
  });

  apiRoute(router, "deleteWorkspaceSkillAttachment", async (context) => {
    const params = requireParams(context, skillNameParamsSchema);
    const detached = await mapped(() =>
      service.deleteWorkspaceAttachment(context.get("caller"), params.name),
    );
    return jsonWithSchema(context, skillAttachmentResponseSchema, detached);
  });

  apiRoute(router, "listAgentSkills", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const listed = await mapped(() =>
      service.listAgent(context.get("caller"), params.id),
    );
    return jsonWithSchema(context, agentSkillListSchema, listed);
  });

  apiRoute(router, "putAgentSkillAttachment", async (context) => {
    const params = requireParams(context, agentSkillParamsSchema);
    const body = await attachmentBody(context);
    const attached = await mapped(() =>
      service.putAgentAttachment(
        context.get("caller"),
        params.id,
        params.name,
        body,
      ),
    );
    return jsonWithSchema(context, skillAttachmentResponseSchema, attached);
  });

  apiRoute(router, "deleteAgentSkillAttachment", async (context) => {
    const params = requireParams(context, agentSkillParamsSchema);
    const detached = await mapped(() =>
      service.deleteAgentAttachment(
        context.get("caller"),
        params.id,
        params.name,
      ),
    );
    return jsonWithSchema(context, skillAttachmentResponseSchema, detached);
  });
}
