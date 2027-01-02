import {
  connectEngineMonitoringRequestSchema,
  connectMonitoringRequestSchema,
  connectMonitoringResponseSchema,
  monitoringEngineParamsSchema,
  monitoringResponseSchema,
  testMonitoringResponseSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { SETTINGS_MANAGERS } from "../shared.ts";

const EXAMPLE_MONITORING_CONNECTION = {
  target: { destination: "datadog", site: "us5.datadoghq.com" },
  has_credential: true,
  state: "partly_failing",
  last_sent_at: "2026-01-01T00:01:00.000Z",
  signals: [
    {
      signal: "logs",
      last_sent_at: "2026-01-01T00:01:00.000Z",
      failure: null,
    },
    {
      signal: "traces",
      last_sent_at: "2026-01-01T00:00:00.000Z",
      failure: {
        reason: "too_many_requests",
        status: 429,
        at: "2026-01-01T00:01:00.000Z",
      },
    },
  ],
  from_environment: false,
  include_content: false,
  updated_at: "2026-01-01T00:00:00.000Z",
  revision: 3,
};

const EXAMPLE_ENGINE_MONITORING = {
  engine: "claude_agent_sdk",
  name: "Claude Code",
  beta_signals: ["traces"],
  connection: null,
};

const ENGINES_ENGINE_PARAMETER = "The engine, as GET /v1/monitoring lists it.";

export const monitoringApi = defineApi({
  getMonitoring: {
    method: "get",
    path: "/v1/monitoring",
    tag: "Installation settings",
    summary: "Where the server's logs, metrics and traces are sent",
    description: `${SETTINGS_MANAGERS} \`connection\` is null while nothing is sent. \`has_credential\` says whether a credential is stored; no answer, receipt or log holds it or any part of it. \`state\` is \`connected\`, \`partly_failing\` (the latest try of some signals failed) or \`failing\` (of all). Each signal gives when it last went through and why the latest try did not: \`reason\` is Werft's own word and \`status\` the HTTP status, where the receiver answered. What the receiver wrote is not kept. A signal with nothing to send is not failing. \`from_environment\` is true while the connection is the one carried over from the server's \`OTEL_*\` environment, still to that address, and sends traces alone. The connections are the whole installation's. \`engines\` lists the engines whose own logs, metrics and traces can be sent, each through a connection of its own: \`beta_signals\` are those its maker calls a beta, and \`include_content\` is true while the words of conversations and code go too. It is never true of the server's own.`,
    auth: "session",
    success: {
      status: 200,
      schema: named("Monitoring", monitoringResponseSchema),
      description: "The connections, and how the latest tries went.",
      example: {
        connection: EXAMPLE_MONITORING_CONNECTION,
        engines: [EXAMPLE_ENGINE_MONITORING],
      },
    },
    errors: [401, 403, 503],
  },
  connectMonitoring: {
    method: "put",
    path: "/v1/monitoring",
    tag: "Installation settings",
    summary:
      "Test where monitoring data goes, and store it when every test went",
    description: `${SETTINGS_MANAGERS} Sends one test record of each of \`signals\` to \`target\` over OTLP/HTTP. When all went through the connection is stored in place of the one before, with a \`connect_monitoring\` receipt, and answers \`connected\`. When one did not, nothing is stored, the connection there was goes on, and \`failed\` gives each signal's result. \`refused\` sent nothing: \`field\` is the field to change and \`reason\` why. \`credential\` is the destination's own: an API token (\`grafana_cloud\`), an API key (\`datadog\`), a secret key (\`langfuse\`) or the authorization header (\`custom\`: \`Name: value\`, or the value of \`Authorization\`). Left out, the stored one is kept while the destination and its address stay the same; for another address it is never sent and has to be given again. Null takes it off. The address must be \`https://\` and public, and a credential is required. \`custom\` alone may also be on the internal network, and there alone be \`http://\` or have no credential: the rules are a model connection's, so loopback, link-local and cloud metadata addresses and the installation's own are refused. The address is judged again each time something is sent, and no redirect is followed. \`langfuse\` takes \`traces\` alone.`,
    auth: "session",
    body: connectMonitoringRequestSchema,
    requestExample: {
      target: { destination: "datadog", site: "us5.datadoghq.com" },
      signals: ["logs", "traces"],
      credential: "<API key>",
      expected_revision: 3,
    },
    success: {
      status: 200,
      schema: connectMonitoringResponseSchema,
      description: "Stored, or why not.",
      example: {
        outcome: "failed",
        results: [
          { signal: "logs", failure: null },
          {
            signal: "traces",
            failure: { reason: "credential_refused", status: 403 },
          },
        ],
      },
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "The connection is not the one `expected_revision` names, or was changed or removed while this one was tested (`details.reason_code: monitoring_connection_changed`); nothing was stored.",
    },
    idempotent: false,
  },
  disconnectMonitoring: {
    method: "delete",
    path: "/v1/monitoring",
    tag: "Installation settings",
    summary: "Stop sending monitoring data and delete the stored credential",
    description: `${SETTINGS_MANAGERS} Writes a \`disconnect_monitoring\` receipt; with no connection it changes nothing. What was sent stays with the receiver. A collector still named in the server's environment is not connected again.`,
    auth: "session",
    success: {
      status: 200,
      schema: named("Monitoring", monitoringResponseSchema),
      description: "No connection for the server's own data.",
      example: { connection: null, engines: [EXAMPLE_ENGINE_MONITORING] },
    },
    errors: [401, 403, 503],
    idempotent: false,
  },
  testMonitoring: {
    method: "post",
    path: "/v1/monitoring/test",
    tag: "Installation settings",
    summary: "Send a test record through the connection as it is stored",
    description: `${SETTINGS_MANAGERS} Sends one test record of each signal the connection has, and notes how each went as any other try's. Changes nothing else and writes no receipt.`,
    auth: "session",
    success: {
      status: 200,
      schema: testMonitoringResponseSchema,
      description: "How each signal went, and the connection after it.",
      example: {
        results: [
          { signal: "logs", failure: null },
          {
            signal: "traces",
            failure: { reason: "too_many_requests", status: 429 },
          },
        ],
        connection: EXAMPLE_MONITORING_CONNECTION,
      },
    },
    errors: [401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "There is no connection (`details.reason_code: monitoring_connection_changed`).",
    },
    idempotent: false,
  },
  connectEngineMonitoring: {
    method: "put",
    path: "/v1/monitoring/engines/{engine}",
    params: monitoringEngineParamsSchema,
    parameters: { engine: ENGINES_ENGINE_PARAMETER },
    tag: "Installation settings",
    summary:
      "Test where an engine's own logs, metrics and traces go, and store it when every test went",
    description: `${SETTINGS_MANAGERS} As \`PUT /v1/monitoring\`, for what the engine writes about itself in sessions and conversations. It has a connection and a credential of its own; the server's stays as it is. Engines started from then on send, and those running go on as they are. Each record carries the ids of its workspace and agent, and its session's or conversation's, as Werft knows them. With \`include_content\` the text of prompts and answers, commands, code and tool results is sent too, with registered secret values and those of a known format masked, but only from sessions every owner of the workspace may open and from public channels, as each stands when it is sent: a DM, a private channel, and a session its starter alone sees or that is shared with chosen people or teams send none; without it only names and values known beforehand leave. Turning it off holds for engines that are running and for what waits to be sent: at once in the api process that answered, within 5 seconds in others. No engine is given the address or the credential: it hands its data to Werft, which sends it.`,
    auth: "session",
    body: connectEngineMonitoringRequestSchema,
    requestExample: {
      target: { destination: "langfuse", region: "eu", project_id: "<id>" },
      signals: ["traces"],
      credential: "<secret key>",
      include_content: true,
    },
    success: {
      status: 200,
      schema: connectMonitoringResponseSchema,
      description: "Stored, or why not.",
      example: {
        outcome: "refused",
        field: "credential",
        reason: "credential_required",
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      NOT_FOUND: "This installation runs no such engine.",
      REVISION_CONFLICT:
        "The connection is not the one `expected_revision` names, or was changed or removed while this one was tested (`details.reason_code: monitoring_connection_changed`); nothing was stored.",
    },
    idempotent: false,
  },
  disconnectEngineMonitoring: {
    method: "delete",
    path: "/v1/monitoring/engines/{engine}",
    params: monitoringEngineParamsSchema,
    parameters: { engine: ENGINES_ENGINE_PARAMETER },
    tag: "Installation settings",
    summary:
      "Stop sending an engine's own data and delete the stored credential",
    description: `${SETTINGS_MANAGERS} Writes a \`disconnect_monitoring\` receipt; with no connection it changes nothing. It holds for engines that are running too, at once in the api process that answered and within 5 seconds in others. What was sent stays with the receiver.`,
    auth: "session",
    success: {
      status: 200,
      schema: named("Monitoring", monitoringResponseSchema),
      description: "No connection for this engine's data.",
      example: {
        connection: EXAMPLE_MONITORING_CONNECTION,
        engines: [EXAMPLE_ENGINE_MONITORING],
      },
    },
    errors: [401, 403, 404, 503],
    errorNotes: { NOT_FOUND: "This installation runs no such engine." },
    idempotent: false,
  },
  testEngineMonitoring: {
    method: "post",
    path: "/v1/monitoring/engines/{engine}/test",
    params: monitoringEngineParamsSchema,
    parameters: { engine: ENGINES_ENGINE_PARAMETER },
    tag: "Installation settings",
    summary:
      "Send a test record through an engine's connection as it is stored",
    description: `${SETTINGS_MANAGERS} As \`POST /v1/monitoring/test\`, through the engine's connection.`,
    auth: "session",
    success: {
      status: 200,
      schema: testMonitoringResponseSchema,
      description: "How each signal went, and the connection after it.",
      example: {
        results: [
          { signal: "logs", failure: null },
          {
            signal: "traces",
            failure: { reason: "too_many_requests", status: 429 },
          },
        ],
        connection: EXAMPLE_MONITORING_CONNECTION,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      NOT_FOUND: "This installation runs no such engine.",
      REVISION_CONFLICT:
        "There is no connection (`details.reason_code: monitoring_connection_changed`).",
    },
    idempotent: false,
  },
});
