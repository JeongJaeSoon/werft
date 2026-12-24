**English** | [한국어](README.ko.md) | [日本語](README.ja.md)

![Werft: a shipwright otter building a wooden boat in a shipyard](assets/branding/banners/werft-readme-banner-1200x400.png)

# Werft

Werft is a self-hosted platform where a company builds AI agents and runs them on its own infrastructure.

## What you can do

- Create agents in the web console, attach skills and MCP servers, and keep their change history.
- Set tool permissions and require human approval.
- Start and follow sessions from Slack, the web console, the HTTP API or the TypeScript SDK.
- Run each session in its own isolated worker on the Claude Agent SDK, then pause, resume and restore it from checkpoints.
- Connect GitHub to work on repositories and open pull requests.
- Install on a single server with Docker Compose, or on Kubernetes with the Helm chart.

Provider keys and repository and object store credentials are never handed to workers. A live attempt can still call the allowed routes with its limited egress token.

## Quick start

You need macOS or Linux with Docker Engine 28+, Docker Compose 2.24.6+, `git`, `curl`, `jq` and `uuidgen`, and free ports 3000, 5432, 4566 and 3001.

```sh
git clone https://github.com/JeongJaeSoon/werft.git
cd werft
scripts/local.sh up --fake-model
```

The first run builds the images and can take about 10 minutes. Then open <http://127.0.0.1:3000> and sign in with a [demo account](docs/quickstart.md#웹-콘솔-데모-계정) (Korean page). The fake model needs no Anthropic key and only replies from scripts. `scripts/local.sh down` removes the stack **and all its data**.

For real Claude and API keys, see [Run a local trial server](https://jeongjaesoon.github.io/werft/en/run-server/dev-server/).

## Documentation

Everything is on the [documentation site](https://jeongjaesoon.github.io/werft/en/).

| To | Read |
| --- | --- |
| Install and upgrade a server | [Self-hosting](https://jeongjaesoon.github.io/werft/en/run-server/self-hosting/), [Upgrading](https://jeongjaesoon.github.io/werft/en/run-server/self-hosting/upgrade-kubernetes/) |
| Find published images, the Helm chart and the SDK | Published packages in [Self-hosting](https://jeongjaesoon.github.io/werft/en/run-server/self-hosting/) |
| Drive sessions with the SDK | [SDK quickstart](https://jeongjaesoon.github.io/werft/en/getting-started/quickstart/), [TypeScript SDK reference](https://jeongjaesoon.github.io/werft/en/sdk/) |
| Call the HTTP API | [API use case guide](https://jeongjaesoon.github.io/werft/en/reference/api-guide/) |
| See what changed and what operators must do | [Changelog](CHANGELOG.md) (Korean) |

## Contributing

These repository documents are in Korean. Tests and CI read some of them. The full index is [docs/README.md](docs/README.md).

| Document | Content |
| --- | --- |
| [Principles](docs/principles/product.md) | What the product is for, with its [design](docs/principles/design.md) and [security](docs/principles/security.md) principles |
| [Quickstart](docs/quickstart.md) | Start the local stack and run one session with curl |
| [Module map](docs/architecture/modules.md) | Which module each package and domain folder belongs to |
| [Table owners](docs/architecture/table-owners.md) | Which folder writes each database table |
| [CI checks](docs/ci/checks.md) | Required checks, other gates, and rules for retries and flaky tests |

## License

Werft is source-available under the [PolyForm Small Business License 1.0.0](LICENSE), except for two directories under the [Apache License 2.0](packages/sdk/LICENSE):

- `packages/sdk` (npm `@werft-ai/sdk`): Apache-2.0, including the whole npm distribution, which bundles code from `packages/client` and types from `packages/contracts` ([NOTICE](packages/sdk/NOTICE))
- `examples/`: Apache-2.0 ([examples/LICENSE](examples/LICENSE))
- Everything else (server, web console, other packages including `packages/client`, `packages/contracts` and `packages/ui`): PolyForm Small Business 1.0.0

In short, under the "Small Business" section of `LICENSE` (the English original governs):

- Use for your company's benefit is permitted if it has fewer than 100 employees and independent contractors in total and less than 1,000,000 USD (2019, adjusted by the US Bureau of Labor Statistics CPI) in total revenue in the prior tax year. Your company includes organizations that control it, are controlled by it or are under common control with it.
- For any other use, check `LICENSE` to see whether it is a permitted purpose, and if not, ask about a separate license.
- When you pass on a copy, include the license text (or its URL) and the `Required Notice:` line at the top of `LICENSE`.

As an additional permission, freee K.K. and organizations it controls may use, copy and modify the software for their own internal business operations regardless of size or revenue; see [LICENSE-FREEE.md](LICENSE-FREEE.md).

Evaluation and commercial licensing: jaesoon@94soon.dev
