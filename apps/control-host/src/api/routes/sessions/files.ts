import {
  sessionFileParamsSchema,
  UPLOAD_NAME_HEADER,
  uploadFileResponseSchema,
} from "@werft-ai/contracts";
import {
  type MessageFileService,
  SessionServiceError,
} from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  bodyAsItComes,
  jsonWithSchema,
} from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";
import { downloadOf } from "./outputs.ts";

export function registerMessageFileRoutes(
  router: ApiRouter,
  service: MessageFileService,
) {
  apiRoute(router, "uploadFile", async (context) => {
    const declared = Number(context.req.header("content-length") ?? Number.NaN);
    const uploaded = await mapped(async () =>
      service.uploader(context.get("caller"), {
        name: decodedName(context.req.header(UPLOAD_NAME_HEADER)),
        bytes: Number.isSafeInteger(declared) ? declared : null,
      })(bodyAsItComes(context)),
    );
    return jsonWithSchema(context, uploadFileResponseSchema, uploaded, 201);
  });

  apiRoute(router, "downloadSessionFile", async (context) => {
    const params = requireParams(context, sessionFileParamsSchema);
    return downloadOf(
      context,
      await mapped(() =>
        service.open(context.get("caller"), params.id, params.file_id),
      ),
    );
  });
}

function decodedName(sent: string | undefined): string {
  try {
    return decodeURIComponent(sent ?? "");
  } catch {
    throw new SessionServiceError(
      "BAD_REQUEST",
      `${UPLOAD_NAME_HEADER} is not a percent-encoded name`,
    );
  }
}
