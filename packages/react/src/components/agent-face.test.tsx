import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import type { AgentCharacter } from "@werft-ai/contracts";
import { agentsQuery, usableAgentsQuery, withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";

const { render } = await setupDom();
const { WerftProvider } = await import("../provider.tsx");
const { AgentFace } = await import("./agent-face.tsx");
type FacedAgent = Parameters<typeof AgentFace>[0]["agent"];

const client = withQueryScope({} as ApiClient, {
  actor: "user:u-1",
  workspace: "w-1",
});
const CRAB: AgentCharacter = { kind: "crab", color: "red" };
const BOAT: AgentCharacter = { kind: "boat", color: "blue" };

/** The face drawn beside `agent` where the host has read `listed` and `usable`. */
function faceOf(
  agent: FacedAgent,
  listed?: readonly FacedAgent[],
  usable?: readonly FacedAgent[],
) {
  const queries = new QueryClient();
  if (usable)
    queries.setQueryData(usableAgentsQuery(client).queryKey, usable as never);
  if (listed)
    queries.setQueryData(agentsQuery(client).queryKey, {
      items: listed,
      next_cursor: null,
    } as never);
  const { container } = render(
    <QueryClientProvider client={queries}>
      <WerftProvider
        client={client}
        locale="ko"
        renderLink={({ children }) => <span>{children}</span>}
      >
        <AgentFace agent={agent} />
      </WerftProvider>
    </QueryClientProvider>,
  );
  const face = container.querySelector<HTMLElement>(
    "[data-slot=character], [data-slot=avatar]",
  );
  return face?.dataset.kind ?? face?.textContent;
}

describe("AgentFace", () => {
  test("draws the character the answer carries", () => {
    expect(faceOf({ name: "배포 지기", character: CRAB })).toBe("crab");
  });

  test("else takes it from the list already read, by id before name", () => {
    const listed = [
      { id: "a", name: "배포 지기", character: CRAB },
      { id: "b", name: "문서 지기", character: BOAT },
    ];
    expect(faceOf({ id: "b", name: "배포 지기" }, listed)).toBe("boat");
    expect(faceOf({ name: "배포 지기" }, listed)).toBe("crab");
  });

  test("finds one of another team among those the person may talk to", () => {
    const listed = [{ id: "a", name: "배포 지기", character: CRAB }];
    const usable = [
      { id: "a", name: "배포 지기", character: CRAB },
      { id: "b", name: "문서 지기", character: BOAT },
    ];
    expect(faceOf({ id: "b", name: "문서 지기" }, listed, usable)).toBe("boat");
    expect(faceOf({ name: "문서 지기" }, listed, usable)).toBe("boat");
    // In both lists it is still one agent, not two of a name.
    expect(faceOf({ name: "배포 지기" }, listed, usable)).toBe("crab");
    expect(faceOf({ id: "b", name: "문서 지기" }, undefined, usable)).toBe(
      "boat",
    );
  });

  test("stands two letters in for one it cannot tell or draw", () => {
    const twins = [
      { id: "a", name: "Deploy Bot", character: CRAB },
      { id: "b", name: "Deploy Bot", character: BOAT },
    ];
    expect(faceOf({ name: "Deploy Bot" }, twins)).toBe("DB");
    expect(faceOf({ id: "gone", name: "Deploy Bot" }, twins)).toBe("DB");
    expect(faceOf({ name: "Deploy Bot" })).toBe("DB");
    expect(
      faceOf({
        name: "Deploy Bot",
        character: { kind: "not-drawn-yet", color: "red" } as never,
      }),
    ).toBe("DB");
  });

  test("draws one without a provider too", () => {
    const { container } = render(
      <AgentFace agent={{ name: "Deploy Bot" }} size="lg" />,
    );
    expect(container.textContent).toBe("DB");
  });
});
