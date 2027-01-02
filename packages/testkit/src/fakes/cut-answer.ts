/** A model server that begins every answer and then ends it with `error`. */
export function startFakeCutAnswerServer(error: {
  type: string;
  message: string;
}): { url: string; stop(): void } {
  const events: [string, object][] = [
    [
      "message_start",
      {
        message: {
          id: "msg_cut",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-4-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 5, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      { index: 0, content_block: { type: "text", text: "" } },
    ],
    [
      "content_block_delta",
      { index: 0, delta: { type: "text_delta", text: "Here is" } },
    ],
    ["error", { error }],
  ];
  const body = events
    .map(
      ([type, data]) =>
        `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
    )
    .join("");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(body, { headers: { "content-type": "text/event-stream" } }),
  });
  return {
    url: server.url.origin,
    stop: () => void server.stop(true),
  };
}
