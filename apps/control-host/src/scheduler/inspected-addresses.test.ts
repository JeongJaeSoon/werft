import { describe, expect, test } from "bun:test";
import type { ContainerSummary } from "@werft-ai/execution-local-docker";
import {
  inspectedAddresses,
  inspectedServicesFromEnv,
} from "./inspected-addresses.ts";

const container = (
  project: string,
  service: string,
  networks: Record<string, { IPAddress?: string; GlobalIPv6Address?: string }>,
  State = "running",
): ContainerSummary => ({
  Id: `${project}-${service}`,
  Labels: {
    "com.docker.compose.project": project,
    "com.docker.compose.service": service,
  },
  Names: [`/${project}-${service}-1`],
  NetworkSettings: { Networks: networks },
  State,
});

const target = {
  project: "werft",
  services: new Set(["maintenance", "conversation-runtime", "localstack"]),
};

describe("inspectedServicesFromEnv", () => {
  test("reads the services and the project the deployment renders", () => {
    expect(
      inspectedServicesFromEnv({
        INSTALLATION_INSPECTED_SERVICES: " maintenance, localstack ,",
        INSTALLATION_INSPECTED_PROJECT: " werft ",
      }),
    ).toEqual({
      project: "werft",
      services: new Set(["maintenance", "localstack"]),
    });
  });

  test("unset or empty, there is nothing to inspect", () => {
    expect(inspectedServicesFromEnv({})).toBeNull();
    expect(
      inspectedServicesFromEnv({
        INSTALLATION_INSPECTED_SERVICES: " , ",
        INSTALLATION_INSPECTED_PROJECT: "werft",
      }),
    ).toBeNull();
  });

  test("services with no project stop the start: never every project's containers, never none", () => {
    for (const project of [undefined, "", "  "]) {
      expect(() =>
        inspectedServicesFromEnv({
          INSTALLATION_INSPECTED_SERVICES: "maintenance",
          INSTALLATION_INSPECTED_PROJECT: project,
        }),
      ).toThrow(/INSTALLATION_INSPECTED_PROJECT is not/);
    }
  });
});

describe("inspectedAddresses", () => {
  test("tells every address of a named service, on the network attached beside its own among them, both families", async () => {
    const asked: string[][] = [];
    const addresses = await inspectedAddresses(
      {
        listContainers: async (labels) => {
          asked.push(labels);
          return [
            container("werft", "maintenance", {
              werft_default: { IPAddress: "172.30.1.9", GlobalIPv6Address: "" },
              extra: { IPAddress: "172.31.7.2", GlobalIPv6Address: "fd00::9" },
            }),
            container("werft", "conversation-runtime", {
              "werft_conversation-runtime": { IPAddress: "172.30.45.3" },
            }),
          ];
        },
      },
      target,
    );
    expect(addresses.sort()).toEqual([
      "172.30.1.9",
      "172.30.45.3",
      "172.31.7.2",
      "fd00::9",
    ]);
    // Only this project's containers are asked for.
    expect(asked).toEqual([["com.docker.compose.project=werft"]]);
  });

  test("a server of the operator's in the same project is not told, and neither is a named service of another project", async () => {
    const addresses = await inspectedAddresses(
      {
        listContainers: async () => [
          container("werft", "fake-mcp", {
            werft_default: { IPAddress: "172.30.1.4" },
          }),
          container("other", "maintenance", {
            other_default: { IPAddress: "172.40.1.9" },
          }),
          container("werft", "localstack", {
            werft_default: { IPAddress: "172.30.1.6" },
          }),
        ],
      },
      target,
    );
    expect(addresses).toEqual(["172.30.1.6"]);
  });

  test("an address the daemon leaves unset, or words that are none, is no address", async () => {
    const addresses = await inspectedAddresses(
      {
        listContainers: async () => [
          container("werft", "maintenance", {
            werft_default: {
              IPAddress: "172.30.1.9",
              GlobalIPv6Address: "invalid IP",
            },
            none: { IPAddress: "" },
          }),
        ],
      },
      target,
    );
    expect(addresses).toEqual(["172.30.1.9"]);
  });

  test("a container that is not running holds none, with or without networks in the listing", async () => {
    const exited = container("werft", "maintenance", {}, "exited");
    const bare: ContainerSummary = {
      ...container("werft", "localstack", {}, "exited"),
      NetworkSettings: null,
    };
    expect(
      await inspectedAddresses(
        { listContainers: async () => [exited, bare] },
        target,
      ),
    ).toEqual([]);
  });

  test("a paused container still holds its addresses, and they are told", async () => {
    // Not running, and no one to answer for now; resumed, it answers at
    // the same addresses.
    expect(
      (
        await inspectedAddresses(
          {
            listContainers: async () => [
              container(
                "werft",
                "maintenance",
                {
                  werft_default: { IPAddress: "172.30.1.9" },
                  extra: { IPAddress: "172.31.7.2" },
                },
                "paused",
              ),
            ],
          },
          target,
        )
      ).sort(),
    ).toEqual(["172.30.1.9", "172.31.7.2"]);
  });

  test("read again once a network is detached, the address held there is not told: a read is of now, and keeps nothing of the one before", async () => {
    let listing = [
      container("werft", "maintenance", {
        werft_default: { IPAddress: "172.30.1.9" },
        extra: { IPAddress: "172.31.7.2" },
      }),
    ];
    const docker = { listContainers: async () => listing };
    expect((await inspectedAddresses(docker, target)).sort()).toEqual([
      "172.30.1.9",
      "172.31.7.2",
    ]);
    // Told on, 172.31.7.2 would stay refused for the operator's server
    // that takes it next.
    listing = [
      container("werft", "maintenance", {
        werft_default: { IPAddress: "172.30.1.9" },
      }),
    ];
    expect(await inspectedAddresses(docker, target)).toEqual(["172.30.1.9"]);
  });

  test("a running container whose networks the listing does not hold is not told as one with none", async () => {
    const { NetworkSettings: _, ...bare } = container(
      "werft",
      "maintenance",
      {},
    );
    await expect(
      inspectedAddresses(
        {
          listContainers: async () => [
            container("werft", "localstack", {
              werft_default: { IPAddress: "172.30.1.6" },
            }),
            bare,
          ],
        },
        target,
      ),
    ).rejects.toThrow(/networks are not in the daemon's listing/);
  });
});
