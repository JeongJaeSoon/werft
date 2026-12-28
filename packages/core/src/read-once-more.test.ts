import { expect, test } from "bun:test";
import { type ApiClient, ApiError } from "@werft-ai/client";
import { READ_ONCE_MORE_MS, readOnceMore, withQueryScope } from "./index.ts";
import { sessionQuery, waitingSessionsQuery } from "./queries.ts";

const read = (dataUpdateCount: number) => ({ state: { dataUpdateCount } });

test("a list is read once more soon after its first answer, whatever it said, then at its own pace", () => {
  expect([0, 1, 2, 3].map((times) => readOnceMore()(read(times)))).toEqual([
    false,
    READ_ONCE_MORE_MS,
    false,
    false,
  ]);
  expect([1, 2].map((times) => readOnceMore(30_000)(read(times)))).toEqual([
    READ_ONCE_MORE_MS,
    30_000,
  ]);
});

test("the waiting list keeps its 30 s pace after that", () => {
  const { refetchInterval } = waitingSessionsQuery(
    withQueryScope({} as ApiClient, { actor: "user:u-1", workspace: "w-1" }),
  ) as unknown as { refetchInterval: ReturnType<typeof readOnceMore> };
  expect([1, 2].map((times) => refetchInterval(read(times)))).toEqual([
    READ_ONCE_MORE_MS,
    30_000,
  ]);
});

test("a session that answered 404 from the start is not read again, and one that was read before is", () => {
  const { refetchInterval } = sessionQuery(
    withQueryScope({} as ApiClient, { actor: "user:u-1", workspace: "w-1" }),
    "s-1",
  ) as unknown as {
    refetchInterval: (query: {
      state: { data: unknown; error: unknown };
    }) => number | false;
  };
  const gone = new ApiError(404, "NOT_FOUND", "no");
  const offline = new ApiError(0, "NETWORK_ERROR", "no");
  expect(
    [
      { data: undefined, error: null },
      { data: undefined, error: offline },
      { data: undefined, error: gone },
      { data: {}, error: gone },
    ].map((state) => refetchInterval({ state })),
  ).toEqual([5_000, 5_000, false, 5_000]);
});
