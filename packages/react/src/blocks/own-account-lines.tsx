import type { TurnSummary } from "@werft-ai/contracts";
import { Text } from "@werft-ai/ui";
import { useWerft } from "../provider.tsx";
import { useBlockText } from "./text.ts";

type OwnAccountUnused = NonNullable<TurnSummary["own_accounts_unused"]>[number];

/** By the account used in place of the one to be signed in to again. */
const SIGN_IN_AGAIN = {
  agent: "session.record.ownAccount.signInAgent",
  workspace: "session.record.ownAccount.signInWorkspace",
  none: "session.record.ownAccount.signIn",
} as const satisfies Record<OwnAccountUnused["used"], string>;

/** The words for one server; who is told no reason reads the account alone. */
export const ownAccountKey = ({ reason, used }: OwnAccountUnused) =>
  reason === "sign_in_again"
    ? SIGN_IN_AGAIN[used]
    : used === "workspace"
      ? "session.record.ownAccount.workspace"
      : "session.record.ownAccount.none";

/**
 * Under a turn's answer, the MCP servers it called on another account than the
 * person's own: a line for each reason and account, as under a Slack answer
 * (`ownAccountsUnusedText`), the last that asks to sign in with the way there.
 */
export function OwnAccountLines({
  unused,
}: {
  readonly unused: readonly OwnAccountUnused[];
}) {
  const { t } = useBlockText();
  const { renderLink } = useWerft();
  const lines = new Map<
    ReturnType<typeof ownAccountKey>,
    { servers: string[]; signIn: boolean }
  >();
  for (const one of unused) {
    const key = ownAccountKey(one);
    const line = lines.get(key) ?? {
      servers: [],
      signIn: one.reason === "sign_in_again",
    };
    line.servers.push(one.server);
    lines.set(key, line);
  }
  const linked = [...lines].filter(([, { signIn }]) => signIn).at(-1)?.[0];
  return [...lines].map(([key, { servers }]) => (
    <Text
      key={key}
      variant="meta"
      data-slot="session-own-account"
      className="[overflow-wrap:anywhere]"
    >
      {t(key, { server: servers.join(", ") })}
      {key === linked ? (
        <>
          {" · "}
          {renderLink({
            to: "account",
            id: "linked-accounts",
            children: t("session.record.ownAccount.open"),
          })}
        </>
      ) : null}
    </Text>
  ));
}
