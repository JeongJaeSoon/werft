import {
  type ApiClient,
  type components,
  isApiError,
  unwrap,
} from "@werft-ai/client";

type Schemas = components["schemas"];
/** One channel and the settings a control changes there, never the rest. */
export type BindingEdit = Schemas["PatchSlackBindingRequest"];

const bindingsPath = "/v1/agents/{id}/slack-bindings";

async function boundRow(
  client: ApiClient,
  agentId: string,
  channelId: string | null,
) {
  const { items } = await unwrap(
    client.GET(bindingsPath, { params: { path: { id: agentId } } }),
  );
  return items.find((item) => item.external_surface_id === channelId);
}

/**
 * Saves what a control changed on a bound channel. What this screen read
 * stays out of the request: someone may have changed it since.
 */
export async function saveBinding(
  client: ApiClient,
  agentId: string,
  edit: BindingEdit,
): Promise<Schemas["PutSlackBindingResponse"]> {
  const params = { path: { id: agentId } };
  try {
    return await unwrap(client.PATCH(bindingsPath, { params, body: edit }));
  } catch (error) {
    // A server of the release before does not know which stop was seen and
    // refuses the field as it stands; it ends whichever holds.
    const { emergency_stopped_at: seen, ...known } = edit;
    if (seen !== undefined && isApiError(error) && error.status === 400) {
      return saveBinding(client, agentId, known);
    }
    // While a new console runs beside a server of the release before, that
    // server has no PATCH and answers the same 404 as a channel that is gone.
    // It takes the whole row, so the rest is what it says right now.
    if (!isApiError(error, "NOT_FOUND")) throw error;
    const row = await boundRow(client, agentId, edit.channel_id);
    if (!row) throw error;
    return unwrap(
      client.PUT(bindingsPath, {
        params,
        body: {
          mode: row.mode,
          home: row.home,
          ceiling: row.ceiling,
          ...edit,
        },
      }),
    );
  }
}

/**
 * Takes a channel into use, as the home when `home` says so. One already
 * bound, by someone else a moment ago too, keeps its settings: only the
 * home moves, and the agent's `first` home is also turned on.
 */
export async function bindChannel(
  client: ApiClient,
  agentId: string,
  {
    channelId,
    home,
    first,
  }: {
    readonly channelId: string;
    readonly home: boolean;
    readonly first: boolean;
  },
): Promise<void> {
  if (await boundRow(client, agentId, channelId)) {
    if (home)
      await saveBinding(client, agentId, {
        channel_id: channelId,
        home,
        ...(first ? { mode: "on" as const } : {}),
      });
    return;
  }
  await unwrap(
    client.PUT(bindingsPath, {
      params: { path: { id: agentId } },
      body: { channel_id: channelId, mode: "on", home },
    }),
  );
}
