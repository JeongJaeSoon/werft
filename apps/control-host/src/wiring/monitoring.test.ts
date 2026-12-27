import { expect, test } from "bun:test";
import { engineTelemetryClaim } from "./monitoring.ts";

test("a worker is told what its engine is to send as it stands now, and nothing for another engine, without a way in or while none is connected", () => {
  const sends = {
    signals: ["logs", "metrics"],
    includeContent: true,
    metrics: "delta",
  } as const;
  let connected: typeof sends | null = null;
  const engine = {
    kind: "claude_agent_sdk",
    pipeline: { sends: () => connected },
  };
  const url = "http://api:4319";
  const claim = engineTelemetryClaim(engine, url);
  expect(claim(engine.kind)).toBeUndefined();
  connected = sends;
  const told = {
    ingest_url: url,
    signals: ["logs", "metrics"],
    include_content: true,
    metrics: "delta",
  } as const;
  expect(claim(engine.kind)).toEqual({ ...told, signals: [...told.signals] });
  expect(claim()).toEqual({ ...told, signals: [...told.signals] });
  expect(claim("codex_sdk")).toBeUndefined();
  expect(engineTelemetryClaim(engine, undefined)()).toBeUndefined();
  expect(engineTelemetryClaim(undefined, url)("codex_sdk")).toBeUndefined();
  expect(engineTelemetryClaim(undefined, url)()).toBeUndefined();
});
