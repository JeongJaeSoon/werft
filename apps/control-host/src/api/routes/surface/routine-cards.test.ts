import { describe, expect, test } from "bun:test";
import {
  listRoutineCardsResponseSchema,
  pressRoutineCardResponseSchema,
  type RoutineCardView,
} from "@werft-ai/contracts";
import { type RoutineCardViews, SessionServiceError } from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerRoutineCardRoutes } from "./routine-cards.ts";

const createApiApp = recordRouteErrors("routes/surface/routine-cards.test.ts");

const headers = { Authorization: bearerFor(crypto.randomUUID()) };
const words = {
  name: "Morning notes",
  instructions: "Read the channel and say what waits.",
  schedule: { kind: "daily" as const, time: "09:00" },
  time_zone: "Asia/Seoul",
};
const card = (channel: string | null): RoutineCardView =>
  ({
    id: crypto.randomUUID(),
    agent_id: crypto.randomUUID(),
    act: "change",
    routine_id: crypto.randomUUID(),
    version: 2,
    state: "open",
    before: words,
    after: { ...words, name: "Notes" },
    channel_id: channel,
    channel_name: channel && "deploys",
    in_thread: false,
    turn_id: "7",
    decided_by_user_id: null,
    decided_at: null,
  }) as RoutineCardView;

const app = (cards: Partial<RoutineCardViews>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerRoutineCardRoutes(router, cards as RoutineCardViews),
  });
const refusing =
  (code: ConstructorParameters<typeof SessionServiceError>[0]) => async () => {
    throw new SessionServiceError(code, "refused");
  };

describe("GET /v1/routine-cards", () => {
  const path = "/v1/routine-cards";

  test("answers the cards of the one place asked for, a channel withheld or not", async () => {
    const items = [card("C0DEPLOYS"), card(null)];
    const asked: unknown[] = [];
    const place = { topic_id: crypto.randomUUID() };
    const response = await app({
      list: async (_caller, query) => {
        asked.push(query);
        return { items };
      },
    }).request(`${path}?topic_id=${place.topic_id}`, { headers });
    expect(response.status).toBe(200);
    expect(listRoutineCardsResponseSchema.parse(await response.json())).toEqual(
      { items },
    );
    expect(asked).toEqual([place]);
  });

  test("takes one place, and keeps the service's refusals", async () => {
    const id = crypto.randomUUID();
    for (const query of ["", `?session_id=${id}&topic_id=${id}`]) {
      const response = await app({}).request(`${path}${query}`, { headers });
      expect(response.status).toBe(400);
    }
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app({ list: refusing(code) }).request(
        `${path}?session_id=${id}`,
        { headers },
      );
      expect(response.status).toBe(status);
    }
  });
});

describe("POST /v1/routine-cards/{id}/press", () => {
  const press = (
    cards: Partial<RoutineCardViews>,
    id: string,
    body: unknown = { version: 2 },
  ) =>
    app(cards).request(`/v1/routine-cards/${id}/press`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  test("presses the card as it was shown, and answers what came of it", async () => {
    const shown = card(null);
    const pressed: unknown[] = [];
    const response = await press(
      {
        press: async (_caller, id, version) => {
          pressed.push([id, version]);
          return { outcome: "changed", card: shown };
        },
      },
      shown.id,
    );
    expect(response.status).toBe(200);
    expect(pressRoutineCardResponseSchema.parse(await response.json())).toEqual(
      { outcome: "changed", card: shown },
    );
    expect(pressed).toEqual([[shown.id, 2]]);
  });

  test("takes a version, and keeps the service's refusals", async () => {
    const id = crypto.randomUUID();
    expect((await press({}, id, {})).status).toBe(400);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["AGENT_NOT_RUNNABLE", 409],
      ["REVISION_CONFLICT", 409],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      expect((await press({ press: refusing(code) }, id)).status).toBe(status);
    }
  });
});
