import { useMutation } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { WorkspaceMcpServer } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Code,
  ConfirmDialog,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  RowAction,
} from "@werft-ai/ui";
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
  readonly url_query?: string;
};

/** The settings file it came in left out what follows the `?`. */
const unfinished = ({ url }: WorkspaceMcpServer) => url.endsWith("?");

/** What an imported server still needs from a manager here. */
export function uncheckedState(server: WorkspaceMcpServer) {
  if (unfinished(server)) return "workspaceMcp.unchecked.address" as const;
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
  const [asking, setAsking] = useState<"token" | "address" | null>(null);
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
        setAsking(null);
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
        if (asking !== null) setError(text);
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
        setAsking(null);
        setHeld(body);
      },
      // The settled write and its token leave the mutation cache.
      onSettled: () => connect.reset(),
    });
  };
  const busy = leaving || signIn.isPending || connect.isPending;
  const ask =
    (what: "token" | "address") => (event: MouseEvent<HTMLButtonElement>) => {
      setOpener(event.currentTarget);
      onOutcome(null);
      setAsking(what);
    };

  return (
    <>
      {tokenOnly ? null : (
        <RowAction
          disabled={busy}
          aria-label={t("workspaceMcp.connectFor", { name })}
          busy={busy && t("workspaceMcp.connecting")}
          onClick={unfinished(server) ? ask("address") : () => run({})}
        >
          {t("workspaceMcp.connect")}
        </RowAction>
      )}
      {takesToken ? (
        <RowAction
          disabled={busy}
          aria-label={t(
            tokenOnly ? "workspaceMcp.connectFor" : "workspaceMcp.useTokenFor",
            { name },
          )}
          onClick={ask("token")}
        >
          {t(tokenOnly ? "workspaceMcp.connect" : "workspaceMcp.useToken")}
        </RowAction>
      ) : null}
      <FormDialog
        open={asking !== null}
        onOpenChange={(open) => {
          setError(null);
          if (!open) setAsking(null);
        }}
        pending={connect.isPending}
        opener={opener}
        title={t("workspaceMcp.connectFor", { name })}
        description={t(
          asking === "address"
            ? "workspaceMcp.unchecked.addressBody"
            : "workspaceMcp.unchecked.bearerBody",
        )}
        error={error}
        submitLabel={t("workspaceMcp.connect")}
        pendingLabel={t("workspaceMcp.connecting")}
        onSubmit={(form) =>
          run({
            ...(asking === "token" ? { token: String(form.get("token")) } : {}),
            ...(unfinished(server)
              ? { url_query: String(form.get("url_query")) }
              : {}),
          })
        }
      >
        {unfinished(server) ? (
          <Field>
            <FieldLabel>{t("workspaceMcp.unchecked.query")}</FieldLabel>
            <Input name="url_query" autoComplete="off" spellCheck={false} />
            <FieldDescription>
              {t("workspaceMcp.unchecked.queryHint", { address: server.url })}
            </FieldDescription>
          </Field>
        ) : null}
        {asking === "token" ? (
          <TokenInput
            label={t("workspaceMcp.register.token")}
            name="token"
            hint={t("workspaceMcp.register.tokenHint")}
          />
        ) : null}
      </FormDialog>
      <PrivateAddressDialog
        url={held === null ? null : server.url}
        busy={connect.isPending}
        onCancel={() => setHeld(null)}
        onConfirm={() => {
          if (held !== null) run({ ...held, acknowledge_private: true });
        }}
      />
    </>
  );
}

/** Asks whether the server at a private `url` is one the owner runs. */
export function PrivateAddressDialog({
  url,
  busy,
  onCancel,
  onConfirm,
}: {
  /** The address the server answered as private; null while there is none. */
  readonly url: string | null;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <ConfirmDialog
      open={url !== null}
      onOpenChange={(open) => (open ? null : onCancel())}
      title={t("workspaceMcp.private.title")}
      consequence={t("workspaceMcp.private.body", {
        address: url === null ? "" : new URL(url).host,
      })}
      target={
        <Code className="wrap-anywhere">{url?.split("?", 1)[0] ?? ""}</Code>
      }
      busy={busy}
      confirmLabel={t("workspaceMcp.private.confirm")}
      cancelLabel={t("common.cancel")}
      onConfirm={onConfirm}
    />
  );
}
