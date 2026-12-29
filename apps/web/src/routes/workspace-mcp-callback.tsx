import { useMutation } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Button } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { AuthPage } from "../components/auth-page.tsx";
import { mcpServerTitle } from "../components/mcp-server-mark.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { personalMcpRefusal } from "./linked-mcp.tsx";
import {
  type McpSignInSubject,
  markMcpSignIn,
  mcpSignInOf,
} from "./mcp-sign-in-mark.ts";
import { workspaceMcpRefusal } from "./workspace-mcp-servers.tsx";

const FROM = "/settings/workspace/mcp-servers/$serverId/callback";

type Answer = { code: string; state: string; iss?: string };

/** Finishes the sign-in as its subject's; answers with the server's name. */
async function completeSignIn(
  client: ApiClient,
  serverId: string,
  subject: McpSignInSubject | null,
  body: Answer,
): Promise<string> {
  if (subject === null) {
    const server = await unwrap(
      client.POST("/v1/workspace/mcp-servers/{id}/oauth/complete", {
        params: { path: { id: serverId } },
        body,
      }),
    );
    return mcpServerTitle(server);
  }
  if (subject.kind === "person") {
    const own = await unwrap(
      client.POST("/v1/linked-accounts/mcp-servers/{id}/oauth/complete", {
        params: { path: { id: serverId } },
        body,
      }),
    );
    return mcpServerTitle(own);
  }
  const answer = await unwrap(
    client.POST(
      "/v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/complete",
      { params: { path: { id: subject.id, server_id: serverId } }, body },
    ),
  );
  const connected = answer.servers.items.find(
    (item) => item.server_id === serverId.toLowerCase(),
  );
  return connected ? mcpServerTitle(connected) : "";
}

/**
 * Public, like the login callback: behind the session guard an expired
 * session would carry the code into the login page's redirect address.
 */
export function WorkspaceMcpCallback() {
  const { serverId } = useParams({ from: FROM });
  const search = useSearch({ from: FROM });
  // Taken once: the address loses its query on the first effect.
  const [given] = useState(search);
  // Read here, dropped in the effect: an initializer may run twice.
  const [subject] = useState(() => mcpSignInOf(serverId));
  const { t } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const started = useRef(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const { code, state, iss, error } = given;
  const complete = useMutation<string, ApiError, Answer>({
    // A 401 here is answered on this screen, not by the sign-in redirect.
    meta: { public: true },
    // The variables hold the code; keep them nowhere once the attempt ends.
    gcTime: 0,
    mutationFn: (body) => completeSignIn(client, serverId, subject, body),
    // No invalidation: out here the client has no query scope, and the list
    // keeps no stale time, so it reads the new connection when it mounts.
    onSuccess: async (name) => {
      if (subject === null) {
        await navigate({
          to: "/settings/workspace/mcp-servers",
          state: (previous) => ({ ...previous, workspaceMcpConnected: name }),
          replace: true,
        });
      } else if (subject.kind === "person") {
        await navigate({
          to: "/account",
          hash: "linked-accounts",
          state: (previous) => ({ ...previous, personalMcpConnected: name }),
          replace: true,
        });
      } else {
        await navigate({
          to: "/agents/$id",
          params: { id: subject.id },
          search: { tab: "connect" },
          state: (previous) => ({ ...previous, agentMcpConnected: name }),
          replace: true,
        });
      }
    },
    onError: setFailure,
  });
  const usable =
    error === undefined && code !== undefined && state !== undefined;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    markMcpSignIn(serverId, null);
    // The code is single-use; it must not stay in the address or history.
    void navigate({ to: ".", search: {}, replace: true });
    if (usable)
      complete.mutate(
        { code, state, ...(iss === undefined ? {} : { iss }) },
        // Detach the observer so gcTime 0 drops the attempt and its code.
        { onSettled: () => complete.reset() },
      );
  }, [
    navigate,
    complete.mutate,
    complete.reset,
    usable,
    code,
    state,
    iss,
    serverId,
  ]);

  const text =
    error !== undefined
      ? t("workspaceMcp.callback.denied", { code: error })
      : !usable
        ? t("workspaceMcp.callback.missing")
        : failure === null
          ? t("workspaceMcp.callback.working")
          : isApiError(failure, "UNAUTHORIZED")
            ? t("workspaceMcp.callback.signedOut")
            : subject?.kind === "person"
              ? personalMcpRefusal(t, failure)
              : workspaceMcpRefusal(t, failure, undefined);
  const done = !usable || failure !== null;
  return (
    <AuthPage title={t("workspaceMcp.callback.title")}>
      <output aria-live="polite">{text}</output>
      {done ? (
        <Button asChild variant="outline">
          {subject === null ? (
            <Link to="/settings/workspace/mcp-servers">
              {t("workspaceMcp.callback.back")}
            </Link>
          ) : subject.kind === "person" ? (
            <Link to="/account" hash="linked-accounts">
              {t("personalMcp.callbackBack")}
            </Link>
          ) : (
            <Link
              to="/agents/$id"
              params={{ id: subject.id }}
              search={{ tab: "connect" }}
            >
              {t("agentMcpConnection.callbackBack")}
            </Link>
          )}
        </Button>
      ) : null}
    </AuthPage>
  );
}
