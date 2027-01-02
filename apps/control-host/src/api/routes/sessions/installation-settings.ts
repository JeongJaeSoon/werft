import {
  createSettingsConnectionRequestSchema,
  discoverConnectionModelsResponseSchema,
  exportSettingsResponseSchema,
  importSettingsQuerySchema,
  importSettingsResponseSchema,
  listSettingsConnectionsResponseSchema,
  listSettingsModelPricesResponseSchema,
  SETTINGS_IMPORT_BODY_MAX_BYTES,
  setConnectionModelBillingRequestSchema,
  setConnectionModelsRequestSchema,
  setSettingsCredentialRequestSchema,
  settingsChangeResponseSchema,
  settingsConnectionImpactResponseSchema,
  settingsDocumentSchema,
  settingsExportCountsSchema,
  settingsIdParamsSchema,
  settingsTodoSchema,
} from "@werft-ai/contracts";
import type {
  SettingsConsoleService,
  SettingsTransferService,
} from "@werft-ai/platform";
import { z } from "zod";
import {
  type ApiRouter,
  apiRoute,
  callerTakingCopy,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { installationSettingsApi } from "../../definitions/sessions/installation-settings.ts";
import { serve } from "../../serve.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

/** A later version's file reads this far, for the refusal to say so. */
const settingsFileSchema = z.union([
  settingsDocumentSchema,
  z.looseObject({ version: z.number().int().min(3) }),
]);

export function registerInstallationSettingsRoutes(
  router: ApiRouter,
  settings: Pick<
    SettingsTransferService,
    "export" | "exportCounts" | "import" | "todo"
  >,
) {
  apiRoute(router, "countInstallationSettingsExport", async (context) => {
    const counts = await mapped(() =>
      settings.exportCounts(context.get("caller")),
    );
    return jsonWithSchema(context, settingsExportCountsSchema, counts);
  });

  apiRoute(router, "exportInstallationSettings", async (context) => {
    const exported = await mapped(() =>
      settings.export(callerTakingCopy(context)),
    );
    return jsonWithSchema(context, exportSettingsResponseSchema, exported);
  });

  apiRoute(router, "listInstallationSettingsTodo", async (context) => {
    const todo = await mapped(() => settings.todo(context.get("caller")));
    return jsonWithSchema(context, settingsTodoSchema, todo);
  });

  apiRoute(router, "importInstallationSettings", async (context) => {
    const query = requireQuery(context, importSettingsQuerySchema);
    const document = await parseJsonBody(
      context,
      settingsFileSchema,
      SETTINGS_IMPORT_BODY_MAX_BYTES,
    );
    const imported = await mapped(() =>
      settings.import(context.get("caller"), document, {
        dryRun: query.dry_run === "true",
        ...(query.skip_conflicts === "true" ? { skipConflicts: true } : {}),
        ...(query.digest === undefined ? {} : { digest: query.digest }),
      }),
    );
    return jsonWithSchema(context, importSettingsResponseSchema, imported);
  });
}

export function registerSettingsConsoleRoutes(
  router: ApiRouter,
  settings: SettingsConsoleService,
) {
  const { listSettingsRepositories } = installationSettingsApi;
  serve(
    router,
    { listSettingsRepositories },
    {
      listSettingsRepositories: ({ caller }) =>
        settings.listRepositories(caller),
    },
  );
  apiRoute(router, "listSettingsConnections", async (context) => {
    const listed = await mapped(() =>
      settings.listConnections(context.get("caller")),
    );
    return jsonWithSchema(
      context,
      listSettingsConnectionsResponseSchema,
      listed,
    );
  });
  apiRoute(router, "listSettingsModelPrices", async (context) => {
    const listed = await mapped(() =>
      settings.listModelPrices(context.get("caller")),
    );
    return jsonWithSchema(
      context,
      listSettingsModelPricesResponseSchema,
      listed,
    );
  });
  apiRoute(router, "getSettingsConnectionImpact", async (context) => {
    const { id } = requireParams(context, settingsIdParamsSchema);
    const impact = await mapped(() =>
      settings.connectionImpact(context.get("caller"), id),
    );
    return jsonWithSchema(
      context,
      settingsConnectionImpactResponseSchema,
      impact,
    );
  });

  apiRoute(router, "createSettingsConnection", async (context) => {
    const body = await parseJsonBody(
      context,
      createSettingsConnectionRequestSchema,
    );
    const made = await mapped(() =>
      settings.createConnection(context.get("caller"), body),
    );
    return jsonWithSchema(context, settingsChangeResponseSchema, made, 201);
  });
  apiRoute(router, "setSettingsConnectionCredential", async (context) => {
    const { id } = requireParams(context, settingsIdParamsSchema);
    const body = await parseJsonBody(
      context,
      setSettingsCredentialRequestSchema,
    );
    const changed = await mapped(() =>
      settings.setCredential(
        context.get("caller"),
        "connection",
        id,
        body.value,
      ),
    );
    return jsonWithSchema(context, settingsChangeResponseSchema, changed);
  });
  apiRoute(router, "disableSettingsConnection", async (context) => {
    const { id } = requireParams(context, settingsIdParamsSchema);
    const changed = await mapped(() =>
      settings.disable(context.get("caller"), "connection", id),
    );
    return jsonWithSchema(context, settingsChangeResponseSchema, changed);
  });

  apiRoute(router, "setSettingsRepositoryCredential", async (context) => {
    const { id } = requireParams(context, settingsIdParamsSchema);
    const body = await parseJsonBody(
      context,
      setSettingsCredentialRequestSchema,
    );
    const changed = await mapped(() =>
      settings.setCredential(
        context.get("caller"),
        "repository",
        id,
        body.value,
      ),
    );
    return jsonWithSchema(context, settingsChangeResponseSchema, changed);
  });

  apiRoute(router, "enableSettingsConnection", async (context) => {
    const { id } = requireParams(context, settingsIdParamsSchema);
    const changed = await mapped(() =>
      settings.enableConnection(context.get("caller"), id),
    );
    return jsonWithSchema(context, settingsChangeResponseSchema, changed);
  });

  apiRoute(router, "retrySettingsConnection", async (context) => {
    const { id } = requireParams(context, settingsIdParamsSchema);
    const changed = await mapped(() =>
      settings.retryConnection(context.get("caller"), id),
    );
    return jsonWithSchema(context, settingsChangeResponseSchema, changed);
  });

  apiRoute(router, "setSettingsConnectionModels", async (context) => {
    const { id } = requireParams(context, settingsIdParamsSchema);
    const body = await parseJsonBody(context, setConnectionModelsRequestSchema);
    const changed = await mapped(() =>
      settings.setConnectionModels(context.get("caller"), id, body),
    );
    return jsonWithSchema(context, settingsChangeResponseSchema, changed);
  });

  apiRoute(router, "setSettingsConnectionModelBilling", async (context) => {
    const { id } = requireParams(context, settingsIdParamsSchema);
    const body = await parseJsonBody(
      context,
      setConnectionModelBillingRequestSchema,
    );
    const changed = await mapped(() =>
      settings.setConnectionModelBilling(context.get("caller"), id, body),
    );
    return jsonWithSchema(context, settingsChangeResponseSchema, changed);
  });

  apiRoute(router, "discoverSettingsConnectionModels", async (context) => {
    const { id } = requireParams(context, settingsIdParamsSchema);
    const listed = await mapped(() =>
      settings.discoverConnectionModels(context.get("caller"), id),
    );
    return jsonWithSchema(
      context,
      discoverConnectionModelsResponseSchema,
      listed,
    );
  });
}
