import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationRuntimeTurn } from "@werft-ai/contracts";
import type {
  ConversationReadTools,
  ConversationRuntimeTurns,
} from "@werft-ai/platform";
import {
  type ReplyResolver,
  startFakeAnthropicServer,
} from "@werft-ai/testkit/fake-anthropic";
import { createApiApp } from "../../api/app.ts";
import { registerConversationRuntimeRoutes } from "../../api/routes/workers/conversation-runtime.ts";

const ENTRY = "apps/worker/src/conversation/main.ts";
const REPO = join(import.meta.dir, "../../../../..");

export async function conversationResumeRuntime(input: {
  turns: ConversationRuntimeTurns;
  readTools: ConversationReadTools;
  model: ReplyResolver;
  token: string;
  runtimeTokenOf: Parameters<
    typeof registerConversationRuntimeRoutes
  >[1]["runtimeTokenOf"];
  stopAtDecision?: "before" | "after";
}) {
  const directory = await mkdtemp(join(tmpdir(), "conversation-resume-"));
  // Beside the topics' directory, which the runtime clears at start.
  const tokenFile = `${directory}.enroll`;
  await writeFile(tokenFile, "service-account");
  const model = startFakeAnthropicServer(input.model);
  const decisionReached = Promise.withResolvers<void>();
  const releaseDecision = Promise.withResolvers<void>();
  let resultReported = Promise.withResolvers<void>();
  let stopAtDecision = input.stopAtDecision;
  const polls: Array<{ turn: ConversationRuntimeTurn }> = [];
  const app = createApiApp({
    registerInternalRoutes: (router) => {
      registerConversationRuntimeRoutes(router, {
        turns: input.turns,
        readTools: input.readTools,
        runtimeTokenOf: input.runtimeTokenOf,
      });
    },
  });
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      server.timeout(request, 0);
      const path = new URL(request.url).pathname;
      if (path.startsWith("/provider/")) {
        return fetch(
          new Request(
            new URL(path.slice("/provider".length), model.url),
            request,
          ),
        );
      }
      if (path.endsWith("/conversation-runtime/enroll")) {
        return Response.json({
          token: input.token,
          token_id: crypto.randomUUID(),
          seat: "runtime-0",
        });
      }
      const decision = path.endsWith("/decision-tool")
        ? stopAtDecision
        : undefined;
      if (decision !== undefined) stopAtDecision = undefined;
      if (decision === "before") {
        decisionReached.resolve();
        await releaseDecision.promise;
        return new Response(null, { status: 503 });
      }
      const response = await app.fetch(request);
      if (response.ok && path.endsWith("/next-turn")) {
        const { turn } = await response.clone().json();
        if (turn !== null) polls.push({ turn });
      }
      if (response.ok && path.endsWith("/turn-result"))
        resultReported.resolve();
      if (response.ok && decision === "after") {
        decisionReached.resolve();
        await releaseDecision.promise;
      }
      return response;
    },
  });
  let child: ReturnType<typeof Bun.spawn> | undefined;
  async function kill() {
    if (child === undefined) return;
    if (child.exitCode === null && child.signalCode === null) {
      process.kill(-child.pid, "SIGKILL");
    }
    await child.exited;
    child = undefined;
  }
  return {
    model,
    polls,
    decisionReached: decisionReached.promise,
    start() {
      resultReported = Promise.withResolvers<void>();
      const environment = {
        CONVERSATION_TOPICS_DIR: directory,
        CONVERSATION_STATUS_FILE: join(directory, "status.json"),
        WORKER_GATEWAY_URL: String(api.url),
        WORKER_EGRESS_CREDENTIAL_URL: String(api.url),
        LOG_LEVEL: "error",
        // A test host has no guard library; the worker image sets its own.
        WERFT_DEV_ALLOW_UNGUARDED_ENGINE: "1",
      };
      child = Bun.spawn(
        // Its entry, with a way to enrol that needs no Pod or volume.
        [
          process.execPath,
          "-e",
          `await (await import("./${ENTRY}")).main(undefined, { tokenFile: ${JSON.stringify(tokenFile)} });`,
        ],
        {
          cwd: REPO,
          detached: true,
          env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...environment },
          stdout: "inherit",
          stderr: "inherit",
        },
      );
      return resultReported.promise;
    },
    async crash() {
      const running = child;
      if (running === undefined)
        throw new Error("No conversation runtime to kill");
      await kill();
      return running.signalCode;
    },
    releaseDecision: () => releaseDecision.resolve(),
    async close() {
      try {
        await kill();
      } finally {
        releaseDecision.resolve();
        api.stop(true);
        model.stop();
        await rm(directory, { recursive: true, force: true });
        await rm(tokenFile, { force: true });
      }
    },
  };
}
