import type { LaunchRecord } from "@werft-ai/contracts";
import { TableTime, Text } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useSessionLaunchRecords } from "../sessions.ts";
import { useBlockText } from "./text.ts";

/** A digest cut to the length people compare by; any other reference whole. */
const shortImage = (image: string) =>
  image.startsWith("sha256:") ? image.slice(0, "sha256:".length + 12) : image;

/**
 * How the session's workers were launched, newest first. Mounted only for a
 * reader the session's detail says may read them.
 */
export function LaunchRecords({
  sessionId,
  renderError,
}: {
  readonly sessionId: string;
  readonly renderError: (error: unknown, retry: () => void) => ReactNode;
}) {
  const { t } = useBlockText();
  const records = useSessionLaunchRecords(sessionId, true);
  if (records.error)
    return renderError(records.error, () => void records.refetch());
  if (records.data === undefined) return null;
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 font-medium text-caption">
        {t("session.launches.title")}
      </h3>
      {records.data.items.length === 0 ? (
        <Text variant="meta" className="m-0 text-muted-foreground">
          {t("session.launches.empty")}
        </Text>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {records.data.items.map((record) => (
            <Record key={record.execution_id} record={record} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Record({ record }: { readonly record: LaunchRecord }) {
  const { t } = useBlockText();
  const skills = record.skills.map((skill) => skill.name).join(", ");
  const servers = record.mcp_servers.join(", ");
  return (
    <li className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
      <Text as="span" variant="meta">
        <TableTime value={record.launched_at} />
        {" · "}
        {t(`session.isolation.level.${record.level}`)}
        {" · "}
        {t(`session.launches.decidedBy.${record.decided_by}`)}
      </Text>
      <Text as="span" variant="meta" className="text-muted-foreground">
        {t("session.launches.image", {
          image: shortImage(record.image_digest),
        })}
        {" · "}
        {t(`session.launches.disk.${record.disk}`)}
      </Text>
      <Text as="span" variant="meta" className="text-muted-foreground">
        {[
          skills && t("session.launches.skills", { names: skills }),
          servers && t("session.launches.servers", { names: servers }),
        ]
          .filter(Boolean)
          .join(" · ") || t("session.launches.noExtensions")}
      </Text>
    </li>
  );
}
