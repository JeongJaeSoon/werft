import { useMutation } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { WorkspaceMcpServer } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Code, ConfirmDialog, RowAction } from "@werft-ai/ui";
import { type MouseEvent, useState } from "react";
import { useRole } from "../auth/guard.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { markMcpSignIn } from "./mcp-sign-in-mark.ts";
import { FormDialog } from "./settings-entries.tsx";
import {
  TokenInput,
  useServerWrite,
  workspaceMcpRefusal,
} from "./workspace-mcp-servers.tsx";

/** The connect request, as the client takes it: an absent field is left out. */
type ConnectBody = {
  readonly acknowledge_private?: true;
  readonly token?: string;
};

/** What an imported server still needs from a manager here. */
export function uncheckedState(server: WorkspaceMcpServer) {
  if (server.accepted_auth_kinds?.includes("oauth"))
    return "workspaceMcp.unchecked.signIn" as const;
  if (server.accepted_auth_kinds?.includes("bearer"))
    return "workspaceMcp.unchecked.bearer" as const;
  return "workspaceMcp.unchecked.check" as const;
}

/**
 * [Connect] on an imported server: the address check, the confirmation of a
 * private one, then the sign-in or the token, as registering goes.
 */
export function ConnectImported({
  server,
  onOutcome,
}: {
  readonly server: WorkspaceMcpServer;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The request waiting on the private address confirmation.
  const [held, setHeld] = useState<ConnectBody | null>(null);
  const { name } = server;
  const accepted = server.accepted_auth_kinds ?? [];
  const workspaceOn =
    server.connection_layers?.includes("workspace") ?? accepted.length > 0;
  const takesToken = workspaceOn && accepted.includes("bearer");
  const takesOauth = accepted.includes("oauth");
  const tokenOnly = takesToken && !takesOauth;

  const [leaving, leaveFor] = useLeave();
  const signIn = useMutation<void, ApiError>({
    mutationFn: () =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          client.POST("/v1/workspace/mcp-servers/{id}/oauth/start", {
            params: { path: { id: server.id } },
          }),
        );
        markMcpSignIn(server.id, null);
        return authorization_url;
      }),
    onError: (refusal) =>
      onOutcome({
        kind: "error",
        text: workspaceMcpRefusal(t, refusal, role),
      }),
  });
  const connect = useServerWrite(
    (client, body: ConnectBody) =>
      unwrap(
        client.POST("/v1/workspace/mcp-servers/{id}/connect", {
          params: { path: { id: server.id } },
          body,
        }),
      ),
    {
      onDone: (answer) => {
        setAsking(false);
        setHeld(null);
        if (!answer.unchecked)
          onOutcome({
            kind: "notice",
            text: t("workspaceMcp.connected", { name }),
          });
        else if (
          answer.oauth?.dcr_supported === false &&
          !answer.oauth.client_id
        )
          onOutcome({
            kind: "notice",
            text: t("workspaceMcp.register.foundManual"),
          });
        else signIn.mutate(undefined);
      },
      onRefused: (text, refusal) => {
        if (reasonCode(refusal) === "private_address_unacknowledged") return;
        setHeld(null);
        if (asking) setError(text);
        else onOutcome({ kind: "error", text });
      },
    },
  );
  const run = (body: ConnectBody) => {
    onOutcome(null);
    setError(null);
    connect.mutate(body, {
      onError: (refusal) => {
        if (reasonCode(refusal) !== "private_address_unacknowledged") return;
        setAsking(false);
        setHeld(body);
      },
      // The settled write and its token leave the mutation cache.
      onSettled: () => connect.reset(),
    });
  };
  const busy = leaving || signIn.isPending || connect.isPending;
  const ask = (event: MouseEvent<HTMLButtonElement>) => {
    setOpener(event.currentTarget);
    onOutcome(null);
    setAsking(true);
  };

  return (
    <>
      {tokenOnly ? null : (
        <RowAction
          disabled={busy}
          aria-label={t("workspaceMcp.connectFor", { name })}
          onClick={() => run({})}
        >
          {t(busy ? "workspaceMcp.connecting" : "workspaceMcp.connect")}
        </RowAction>
      )}
      {takesToken ? (
        <RowAction
          disabled={busy}
          aria-label={t(
            tokenOnly ? "workspaceMcp.connectFor" : "workspaceMcp.useTokenFor",
            { name },
          )}
          onClick={ask}
        >
          {t(tokenOnly ? "workspaceMcp.connect" : "workspaceMcp.useToken")}
        </RowAction>
      ) : null}
      <FormDialog
        open={asking}
        onOpenChange={(open) => {
          setError(null);
          setAsking(open);
        }}
        pending={connect.isPending}
        opener={opener}
        title={t("workspaceMcp.connectFor", { name })}
        description={t("workspaceMcp.unchecked.bearerBody")}
        error={error}
        submitLabel={t("workspaceMcp.connect")}
        pendingLabel={t("workspaceMcp.connecting")}
        onSubmit={(form) => run({ token: String(form.get("token")) })}
      >
        <TokenInput
          label={t("workspaceMcp.register.token")}
          name="token"
          hint={t("workspaceMcp.register.tokenHint")}
        />
      </FormDialog>
      <ConfirmDialog
        open={held !== null}
        onOpenChange={(open) => (open ? null : setHeld(null))}
        title={t("workspaceMcp.private.title")}
        consequence={t("workspaceMcp.private.body", {
          address: new URL(server.url).host,
        })}
        target={<Code className="wrap-anywhere">{server.url}</Code>}
        busy={connect.isPending}
        confirmLabel={t("workspaceMcp.private.confirm")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          if (held !== null) run({ ...held, acknowledge_private: true });
        }}
      />
    </>
  );
}
