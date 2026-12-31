import { queryOptions } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  ConnectMonitoringRequest,
  DATADOG_SITE_VALUES,
  LANGFUSE_REGION_VALUES,
  MONITORING_DESTINATIONS,
  MONITORING_SIGNAL_VALUES,
  MonitoringConnection,
  MonitoringDestination,
  MonitoringResponse,
  MonitoringSignal,
  MonitoringTarget,
} from "@werft-ai/contracts";
import { scopedKey } from "../api/queries.ts";
import type { MessageKey } from "../i18n/i18n.tsx";

// A receiver can stop answering while the page is open.
const REFETCH_MS = 30_000;

export const monitoringQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: scopedKey(client, "monitoring"),
    queryFn: () =>
      unwrap(client.GET("/v1/monitoring")) as Promise<MonitoringResponse>,
    retry: false,
    refetchInterval: REFETCH_MS,
  });

/** The Werft server's own data, or an engine's. */
export type Source = {
  /** Absent for the server. */
  readonly engine?: MonitoringResponse["engines"][number]["engine"];
  readonly beta: readonly MonitoringSignal[];
};

export function monitoringCalls(client: ApiClient, { engine }: Source) {
  if (engine === undefined)
    return {
      connect: ({ include_content: _, ...body }: ConnectBody) =>
        unwrap(client.PUT("/v1/monitoring", { body })),
      disconnect: () => unwrap(client.DELETE("/v1/monitoring")),
      test: () => unwrap(client.POST("/v1/monitoring/test")),
    };
  const path = "/v1/monitoring/engines/{engine}";
  const params = { path: { engine } };
  return {
    connect: (body: ConnectBody) => unwrap(client.PUT(path, { params, body })),
    disconnect: () => unwrap(client.DELETE(path, { params })),
    test: () => unwrap(client.POST(`${path}/test`, { params })),
  };
}

/** What the page shows, with one source's connection another. */
export const withConnection = (
  shown: MonitoringResponse,
  { engine }: Source,
  connection: MonitoringConnection | null,
): MonitoringResponse =>
  engine === undefined
    ? { ...shown, connection }
    : {
        ...shown,
        engines: shown.engines.map((one) =>
          one.engine === engine ? { ...one, connection } : one,
        ),
      };

// The web takes contracts as types only: these are held to the contract's
// own table by their types.
const ALL = [
  "logs",
  "metrics",
  "traces",
] as const satisfies typeof MONITORING_SIGNAL_VALUES;
export const DESTINATIONS = {
  grafana_cloud: {
    signals: ALL,
    fields: ["endpoint", "instance_id"],
    credential: "api_token",
  },
  datadog: { signals: ALL, fields: ["site"], credential: "api_key" },
  langfuse: {
    signals: ["traces"],
    fields: ["region", "project_id"],
    credential: "secret_key",
  },
  custom: { signals: ALL, fields: ["endpoint"], credential: "auth_header" },
} as const satisfies {
  [Name in MonitoringDestination]: Pick<
    (typeof MONITORING_DESTINATIONS)[Name],
    "signals" | "fields" | "credential"
  >;
};
export const DESTINATION_NAMES = Object.keys(
  DESTINATIONS,
) as MonitoringDestination[];

const SITES = [
  "ap1.datadoghq.com",
  "ap2.datadoghq.com",
  "datadoghq.com",
  "us3.datadoghq.com",
  "us5.datadoghq.com",
  "datadoghq.eu",
] as const satisfies typeof DATADOG_SITE_VALUES;
const REGIONS: Record<(typeof LANGFUSE_REGION_VALUES)[number], MessageKey> = {
  jp: "monitoring.region.jp",
  us: "monitoring.region.us",
  eu: "monitoring.region.eu",
};

export type FieldName =
  | "endpoint"
  | "instance_id"
  | "site"
  | "region"
  | "project_id";

export const FIELD_LABELS: Record<FieldName, MessageKey> = {
  endpoint: "monitoring.endpoint",
  instance_id: "monitoring.instanceId",
  site: "monitoring.site",
  region: "monitoring.region",
  project_id: "monitoring.projectId",
};

/** The fields that are chosen, with the words of each choice; null is typed. */
export const FIELD_CHOICES: Record<
  FieldName,
  readonly { value: string; label: MessageKey | null }[] | null
> = {
  endpoint: null,
  instance_id: null,
  project_id: null,
  site: SITES.map((value) => ({ value, label: null })),
  region: Object.entries(REGIONS).map(([value, label]) => ({ value, label })),
};

export type Draft = {
  readonly destination: MonitoringDestination;
  /** Kept for each destination, so looking at another loses nothing typed. */
  readonly fields: Record<
    MonitoringDestination,
    Partial<Record<FieldName, string>>
  >;
  readonly credentials: Partial<Record<MonitoringDestination, string>>;
  readonly signals: readonly MonitoringSignal[];
  /** An engine's alone: the words of the conversation and code too. */
  readonly includeContent: boolean;
};

export function draftOf(connection: MonitoringConnection | null): Draft {
  const fields: Draft["fields"] = {
    grafana_cloud: {},
    datadog: { site: SITES[0] },
    langfuse: { region: "jp" },
    custom: {},
  };
  if (connection) {
    const { destination, ...saved } = connection.target;
    fields[destination] = saved;
  }
  return {
    destination: connection?.target.destination ?? "grafana_cloud",
    fields,
    credentials: {},
    signals: connection?.signals.map(({ signal }) => signal) ?? ALL,
    includeContent: connection?.include_content ?? false,
  };
}

/** What was changed of `was`, over the connection as it is `now`. */
export function rebased(
  draft: Draft,
  was: MonitoringConnection | null,
  now: MonitoringConnection | null,
): Draft {
  const [from, to] = [draftOf(was), draftOf(now)];
  const pick = <Value>(of: (from: Draft) => Value): Value =>
    JSON.stringify(of(draft)) === JSON.stringify(of(from)) ? of(to) : of(draft);
  return {
    destination: pick((one) => one.destination),
    fields: {
      grafana_cloud: pick((one) => one.fields.grafana_cloud),
      datadog: pick((one) => one.fields.datadog),
      langfuse: pick((one) => one.fields.langfuse),
      custom: pick((one) => one.fields.custom),
    },
    credentials: draft.credentials,
    signals: pick((one) => one.signals),
    includeContent: pick((one) => one.includeContent),
  };
}

/** The connection of one source, as the page's read has it. */
export const connectionIn = (
  shown: MonitoringResponse,
  { engine }: Source,
): MonitoringConnection | null =>
  engine === undefined
    ? shown.connection
    : (shown.engines.find((one) => one.engine === engine)?.connection ?? null);

/**
 * The signals ticked that this destination takes, in the list's order. One
 * that takes a single signal has no box to tick: it is always sent.
 */
export function chosenSignals({
  destination,
  signals,
}: Draft): readonly MonitoringSignal[] {
  const taken: readonly MonitoringSignal[] = DESTINATIONS[destination].signals;
  return taken.length === 1
    ? taken
    : taken.filter((one) => signals.includes(one));
}

/** The field that says which address a key was stored for. */
const ADDRESS_FIELDS = {
  grafana_cloud: "endpoint",
  datadog: "site",
  langfuse: "region",
  custom: "endpoint",
} as const satisfies Record<MonitoringDestination, FieldName>;

const trimmed = (draft: Draft, name: FieldName) =>
  (draft.fields[draft.destination][name] ?? "").trim();

/** Whether the server keeps the key it has when none is typed. */
export function keepsCredential(
  draft: Draft,
  connection: MonitoringConnection | null,
): boolean {
  if (!connection?.has_credential) return false;
  const { target } = connection;
  if (target.destination !== draft.destination) return false;
  const name = ADDRESS_FIELDS[draft.destination];
  const saved = (target as Partial<Record<FieldName, string>>)[name];
  return trimmed(draft, name).replace(/\/+$/, "") === saved;
}

export type ErrorAt = FieldName | "credential" | "signals";

const REQUIRED = {
  endpoint: "monitoring.endpoint.required",
  instance_id: "monitoring.instanceId.required",
  project_id: "monitoring.projectId.required",
} as const satisfies Partial<Record<FieldName, MessageKey>>;
const AGAIN = {
  endpoint: "monitoring.again.endpoint",
  site: "monitoring.again.site",
  region: "monitoring.again.region",
} as const satisfies Partial<Record<FieldName, MessageKey>>;

function endpointValid(text: string, plain: boolean): boolean {
  const url = URL.canParse(text) ? new URL(text) : null;
  return (
    url !== null &&
    (url.protocol === "https:" || (plain && url.protocol === "http:")) &&
    url.username === "" &&
    url.password === "" &&
    !/[?#]/.test(text)
  );
}

/** What the draft lacks, in the order the form shows the fields. */
export function problemsOf(
  draft: Draft,
  connection: MonitoringConnection | null,
): Map<ErrorAt, MessageKey> {
  const { destination } = draft;
  const found = new Map<ErrorAt, MessageKey>();
  for (const name of DESTINATIONS[destination].fields) {
    if (name === "site" || name === "region") continue;
    const text = trimmed(draft, name);
    if (text === "") found.set(name, REQUIRED[name]);
    else if (name === "endpoint") {
      // Whether an http:// address is a private one is the server's to say.
      if (!endpointValid(text, destination === "custom"))
        found.set(name, "monitoring.endpoint.invalid");
    } else if (!/^[\x21-\x39\x3b-\x7e]+$/.test(text))
      found.set(name, "monitoring.id.invalid");
  }
  const credential = (draft.credentials[destination] ?? "").trim();
  if (credential !== "") {
    if (!/^[\x20-\x7e]+$/.test(credential))
      found.set("credential", "monitoring.credential.invalid");
  } else if (destination !== "custom" && !keepsCredential(draft, connection)) {
    const moved =
      connection?.has_credential &&
      connection.target.destination === destination;
    found.set(
      "credential",
      moved
        ? AGAIN[ADDRESS_FIELDS[destination]]
        : "monitoring.credential.required",
    );
  }
  if (chosenSignals(draft).length === 0)
    found.set("signals", "monitoring.signals.required");
  return found;
}

export type ConnectBody = Pick<
  ConnectMonitoringRequest,
  "target" | "signals"
> & {
  credential?: string;
  expected_revision?: number;
  include_content: boolean;
};

export function requestOf(
  draft: Draft,
  connection: MonitoringConnection | null,
): ConnectBody {
  const { destination } = draft;
  const credential = (draft.credentials[destination] ?? "").trim();
  return {
    target: {
      destination,
      ...Object.fromEntries(
        DESTINATIONS[destination].fields.map((name) => [
          name,
          trimmed(draft, name),
        ]),
      ),
    } as MonitoringTarget,
    signals: [...chosenSignals(draft)],
    include_content: draft.includeContent,
    ...(credential === "" ? {} : { credential }),
    ...(connection?.revision === undefined
      ? {}
      : { expected_revision: connection.revision }),
  };
}

/** Which of a tool's accounts it is: what its owner would tell it by. */
export function accountOf(target: MonitoringTarget): string {
  switch (target.destination) {
    case "grafana_cloud":
      return target.instance_id;
    case "datadog":
      return target.site;
    case "langfuse":
      return target.project_id;
    case "custom":
      return new URL(target.endpoint).host;
  }
}
