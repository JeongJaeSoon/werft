import type { McpServerIcon } from "@werft-ai/contracts";
import { GOOGLE_DRIVE_MCP } from "@werft-ai/core";
import { ServiceMark, type ServiceMarkProps } from "@werft-ai/ui";

/** A registered server as any of its lists answers it. */
type Named = {
  readonly name: string;
  readonly icon?: McpServerIcon | undefined;
};

/**
 * What a server is called on screen. One registered from the list of ready
 * services goes by its product; every other by the name it was given.
 */
export const mcpServerTitle = ({ name, icon }: Named): string =>
  isGoogleDrive({ name, icon }) && name === GOOGLE_DRIVE_MCP.name
    ? "Google Drive"
    : name;

export const isGoogleDrive = ({ icon }: Named): boolean =>
  icon?.kind === "brand" && icon.brand === "google_drive";

/** The same picture for a server on every screen that lists it. */
export function McpServerMark({
  id,
  server,
  size,
}: {
  readonly id: string;
  readonly server: Named;
  readonly size?: ServiceMarkProps["size"];
}) {
  const { icon } = server;
  return (
    <ServiceMark
      name={server.name}
      size={size}
      {...(icon?.kind === "brand"
        ? { brand: icon.brand }
        : icon?.kind === "own"
          ? {
              src: `/v1/workspace/mcp-servers/${id}/icon?v=${encodeURIComponent(icon.version)}`,
            }
          : {})}
    />
  );
}
