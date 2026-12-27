import { expect, test } from "bun:test";
import type { SurfaceAppCleanupStore } from "../surface/ports/surface-app-cleanup.ts";
import type {
  SurfaceAppEvents,
  SurfaceAppLifecycle,
  SurfaceAppLookup,
  SurfaceAppStore,
} from "../surface/ports/surface-app-store.ts";
import type {
  SurfaceBindingAdmin,
  SurfaceBindingLookup,
  SurfaceBindingStore,
  SurfaceChannelLifecycle,
  SurfaceExternalShares,
} from "../surface/ports/surface-binding-store.ts";
import type {
  SurfaceMirrorEchoes,
  SurfaceOutboxCards,
  SurfaceOutboxDelivery,
  SurfaceOutboxDue,
  SurfaceOutboxStore,
  SurfaceOutboxWriter,
} from "./surface-outbox-store.ts";

// A method no narrow port lists fails to compile here, named in the error:
// a new method has to pick the port its users see it through.
const covered = <Whole, Parts>(
  all: [Exclude<keyof Whole, keyof Parts>] extends [never]
    ? true
    : Exclude<keyof Whole, keyof Parts>,
) => all;

test("every method of a whole surface store is in one of its narrow ports", () => {
  expect(
    covered<
      SurfaceOutboxStore,
      SurfaceOutboxWriter &
        SurfaceOutboxDue &
        SurfaceOutboxDelivery &
        SurfaceOutboxCards &
        SurfaceMirrorEchoes
    >(true),
  ).toBe(true);
  expect(
    covered<
      SurfaceAppStore,
      SurfaceAppLookup &
        SurfaceAppEvents &
        SurfaceAppLifecycle &
        SurfaceAppCleanupStore
    >(true),
  ).toBe(true);
  expect(
    covered<
      SurfaceBindingStore,
      SurfaceBindingAdmin &
        SurfaceBindingLookup &
        SurfaceChannelLifecycle &
        SurfaceExternalShares
    >(true),
  ).toBe(true);
});
