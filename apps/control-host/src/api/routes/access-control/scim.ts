import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { SCIM_BASE_PATH } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type { DirectoryPerson, LoginDirectoryStore } from "@werft-ai/platform";
import { storable } from "@werft-ai/system";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import {
  type ApiEnvironment,
  ApiHttpError,
  type ApiRouter,
  ingestThenStopClock,
  isStorageUnavailable,
} from "../../app.ts";
import {
  filterOf,
  patchedAccount,
  resourceOf,
  ScimError,
  wholeAccountOf,
} from "../../scim-user.ts";

const MESSAGES = "urn:ietf:params:scim:api:messages:2.0";
const PAGE_MAX = 100;

const isUuid = (value: string) => z.uuid().safeParse(value).success;

/**
 * Where a sign-in provider says which of its accounts are off (SCIM 2.0, RFC
 * 7644). It reads and changes the provider's own list and never a member, and
 * its token opens nothing else. The protocol names its own shapes and errors,
 * so it is no part of the API's document.
 */
export function registerScimRoutes(
  router: ApiRouter,
  deps: {
    store: Pick<
      LoginDirectoryStore,
      | "scimCaller"
      | "listPeople"
      | "findPerson"
      | "addPerson"
      | "changePerson"
      | "removePerson"
    >;
    consoleOrigin: string | null;
    logger: StructuredLogger;
  },
) {
  const { store } = deps;
  const scim = new OpenAPIHono<ApiEnvironment>({ strict: false });

  const answer = (
    context: Context<ApiEnvironment>,
    body: object,
    status: ContentfulStatusCode = 200,
  ) => {
    const accept = context.req.header("Accept") ?? "";
    const plain =
      accept.includes("application/json") && !accept.includes("scim+json");
    return context.body(JSON.stringify(body), status, {
      "Content-Type": plain ? "application/json" : "application/scim+json",
    });
  };
  const providerOf = (context: Context<ApiEnvironment>) =>
    context.req.param("provider_id") ?? "";
  const baseOf = (context: Context<ApiEnvironment>) =>
    `${deps.consoleOrigin ?? ""}${SCIM_BASE_PATH}/${providerOf(context)}`;
  const listOf = (total: number, resources: object[], startIndex = 1) => ({
    schemas: [`${MESSAGES}:ListResponse`],
    totalResults: total,
    startIndex,
    itemsPerPage: resources.length,
    Resources: resources,
  });
  const bodyOf = async (context: Context<ApiEnvironment>): Promise<unknown> => {
    try {
      return JSON.parse(await context.req.text(), storable);
    } catch {
      throw new ScimError(400, "The body is not JSON", "invalidValue");
    }
  };
  const personIn = (context: Context<ApiEnvironment>) => {
    const id = context.req.param("id") ?? "";
    if (!isUuid(id)) throw new ScimError(404, "No such user");
    return id;
  };
  const person = (
    context: Context<ApiEnvironment>,
    kept: DirectoryPerson | "taken" | "not_found" | null,
    status: 200 | 201 = 200,
  ) => {
    if (kept === "taken") {
      throw new ScimError(409, "Another user has this userName", "uniqueness");
    }
    if (kept === null || kept === "not_found") {
      throw new ScimError(404, "No such user");
    }
    return answer(context, resourceOf(kept, baseOf(context)), status);
  };

  // Ahead of the body, as every credential is; why it is refused is not said.
  scim.use("*", async (context, next) => {
    const token = /^Bearer (\S+)$/i.exec(
      context.req.header("Authorization") ?? "",
    )?.[1];
    if (
      token === undefined ||
      !isUuid(providerOf(context)) ||
      !(await store.scimCaller(
        providerOf(context),
        createHash("sha256").update(token).digest(),
      ))
    ) {
      context.header("WWW-Authenticate", "Bearer");
      throw new ScimError(401, "The token is not valid");
    }
    context.header("Cache-Control", "no-store");
    await next();
  });
  scim.use("*", ingestThenStopClock);

  scim.get("/ServiceProviderConfig", (context) => {
    const off = { supported: false };
    return answer(context, {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
      patch: { supported: true },
      bulk: { ...off, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: PAGE_MAX },
      changePassword: off,
      sort: off,
      etag: off,
      authenticationSchemes: [
        {
          type: "oauthbearertoken",
          name: "Bearer token",
          description: "The token the console shows once",
        },
      ],
    });
  });

  // Groups are not taken up. Okta's connection test still reads the list.
  scim.get("/Groups", (context) => answer(context, listOf(0, [])));

  scim.get("/Users", async (context) => {
    const whole = (name: string, otherwise: number) => {
      const given = Number.parseInt(context.req.query(name) ?? "", 10);
      if (Number.isNaN(given)) return otherwise;
      if (!Number.isSafeInteger(given)) {
        throw new ScimError(400, `${name} is not valid`, "invalidValue");
      }
      return given;
    };
    const startIndex = Math.max(1, whole("startIndex", 1));
    const { people, total } = await store.listPeople({
      providerId: providerOf(context),
      filter: filterOf(context.req.query("filter")),
      offset: startIndex - 1,
      limit: Math.min(PAGE_MAX, Math.max(0, whole("count", PAGE_MAX))),
    });
    const base = baseOf(context);
    return answer(
      context,
      listOf(
        total,
        people.map((one) => resourceOf(one, base)),
        startIndex,
      ),
    );
  });

  scim.post("/Users", async (context) =>
    person(
      context,
      await store.addPerson(
        providerOf(context),
        wholeAccountOf(await bodyOf(context)),
      ),
      201,
    ),
  );

  scim.get("/Users/:id", async (context) =>
    person(
      context,
      await store.findPerson(providerOf(context), personIn(context)),
    ),
  );

  scim.put("/Users/:id", async (context) => {
    const user = await bodyOf(context);
    return person(
      context,
      await store.changePerson(providerOf(context), personIn(context), (now) =>
        wholeAccountOf(user, now.active),
      ),
    );
  });

  scim.patch("/Users/:id", async (context) => {
    const changes = await bodyOf(context);
    return person(
      context,
      await store.changePerson(providerOf(context), personIn(context), (now) =>
        patchedAccount(now, changes),
      ),
    );
  });

  scim.delete("/Users/:id", async (context) => {
    if (!(await store.removePerson(providerOf(context), personIn(context)))) {
      throw new ScimError(404, "No such user");
    }
    return context.body(null, 204);
  });

  // Ahead of the API's own routes, which would ask this path for a login.
  scim.all("*", () => {
    throw new ScimError(404, "No such resource");
  });

  scim.onError((error, context) => {
    let told: { status: ContentfulStatusCode; message: string };
    if (error instanceof ApiHttpError) told = error;
    else {
      const unavailable = isStorageUnavailable(error);
      deps.logger[unavailable ? "warn" : "error"]("SCIM request failed", {
        error,
        method: context.req.method,
        provider_id: providerOf(context),
      });
      told = unavailable
        ? { status: 503, message: "Unavailable, retry later" }
        : { status: 500, message: "Internal server error" };
      if (unavailable) context.header("Retry-After", "1");
    }
    return answer(
      context,
      {
        schemas: [`${MESSAGES}:Error`],
        status: String(told.status),
        ...(error instanceof ScimError && { scimType: error.scimType }),
        detail: told.message,
      },
      told.status,
    );
  });

  router.route("/scim/v2/:provider_id", scim);
}
