import { describe, expect, test } from "bun:test";
import type { ClaudeRuntimeConfig } from "./config.ts";
import {
  engineApiKey,
  publicProfile,
  runtimeEnvironment,
  validateRuntimeConfig,
} from "./profile.ts";

const baseConfig: ClaudeRuntimeConfig = {
  claudeConfigDir: "/tenant/config",
  correlationId: "corr-1",
  mode: "new",
  cwd: "/tenant/workspace",
  home: "/tenant/home",
  model: "primary",
  profile: {
    kind: "anthropic",
    endpoint: "https://api.anthropic.com",
    auth: { kind: "api_key", value: "placeholder-direct" },
    principal: { ownerScope: "owner-a" },
  },
  tools: ["Read", "Edit"],
};

const policy = {
  endpoints: ["https://api.anthropic.com"],
  models: ["primary"],
};
const mirror = {
  async append() {},
  async listSubkeys() {
    return [];
  },
  async load() {
    return null;
  },
};

const traceId = () => `egress-trace-${crypto.randomUUID()}`;

/**
 * The header fields of the first request real git sends its proxy when it
 * runs in `environment`, as a tool of the engine does. The proxy here only
 * records and refuses, so nothing leaves the machine.
 */
async function gitProxyRequest(
  environment: (proxy: string) => Record<string, string | undefined>,
): Promise<Map<string, string>> {
  let head = "";
  const proxy = Bun.listen<undefined>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, chunk) {
        head += new TextDecoder().decode(chunk);
        if (!head.includes("\r\n\r\n")) return;
        socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
      },
    },
  });
  try {
    const child = Bun.spawn(
      ["git", "ls-remote", "https://listed.example.com/repository.git"],
      {
        env: {
          ...environment(`http://127.0.0.1:${proxy.port}`),
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    await child.exited;
  } finally {
    proxy.stop(true);
  }
  const [request = "", ...fields] =
    head.split("\r\n\r\n")[0]?.split("\r\n") ?? [];
  expect(request).toBe("CONNECT listed.example.com:443 HTTP/1.1");
  return new Map(
    fields.map((field) => {
      const colon = field.indexOf(":");
      return [
        field.slice(0, colon).toLowerCase(),
        field.slice(colon + 1).trim(),
      ];
    }),
  );
}

// CI has git on the runner; a machine without it skips rather than fails.
describe.skipIf(Bun.which("git") === null && process.env.CI === undefined)(
  "real git in the engine's environment",
  () => {
    test("sends the egress trace ID to the proxy with its first request", async () => {
      const trace = traceId();
      const fields = await gitProxyRequest((proxy) =>
        runtimeEnvironment(
          { ...baseConfig, egressTraceId: trace },
          { HTTPS_PROXY: proxy, https_proxy: proxy },
        ),
      );
      expect(fields.get("proxy-authorization")).toBe(
        `Basic ${btoa(`${trace}:none`)}`,
      );
    }, 20_000);

    test("sends the proxy no credentials when the attempt has no trace id", async () => {
      const fields = await gitProxyRequest((proxy) =>
        runtimeEnvironment(baseConfig, {
          HTTPS_PROXY: proxy,
          https_proxy: proxy,
        }),
      );
      expect(fields.has("proxy-authorization")).toBe(false);
    }, 20_000);
  },
);

describe("the engine's own logs, metrics and traces", () => {
  const telemetry = {
    endpoint: "http://127.0.0.1:4000/key",
    signals: ["metrics", "traces"],
    includeContent: false,
    metrics: "delta",
  } as const;
  const added = (given: ClaudeRuntimeConfig["telemetry"]) => {
    const before = runtimeEnvironment(baseConfig);
    const after = runtimeEnvironment({
      ...baseConfig,
      ...(given === undefined ? {} : { telemetry: given }),
    });
    expect(after).toMatchObject(before);
    return Object.fromEntries(
      Object.entries(after).filter(([name]) => !(name in before)),
    );
  };

  test("nothing in the engine's environment says a word of them while none are sent", () => {
    expect(added(undefined)).toEqual({});
    expect(
      Object.keys(runtimeEnvironment(baseConfig)).filter((name) =>
        /OTEL|TELEMETRY/.test(name),
      ),
    ).toEqual([]);
  });

  test("[보안] without the words, every switch that adds some is set to off", () => {
    expect(added({ ...telemetry, signals: [...telemetry.signals] })).toEqual({
      CLAUDE_CODE_ENABLE_TELEMETRY: "1",
      CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: "1",
      OTEL_LOGS_EXPORTER: "none",
      OTEL_METRICS_EXPORTER: "otlp",
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
      OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
      OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE: "delta",
      OTEL_METRICS_INCLUDE_ACCOUNT_UUID: "false",
      OTEL_LOG_USER_PROMPTS: "0",
      OTEL_LOG_ASSISTANT_RESPONSES: "0",
      OTEL_LOG_TOOL_DETAILS: "0",
      OTEL_LOG_TOOL_CONTENT: "0",
      OTEL_LOG_RAW_API_BODIES: "0",
    });
  });

  test("with the words, all but the raw bodies are on, and a signal not chosen is not written", () => {
    const environment = added({
      ...telemetry,
      signals: ["logs"],
      includeContent: true,
      metrics: null,
    });
    expect(environment).toMatchObject({
      OTEL_LOGS_EXPORTER: "otlp",
      OTEL_METRICS_EXPORTER: "none",
      OTEL_TRACES_EXPORTER: "none",
      OTEL_LOG_USER_PROMPTS: "1",
      OTEL_LOG_ASSISTANT_RESPONSES: "1",
      OTEL_LOG_TOOL_DETAILS: "1",
      OTEL_LOG_TOOL_CONTENT: "1",
      OTEL_LOG_RAW_API_BODIES: "0",
    });
    expect(environment).not.toHaveProperty(
      "CLAUDE_CODE_ENHANCED_TELEMETRY_BETA",
    );
    expect(environment).not.toHaveProperty(
      "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE",
    );
  });
});

describe("runtime profiles", () => {
  test("session values reach the engine while platform values take precedence", () => {
    const environment = runtimeEnvironment({
      ...baseConfig,
      sessionEnvironment: {
        NODE_ENV: "development",
        HOME: "ignored",
        ANTHROPIC_BASE_URL: "ignored",
      },
    });
    expect(environment.NODE_ENV).toBe("development");
    expect(environment.HOME).toBe(baseConfig.home);
    expect(environment.ANTHROPIC_BASE_URL).not.toBe("ignored");
  });
  test("refuses to resume against a mirror that is not revision-scoped", () => {
    // The live mirror still holds whatever was written after the checkpoint
    // being resumed; replaying that is a different conversation.
    expect(() =>
      validateRuntimeConfig(
        {
          ...baseConfig,
          mode: "resume",
          resume: "sdk-session-1",
          sessionStore: mirror,
        },
        policy,
      ),
    ).toThrow(/revision-scoped/);
  });

  test("refuses to resume with no mirror at all", () => {
    // The omission is the dangerous case: nothing here says "restore", the
    // engine falls back to the container's own CLAUDE_CONFIG_DIR, and the
    // session silently continues from whatever that disk happens to hold.
    expect(() =>
      validateRuntimeConfig(
        { ...baseConfig, mode: "resume", resume: "sdk-session-1" },
        policy,
      ),
    ).toThrow(/revision-scoped/);
  });

  test("resumes from local disk only when the caller says so", () => {
    const config = {
      ...baseConfig,
      localTranscriptResume: true as const,
      mode: "resume" as const,
      resume: "sdk-session-1",
    };

    expect(validateRuntimeConfig(config, policy)).toBe(config);
  });

  test("resumes against a mirror pinned to the restored revision", () => {
    const config = {
      ...baseConfig,
      mode: "resume" as const,
      resume: "sdk-session-1",
      sessionStore: { ...mirror, revisionScoped: true },
    };

    expect(validateRuntimeConfig(config, policy)).toBe(config);
  });

  test("a fresh run may take the live mirror", () => {
    const config = { ...baseConfig, sessionStore: mirror };

    expect(validateRuntimeConfig(config, policy)).toBe(config);
  });

  test("lets the repository's CLAUDE.md in only with the project source left out", () => {
    const isolated = {
      ...baseConfig,
      repositoryClaudeMd: { contents: "rules" },
      settingSources: [] as [],
    };
    expect(validateRuntimeConfig(isolated, policy)).toBe(isolated);
    expect(() =>
      validateRuntimeConfig(
        { ...baseConfig, repositoryClaudeMd: { contents: null } },
        policy,
      ),
    ).toThrow(/needs settingSources: \[\]/);
    expect(() =>
      validateRuntimeConfig(
        {
          ...baseConfig,
          repositoryClaudeMd: { contents: "rules" },
          settingSources: ["project"],
        },
        policy,
      ),
    ).toThrow(/needs settingSources: \[\]/);
  });

  test("accepts only approved endpoints and model aliases", () => {
    expect(
      validateRuntimeConfig(baseConfig, {
        endpoints: ["https://api.anthropic.com/"],
        models: ["primary"],
      }),
    ).toBe(baseConfig);
    expect(() =>
      validateRuntimeConfig(baseConfig, {
        endpoints: ["https://proxy.example.com"],
        models: ["primary"],
      }),
    ).toThrow("endpoint");
    expect(() =>
      validateRuntimeConfig(baseConfig, {
        endpoints: ["https://api.anthropic.com"],
        models: ["unapproved"],
      }),
    ).toThrow("model");
  });

  test("a config that names the memory folder leaves the variable that disables the engine's memory out", () => {
    const host = { PATH: "/bin" };
    expect(
      runtimeEnvironment(baseConfig, host).CLAUDE_CODE_DISABLE_AUTO_MEMORY,
    ).toBe("1");
    expect(
      runtimeEnvironment(
        { ...baseConfig, memoryDirectory: "/tenant/home/.memory" },
        host,
      ),
    ).not.toHaveProperty("CLAUDE_CODE_DISABLE_AUTO_MEMORY");
  });

  test("builds a minimal direct API environment without copying the host", () => {
    const environment = runtimeEnvironment(baseConfig, {
      PATH: "/bin",
      LANG: "C.UTF-8",
      HOST_PRIVATE_VALUE: "must-not-pass",
    });
    expect(environment).toEqual({
      ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: "3",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: "1",
      CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
      CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR: "1",
      CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: "20",
      CLAUDE_CODE_TRANSCRIPT_LOCAL_GC: "1",
      CLAUDE_CONFIG_DIR: "/tenant/config",
      HOME: "/tenant/home",
      LANG: "C.UTF-8",
      PATH: "/bin:/tenant/home/.local/bin:/tenant/home/go/bin:/tenant/home/.cargo/bin",
      TMPDIR: expect.any(String),
    });
    expect(environment.HOST_PRIVATE_VALUE).toBeUndefined();
  });

  test("the host's OTEL_* keys do not reach the engine", () => {
    const environment = runtimeEnvironment(baseConfig, {
      PATH: "/bin",
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
      OTEL_EXPORTER_OTLP_HEADERS: "authorization=SECRET",
    });
    expect(
      Object.keys(environment).filter((k) => k.startsWith("OTEL_")),
    ).toEqual([]);
  });

  test("the engine's tool search is never turned off by the platform", () => {
    const host = { PATH: "/bin", LANG: "C.UTF-8" };
    const off = [
      "ENABLE_TOOL_SEARCH",
      "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS",
    ];
    const behindProxy: ClaudeRuntimeConfig = {
      ...baseConfig,
      profile: {
        ...baseConfig.profile,
        endpoint: "https://gateway.example.com",
      },
      compactionOff: true,
      maxOutputTokens: 8_000,
      providerMaxRetries: 2,
      trustedCaBundle: "/etc/egress/ca.pem",
      memoryDirectory: "/tenant/home/.memory",
    };
    for (const config of [baseConfig, behindProxy]) {
      const environment = runtimeEnvironment(config, {
        ...host,
        ENABLE_TOOL_SEARCH: "false",
        CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
      });
      for (const name of off) expect(environment).not.toHaveProperty(name);
    }
  });

  test("forwards the host's egress proxy variables, the image's own, and nothing else", () => {
    // On the worker network the proxy is the only route to the Messages
    // endpoint; the engine only learns it through these.
    const environment = runtimeEnvironment(baseConfig, {
      ALL_PROXY: "socks5://must-not-pass",
      ANTHROPIC_API_KEY: "host-key-must-not-pass",
      ANTHROPIC_BASE_URL: "https://host.example.com",
      HTTP_PROXY: "http://egress-proxy:3128",
      HTTPS_PROXY: "http://egress-proxy:3128",
      MATPLOTLIBRC: "/etc/matplotlibrc",
      NODE_EXTRA_CA_CERTS: "/etc/egress/ca.pem",
      NODE_OPTIONS: "--must-not-pass",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      NODE_USE_ENV_PROXY: "1",
      NO_PROXY: "localhost,127.0.0.1,::1",
      PATH: "/bin",
      SSL_CERT_FILE: "/must/not/pass",
      http_proxy: "http://egress-proxy:3128",
      https_proxy: "http://egress-proxy:3128",
      no_proxy: "localhost,127.0.0.1,::1",
      npm_config_registry: "https://must.not.pass",
      npm_package_config_node_gyp_nodedir: "/usr/local",
    });
    expect(environment).toEqual({
      ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: "3",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: "1",
      CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
      CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR: "1",
      CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: "20",
      CLAUDE_CODE_TRANSCRIPT_LOCAL_GC: "1",
      CLAUDE_CONFIG_DIR: "/tenant/config",
      HOME: "/tenant/home",
      HTTP_PROXY: "http://egress-proxy:3128",
      HTTPS_PROXY: "http://egress-proxy:3128",
      LANG: "en_US.UTF-8",
      // What makes a tool's bun or node script follow the proxy variables.
      NODE_USE_ENV_PROXY: "1",
      NO_PROXY: "localhost,127.0.0.1,::1",
      PATH: "/bin:/tenant/home/.local/bin:/tenant/home/go/bin:/tenant/home/.cargo/bin",
      TMPDIR: expect.any(String),
      http_proxy: "http://egress-proxy:3128",
      https_proxy: "http://egress-proxy:3128",
      no_proxy: "localhost,127.0.0.1,::1",
      // What the image tells tools of its own files.
      MATPLOTLIBRC: "/etc/matplotlibrc",
      npm_package_config_node_gyp_nodedir: "/usr/local",
    });
  });

  test("puts the egress trace ID into the proxy variables and not the bypass list", () => {
    const trace = traceId();
    const environment = runtimeEnvironment(
      { ...baseConfig, egressTraceId: trace },
      {
        PATH: "/bin",
        HTTPS_PROXY: "http://egress-proxy:3128",
        http_proxy: "http://egress-proxy:3128",
        NO_PROXY: "localhost",
      },
    );
    expect(environment.HTTPS_PROXY).toBe(
      `http://${trace}:none@egress-proxy:3128/`,
    );
    expect(environment.http_proxy).toBe(
      `http://${trace}:none@egress-proxy:3128/`,
    );
    expect(environment.NO_PROXY).toBe("localhost");
    expect("HTTP_PROXY" in environment).toBe(false);
  });

  test("tells git to send the trace id as Basic at once, and nothing when there is none", () => {
    const host = { PATH: "/bin", HTTPS_PROXY: "http://egress-proxy:3128" };
    expect(
      runtimeEnvironment({ ...baseConfig, egressTraceId: traceId() }, host)
        .GIT_HTTP_PROXY_AUTHMETHOD,
    ).toBe("basic");
    expect(
      "GIT_HTTP_PROXY_AUTHMETHOD" in runtimeEnvironment(baseConfig, host),
    ).toBe(false);
  });

  test("trusts an extra CA bundle only when the config names one", () => {
    // The host's bundle would make whoever holds that CA able to impersonate
    // the Messages endpoint; trust is a composition decision, not ambient.
    const host = { NODE_EXTRA_CA_CERTS: "/host/ca.pem", PATH: "/bin" };
    expect("NODE_EXTRA_CA_CERTS" in runtimeEnvironment(baseConfig, host)).toBe(
      false,
    );
    expect(
      runtimeEnvironment(
        { ...baseConfig, trustedCaBundle: "/etc/egress/ca.pem" },
        host,
      ).NODE_EXTRA_CA_CERTS,
    ).toBe("/etc/egress/ca.pem");
  });

  test("[보안] points the five TLS variables at the platform's files, over the host's, and sets none that turns verification off", () => {
    const host = {
      PATH: "/bin",
      CURL_CA_BUNDLE: "/host/curl.pem",
      GIT_SSL_CAINFO: "/host/git.pem",
      NODE_EXTRA_CA_CERTS: "/host/ca.pem",
      REQUESTS_CA_BUNDLE: "/host/requests.pem",
      SSL_CERT_FILE: "/host/roots.pem",
    };
    expect(
      Object.keys(runtimeEnvironment(baseConfig, host)).filter(
        (name) => name in host && name !== "PATH",
      ),
    ).toEqual([]);
    const environment = runtimeEnvironment(
      {
        ...baseConfig,
        trustedCaBundle: "/tenant/home/.werft/egress-trust/authorities.pem",
        combinedCaBundle: "/tenant/home/.werft/egress-trust/bundle.pem",
      },
      host,
    );
    expect({
      NODE_EXTRA_CA_CERTS: environment.NODE_EXTRA_CA_CERTS,
      SSL_CERT_FILE: environment.SSL_CERT_FILE,
      GIT_SSL_CAINFO: environment.GIT_SSL_CAINFO,
      CURL_CA_BUNDLE: environment.CURL_CA_BUNDLE,
      REQUESTS_CA_BUNDLE: environment.REQUESTS_CA_BUNDLE,
    }).toEqual({
      NODE_EXTRA_CA_CERTS: "/tenant/home/.werft/egress-trust/authorities.pem",
      SSL_CERT_FILE: "/tenant/home/.werft/egress-trust/bundle.pem",
      GIT_SSL_CAINFO: "/tenant/home/.werft/egress-trust/bundle.pem",
      CURL_CA_BUNDLE: "/tenant/home/.werft/egress-trust/bundle.pem",
      REQUESTS_CA_BUNDLE: "/tenant/home/.werft/egress-trust/bundle.pem",
    });
    for (const name of [
      "NODE_TLS_REJECT_UNAUTHORIZED",
      "GIT_SSL_NO_VERIFY",
      "PYTHONHTTPSVERIFY",
      "CURL_INSECURE",
      "PIP_TRUSTED_HOST",
      "UV_INSECURE_HOST",
      "CARGO_HTTP_CHECK_REVOKE",
    ]) {
      expect(environment).not.toHaveProperty(name);
    }
  });

  test("forwards each proxy variable only when the host sets it", () => {
    // A lowercase-only host must not grow uppercase twins the engine would
    // then read with a different precedence than the host intended.
    const environment = runtimeEnvironment(baseConfig, {
      PATH: "/bin",
      https_proxy: "http://egress-proxy:3128",
    });
    expect(environment.https_proxy).toBe("http://egress-proxy:3128");
    expect("HTTPS_PROXY" in environment).toBe(false);
    expect("HTTP_PROXY" in environment).toBe(false);
    expect("NO_PROXY" in environment).toBe(false);
    expect("NODE_USE_ENV_PROXY" in environment).toBe(false);
  });

  test("uses the profile-specific LiteLLM authentication transport", () => {
    const bearer = runtimeEnvironment({
      ...baseConfig,
      profile: {
        kind: "litellm",
        endpoint: "https://proxy.example.com/v1",
        auth: { kind: "bearer", value: "placeholder-bearer" },
        principal: { ownerScope: "owner-a" },
      },
    });
    expect(bearer.ANTHROPIC_AUTH_TOKEN).toBe("placeholder-bearer");
    expect(bearer.ANTHROPIC_API_KEY).toBeUndefined();
    expect(bearer.CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR).toBeUndefined();
    expect(publicProfile(baseConfig.profile)).toEqual({
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth_kind: "api_key",
      principal: { ownerScope: "owner-a" },
    });
  });

  test("an egress token talks to the proxy's route and holds only the token", () => {
    const egress = {
      ...baseConfig,
      profile: {
        kind: "anthropic" as const,
        endpoint: "https://api.anthropic.com",
        auth: {
          kind: "egress_token" as const,
          token: "wep_attempt-token",
          transport: "http://egress-proxy:3129/provider/",
        },
        principal: { ownerScope: "owner-a" },
      },
    };
    // Policy still judges the upstream, not the proxy.
    expect(validateRuntimeConfig(egress, policy)).toBe(egress);
    const environment = runtimeEnvironment(egress, {
      PATH: "/bin",
      HTTPS_PROXY: "http://egress-proxy:3128",
      NO_PROXY: "localhost",
    });
    expect(environment.ANTHROPIC_BASE_URL).toBe(
      "http://egress-proxy:3129/provider",
    );
    // The token goes down the engine's key descriptor, never its environment.
    expect(environment.ANTHROPIC_API_KEY).toBeUndefined();
    expect(environment.CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR).toBe("3");
    expect(engineApiKey(egress.profile)).toBe("wep_attempt-token");
    expect(environment.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(environment.NO_PROXY).toBe("localhost,egress-proxy");
    expect("no_proxy" in environment).toBe(false);
    // With no bypass list on the host, both spellings carry the same one.
    const bare = runtimeEnvironment(egress, { PATH: "/bin" });
    expect(bare.NO_PROXY).toBe("egress-proxy");
    expect(bare.no_proxy).toBe("egress-proxy");
    // The token and where the proxy listens stay out of the fingerprint.
    expect(publicProfile(egress.profile)).toEqual({
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth_kind: "egress_token",
      principal: { ownerScope: "owner-a" },
    });
    expect(() =>
      validateRuntimeConfig(
        {
          ...egress,
          profile: {
            ...egress.profile,
            auth: { ...egress.profile.auth, transport: "file:///proxy" },
          },
        },
        policy,
      ),
    ).toThrow(/http or https/);
  });

  test("a profile has to say who it acts for", () => {
    const { principal: _principal, ...anonymous } = baseConfig.profile;

    expect(() =>
      validateRuntimeConfig(
        { ...baseConfig, profile: anonymous as typeof baseConfig.profile },
        policy,
      ),
    ).toThrow(/principal/);
  });

  test("refuses to start a run whose MCP server has no identity", () => {
    // Every checkpoint such a run took would be unverifiable; the refusal
    // belongs before the first turn, with the component named.
    class McpServer {}
    const opaque = { ...baseConfig, mcpServers: { review: new McpServer() } };

    expect(() => validateRuntimeConfig(opaque, policy)).toThrow(
      /MCP server "review" is not plain data and has no identity/,
    );
    expect(
      validateRuntimeConfig(
        { ...opaque, identities: { mcpServers: { review: "review@1" } } },
        policy,
      ),
    ).toEqual({
      ...opaque,
      identities: { mcpServers: { review: "review@1" } },
    });
  });

  test("refuses to resume a run whose plugin has no identity", () => {
    const resume = {
      ...baseConfig,
      localTranscriptResume: true as const,
      mode: "resume" as const,
      plugins: [{ path: "/tenant/plugin", type: "local" as const }],
      resume: "sdk-session-1",
    };

    expect(() => validateRuntimeConfig(resume, policy)).toThrow(
      /Plugin "\/tenant\/plugin" has no identity/,
    );
  });
});
