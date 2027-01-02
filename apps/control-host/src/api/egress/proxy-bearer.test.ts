import { describe, expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import { fakeRandom } from "@werft-ai/testkit/secret-shapes";
import {
  apiInstallationProfile,
  COMPOSE_DEFAULT_SECRETS,
} from "../../installation-profile.ts";
import {
  COMPONENT_ADDRESSES_PATH,
  createComponentAddressHandler,
} from "../installation/component-addresses.ts";
import { createProxyAddressReader } from "../installation/proxy-addresses.ts";
import {
  PACKAGE_SECURITY_PATHS,
  routePackageSecurity,
} from "../routes/package-security/proxy-reports.ts";
import {
  createEgressAccessHandler,
  EGRESS_ACCESSES_PATH,
} from "./egress-accesses.ts";
import {
  createEgressAuthorizer,
  EGRESS_AUTHORIZER_PATH,
  egressAuthorizerConfigFromEnv,
} from "./egress-authorizer.ts";
import {
  createEgressConnectionRequestHandler,
  EGRESS_CONNECTION_REQUEST_PATH,
} from "./egress-connection-request.ts";
import {
  createEgressDenialHandler,
  EGRESS_DENIALS_PATH,
} from "./egress-denials.ts";
import {
  createEgressForwardHandler,
  EGRESS_FORWARD_PATH,
} from "./egress-forward.ts";
import { createEgressLeafHandler, EGRESS_LEAF_PATH } from "./egress-leaf.ts";
import { createEgressLogHandler, EGRESS_LOGS_PATH } from "./egress-logs.ts";
import {
  createEgressRequestEndsHandler,
  EGRESS_REQUEST_ENDS_PATH,
} from "./egress-request-ends.ts";
import {
  ENVIRONMENT_PROXY_PATHS,
  routeEnvironmentWitnesses,
} from "./environment-witnesses.ts";
import type { ProxyToken } from "./proxy-bearer.ts";
import {
  createToldErrorsHandler,
  EGRESS_TOLD_ERRORS_PATH,
} from "./told-errors.ts";

const present = fakeRandom("present proxy token", 48);
const previous = fakeRandom("previous proxy token", 48);
const other = fakeRandom("another proxy token", 48);

type Handler = (request: Request) => Promise<Response>;
// No request here gets past the bearer with a body a handler takes, so none
// of them reaches what it was given.
const unused = undefined as never;
const logger = createLogger({ sinks: [] });

const HANDLERS: readonly [string, (token: ProxyToken) => Handler][] = [
  [
    EGRESS_AUTHORIZER_PATH,
    (token) => createEgressAuthorizer({ gateway: unused, logger, token }),
  ],
  [
    EGRESS_ACCESSES_PATH,
    (token) => createEgressAccessHandler({ add: unused, logger, token }),
  ],
  [
    EGRESS_CONNECTION_REQUEST_PATH,
    (token) =>
      createEgressConnectionRequestHandler({ answer: unused, logger, token }),
  ],
  [
    EGRESS_DENIALS_PATH,
    (token) => createEgressDenialHandler({ record: unused, logger, token }),
  ],
  [
    EGRESS_FORWARD_PATH,
    (token) => createEgressForwardHandler({ service: unused, logger, token }),
  ],
  [
    EGRESS_LEAF_PATH,
    (token) => createEgressLeafHandler({ sign: unused, logger, token }),
  ],
  [
    EGRESS_LOGS_PATH,
    (token) =>
      createEgressLogHandler({
        lines: { wanted: () => false, write: unused },
        logger,
        token,
      }),
  ],
  [
    EGRESS_REQUEST_ENDS_PATH,
    (token) => createEgressRequestEndsHandler({ end: unused, logger, token }),
  ],
  ...Object.values(ENVIRONMENT_PROXY_PATHS).map(
    (path): [string, (token: ProxyToken) => Handler] => [
      path,
      (token) => routeEnvironmentWitnesses({ logger, token } as never, unused),
    ],
  ),
  [
    EGRESS_TOLD_ERRORS_PATH,
    (token) => createToldErrorsHandler({ keep: unused, logger, token }),
  ],
  [
    COMPONENT_ADDRESSES_PATH,
    (token) => createComponentAddressHandler({ record: unused, logger, token }),
  ],
  [
    PACKAGE_SECURITY_PATHS.holds,
    (token) => routePackageSecurity({ logger, token } as never, unused),
  ],
];

/** Each of `bearers` as `handler` answers it: refused for it, or not. */
const refused = (handler: Handler, path: string, bearers: readonly string[]) =>
  Promise.all(
    bearers.map(async (bearer) => {
      const response = await handler(
        new Request(new URL(path, "http://api.example"), {
          method: "POST",
          headers: { authorization: `Bearer ${bearer}` },
          body: "not a question",
        }),
      );
      return response.status === 401;
    }),
  );

describe("[보안] the egress proxy's token while it is changed", () => {
  test.each(HANDLERS)(
    "%s takes both values, and no other",
    async (path, handlerOf) => {
      expect(
        await refused(handlerOf([present, previous]), path, [
          present,
          previous,
          other,
          "",
          `${present}${previous}`,
        ]),
      ).toEqual([false, false, true, true, true]);
    },
  );

  test.each(HANDLERS)(
    "%s takes the present value alone once the previous one is removed",
    async (path, handlerOf) => {
      expect(
        await refused(handlerOf(present), path, [present, previous, other]),
      ).toEqual([false, true, true]);
    },
  );
});

describe("EGRESS_AUTHORIZER_TOKEN_PREVIOUS", () => {
  const env = {
    EGRESS_AUTHORIZER_PORT: "3100",
    EGRESS_AUTHORIZER_TOKEN: present,
  };

  test("is taken beside the token; unset or empty there is none", () => {
    expect(
      egressAuthorizerConfigFromEnv({
        ...env,
        EGRESS_AUTHORIZER_TOKEN_PREVIOUS: previous,
      })?.token,
    ).toEqual([present, previous]);
    for (const none of [undefined, ""]) {
      expect(
        egressAuthorizerConfigFromEnv({
          ...env,
          EGRESS_AUTHORIZER_TOKEN_PREVIOUS: none,
        })?.token,
      ).toBe(present);
    }
  });

  test("[보안] is refused when short, or the compose file's public default, without the value being said", () => {
    const short = previous.slice(0, 31);
    const refusal = (run: () => unknown): string => {
      try {
        run();
      } catch (error) {
        return String(error);
      }
      return "not refused";
    };
    const tooShort = refusal(() =>
      egressAuthorizerConfigFromEnv({
        ...env,
        EGRESS_AUTHORIZER_TOKEN_PREVIOUS: short,
      }),
    );
    expect(tooShort).toContain(
      "EGRESS_AUTHORIZER_TOKEN_PREVIOUS must be at least 32 characters",
    );
    expect(tooShort.includes(short)).toBe(false);

    const { egressAuthorizerToken } = COMPOSE_DEFAULT_SECRETS;
    const publicDefault = refusal(() =>
      apiInstallationProfile({
        ...env,
        EGRESS_AUTHORIZER_TOKEN_PREVIOUS: egressAuthorizerToken,
      }),
    );
    expect(publicDefault).toContain(
      "EGRESS_AUTHORIZER_TOKEN_PREVIOUS is the compose file's public default",
    );
    expect(publicDefault.includes(egressAuthorizerToken)).toBe(false);
  });
});

describe("asking a proxy for its addresses while the token is changed", () => {
  const ADDRESS = "127.0.0.1";

  /** A proxy that knows one value, and how often each was offered. */
  async function asking(token: ProxyToken, known: string) {
    const offered: string[] = [];
    const proxy = startFakeEgressAuthorizer(({ headers }) => {
      const bearer = headers.get("authorization");
      offered.push(
        bearer === `Bearer ${present}`
          ? "present"
          : bearer === `Bearer ${previous}`
            ? "previous"
            : "other",
      );
      return bearer === `Bearer ${known}`
        ? Response.json({ addresses: [ADDRESS] })
        : new Response(null, { status: 401 });
    });
    try {
      const read = createProxyAddressReader({
        port: Number(new URL(proxy.url).port),
        token,
      });
      return { said: await read([ADDRESS]), offered };
    } finally {
      proxy.stop();
    }
  }

  test("one not restarted yet is asked again with the previous value, and a restarted one is not", async () => {
    expect(await asking([present, previous], previous)).toEqual({
      said: [ADDRESS],
      offered: ["present", "previous"],
    });
    expect(await asking([present, previous], present)).toEqual({
      said: [ADDRESS],
      offered: ["present"],
    });
  });

  test("once the previous value is removed it is not offered", async () => {
    expect(await asking(present, previous)).toEqual({
      said: null,
      offered: ["present"],
    });
  });
});
