import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversationRuntimeEnrollResponseSchema } from "@werft-ai/contracts";
import {
  createConversationRuntimeEnrollment,
  createMemoryConversationRuntimeTokenStore,
} from "@werft-ai/platform";
import { ambiguousPathGuard } from "./ambiguous-path.ts";
import {
  conversationRuntimeEnrollmentSocketApp,
  serveConversationRuntimeEnrollment,
} from "./conversation-runtime-enrollment.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

function installation() {
  // Short: a socket's path has little room.
  const dir = mkdtempSync(join(tmpdir(), "enrol-"));
  dirs.push(dir);
  const tokens = createMemoryConversationRuntimeTokenStore();
  const service = createConversationRuntimeEnrollment({
    tokens,
    logger: { info: () => {}, warn: () => {} },
  });
  const serve = (socketPath: string) =>
    serveConversationRuntimeEnrollment({
      app: conversationRuntimeEnrollmentSocketApp(service),
      guard: ambiguousPathGuard({ warn: () => {} }),
      socketPath,
    });
  return { dir, tokens, serve };
}

const post = (socketPath: string, path: string) =>
  fetch(`http://api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      runtime_id: crypto.randomUUID(),
      seat: "3f2a9c1d7b44",
    }),
    unix: socketPath,
  } as RequestInit);

describe("the enrolment socket's file", () => {
  test("is open as soon as it is served, over one a killed API left, and goes when the API stops", async () => {
    const { dir, tokens, serve } = installation();
    const socketPath = join(dir, "enroll.sock");
    writeFileSync(socketPath, "left by an API that was killed");

    const served = serve(socketPath);
    expect(served).toBeDefined();
    try {
      const response = await post(
        socketPath,
        "/internal/conversation-runtime/enroll",
      );
      expect(response.status).toBe(200);
      const enrolled = conversationRuntimeEnrollResponseSchema.parse(
        await response.json(),
      );
      expect(
        (await tokens.list()).map(({ id, seat, enrolledVia }) => ({
          id,
          seat,
          enrolledVia,
        })),
      ).toEqual([
        { id: enrolled.token_id, seat: "3f2a9c1d7b44", enrolledVia: "socket" },
      ]);
      // Through the socket itself, too, enrolment is all there is.
      const leave = await post(
        socketPath,
        "/internal/conversation-runtime/leave",
      );
      expect(leave.status).toBe(404);
    } finally {
      await served?.stop();
    }
    expect(existsSync(socketPath)).toBe(false);
  });

  test("is not opened where no volume is mounted for it", () => {
    const { dir, serve } = installation();
    const unmounted = join(dir, "not-mounted");

    expect(serve(join(unmounted, "enroll.sock"))).toBeUndefined();
    expect(existsSync(unmounted)).toBe(false);
  });
});
