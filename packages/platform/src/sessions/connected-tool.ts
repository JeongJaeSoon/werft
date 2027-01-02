import { connectedToolCallSchema, userIdSchema } from "@werft-ai/contracts";
import { z } from "zod";

/** What a request keeps of the connected tool it asks about. */
const storedConnectedToolSchema = z.object({
  owner: connectedToolCallSchema.shape.account.shape.owner,
  /** Who connected the account; the name is read as the request is shown. */
  connector: userIdSchema.nullable(),
  does: connectedToolCallSchema.shape.does,
  /** The connection itself (`usedConnectionMark`): an allow is for it alone. */
  mark: z.string().optional(),
});

export type StoredConnectedTool = z.input<typeof storedConnectedToolSchema>;

/** The connected tool in a stored request; undefined where it names none. */
export const connectedToolIn = (stored: unknown) =>
  storedConnectedToolSchema.safeParse(stored).data;
