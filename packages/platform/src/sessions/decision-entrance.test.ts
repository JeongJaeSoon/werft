import { expect, test } from "bun:test";
import type { Caller } from "../access-control/policy.ts";
import type { PendingAnswerEntrance } from "../decision/index.ts";
import type { PendingRequestService } from "../decision/pending-service.ts";

// Compile-time proof: the services the channels call are the entrances
// decision/index.ts names. Drifting the signature breaks the typecheck.
type Implements<Service, Entrance> = Service extends Entrance ? true : false;
const pending: Implements<
  PendingRequestService,
  PendingAnswerEntrance<Caller>
> = true;

test("the pending service is the decision entrance", () => {
  expect(pending).toBe(true);
});
