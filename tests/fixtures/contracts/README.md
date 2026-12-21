# Contract fixtures

One response per endpoint, for `packages/testkit/src/fakes/contracts.test.ts`.
The test compares keys and types, not values. It lists what each fake leaves
out, so a field the fake drops turns it red.

The `contract-record` workflow (run by hand) records new shapes with every
string and number blanked, except the `type` and `kind` names. A person copies
the shapes here in a pull request.

The first versions come from public documentation. Tokens and the message,
tool use, request, node and container ids are replaced with `redacted`. Other
example values from the documentation stay, such as the Slack team, user, bot
and channel ids and the GitHub repository id.

| File | Source |
| --- | --- |
| `slack/auth.test*.json` | https://docs.slack.dev/reference/methods/auth.test (bot token success, invalid token) |
| `slack/chat.postMessage.json` | https://docs.slack.dev/reference/methods/chat.postMessage |
| `github/installation-token.json` | `installation-token` example of github/rest-api-description. The repository object is cut to `id`, `node_id`, `name` and `full_name`. |
| `anthropic/message.json` | https://platform.claude.com/docs/en/api/messages/create |
| `anthropic/message-stream.json` | https://platform.claude.com/docs/en/build-with-claude/streaming (tool use stream, first event of each kind) |
| `anthropic/error.json` | https://platform.claude.com/docs/en/api/errors |
| `anthropic/models.json` | https://platform.claude.com/docs/en/api/models/list (`capabilities` emptied) |
| `kube/api-versions.json`, `kube/api-group-list.json`, `kube/api-resource-list.json` | `api/discovery/` of kubernetes/kubernetes, cut to the `apps` group and `deployments` |
| `kube/status-not-found.json` | kubernetes/community, API conventions |
