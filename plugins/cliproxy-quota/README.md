# cliproxy-quota

Formerly `heliowap/opencode-v2-cliproxy-quota`.

> [!NOTE]
> This is a community plugin. It is not built by the OpenCode team or the CLIProxyAPI team and is not affiliated with either.

Shows the quota of your [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) accounts and native OpenCode connections in OpenCode 2.

- **Desktop:** The quota pill sits just above the session composer, beside OpenCode’s activity pills. It shows the quota left for the selected model, such as `5h 58% · wk 82% left`. Open the pill for account quotas, reset times, and **Refresh quota**.
- **Terminal:** The prompt footer shows the same summary. The session sidebar lists every account for that provider with bars and reset times. `/quota` refreshes the data and shows the summary as a toast.

Percentages are the quota left, as in the CLIProxyAPI Management Center. A window is marked yellow at 20% left or less, and red at 5% left or less.

## Supported providers

| Provider | Windows | Source |
| --- | --- | --- |
| Codex | 5 hours and weekly | ChatGPT `wham/usage` |
| Claude | 5 hours, 7 days, and 7-day Fable | Anthropic `api/oauth/usage` |
| Devin | daily and weekly | Codeium `GetUserStatus` |
| Antigravity | 5 hours and weekly, per model group | Google `retrieveUserQuotaSummary` |
| OpenCode Go | 5 hours, weekly, and monthly | OpenCode server usage limits (Desktop Console sign-in), or the Go usage endpoint (separate API-key connection) |

Native OpenAI OAuth works with the **Codex browser (legacy)** and **Codex device code (legacy)** connections in OpenCode. It reads the active account directly, without CLIProxyAPI or a management key. Some plans have only a weekly window; the plugin shows only the windows the account reports. Native quota and proxy quota stay separate, even when both serve GPT models.

The newer **Sign in with ChatGPT** token-sharing connection has no documented quota endpoint. The Desktop pill links to [ChatGPT usage settings](https://chatgpt.com/settings/usage); the terminal’s `/quota` and sidebar show the same address. API-key connections show no native OpenAI subscription quota.

On Desktop 2.5.1, sign in with **OpenCode** and select an `opencode-go` model from your Console workspace. The pill reads the Go allowance from that session server’s usage limits. General Console models and budgets do not use the Go pill. The existing API-key reader still applies where OpenCode exposes a separate `opencode-go` connection. Both sources report consumed usage; the pill shows what is left.

The Claude Fable window limits only Fable models, so summaries include it only when a Fable model is selected. Account details always list it when reported. Models without a supported quota source show no pill or footer summary.

Antigravity splits its quota into a Gemini group and a group for Claude and GPT-OSS models. The plugin shows the group that serves the selected model.

The summary shows the account with the most quota left for each window, because CLIProxyAPI rotates requests to accounts that still have quota.

### Manual limit resets on Desktop

Select a Codex model and choose **Codex limit resets** in the quota pill. The list shows available saved resets by account, including their expiry when OpenAI reports it. Choose a reset and confirm the account. The pill refreshes quota after a successful redemption. This works with CLIProxyAPI Codex accounts and native legacy Codex OAuth connections.

For Claude through CLIProxyAPI, choose **Open Claude usage settings**. Claude shows available resets under **Limit resets**, where you can review and redeem them for the selected Claude account.

## Install

Requires OpenCode 2. The experimental Desktop integration targets OpenCode Desktop **2.5.1**. CLIProxyAPI quota additionally requires a running proxy with a management key (`remote-management.secret-key`).

```sh
opencode plugin add github:heliowap/opencode-plugins#main::path:plugins/cliproxy-quota
```

For Desktop, list the same package in the desktop app’s global `opencode.json(c)` under `plugins`. The app loads the GUI from its own background server; a package listed only in `cli.json` does not load there. For sessions on a remote server, also install the plugin in that server’s `opencode.json(c)` so it can answer quota requests.

Connect OpenAI on the server running the session for native OpenAI quota. On Desktop, sign in to OpenCode Console with an eligible workspace for Go quota. A separate Go API-key connection continues to work where OpenCode exposes one.

For Desktop CLIProxyAPI quota, set `CLIPROXY_MANAGEMENT_KEY` and, if the proxy uses a non-default address, `CLIPROXY_URL` in the environment of the OpenCode server running the session. For remote sessions that means the remote service’s environment; for local sessions it means the app’s background server environment. Desktop uses neither `managementKey` nor `baseURL` from plugin options, so a project cannot change where the server sends its key.

For terminal CLIProxyAPI quota, export the key in the shell where you start `opencode`, for example in `~/.zshrc`:

```sh
export CLIPROXY_MANAGEMENT_KEY="your-management-key"
```

Then open a new terminal and start `opencode`. A terminal UI that was already running keeps its old environment.

### Update an existing installation

OpenCode checks for GitHub plugin updates but does not install them automatically. To use newly published readers:

```sh
opencode plugin update github:heliowap/opencode-plugins#main::path:plugins/cliproxy-quota
```

Changes in a local checkout do not update a plugin installed from GitHub.

## Configure

The terminal plugin reads options first, then environment variables, then defaults. Desktop uses the session server’s environment and defaults for the proxy address and key.

| Option | Environment | Default | Meaning |
| --- | --- | --- | --- |
| `baseURL` (terminal only) | `CLIPROXY_URL` | `http://127.0.0.1:8317` | CLIProxyAPI address, without `/v1`. Use the final address; management requests do not follow redirects. |
| `managementKey` (terminal only) | `CLIPROXY_MANAGEMENT_KEY` | none | Management key. Required for proxy quota. Desktop uses only the server environment variable. |
| `intervalSeconds` | none | `60` | Refresh interval. The minimum is 10. |
| `providers` | none | `[]` | OpenCode provider IDs to treat as CLIProxyAPI. |
| `modelProviders` | none | `{}` | Model ID prefixes mapped to the proxy provider whose quota they use. |

The plugin also refreshes after every finished turn.

You usually do not need `providers`. Desktop compares the selected model’s effective `settings.baseURL`, including any selected variant override, with the proxy’s host and port. The terminal checks the provider’s `settings.baseURL`. List provider IDs only when the proxy sits behind another address, or to show proxy quota instead of native quota for a provider such as `openai`.

`modelProviders` overrides the [model ID rules](#how-it-works) for proxy models. For example, `{ "devin/gpt-": "codex" }` shows Codex quota instead of Devin quota for GPT models served through Devin. The value is a provider from the rules table: `codex`, `claude`, `devin`, `antigravity`, or `antigravity-3p`.

Pass non-secret options with the object form. Use `opencode.json(c)` on each session server for Desktop, and `~/.config/opencode/cli.json` for the terminal UI.

```jsonc
{
  "plugins": [
    {
      "package": "github:heliowap/opencode-plugins#main::path:plugins/cliproxy-quota",
      "options": { "intervalSeconds": 30 }
    }
  ]
}
```

## How it works

For native OpenAI OAuth and separate Go API-key connections, a server-side plugin method resolves the active connection and calls its quota endpoint: ChatGPT `wham/usage` or the legacy `opencode.ai/zen/go/v1/usage` route. For Console sign-in on Desktop, the session server handles Go authentication through OpenCode’s [usage limits API](https://opencode.ai/docs/build/api/#tag-usage). The plugin refreshes when the active credential changes, as well as on the regular refresh interval and after a finished turn.

For proxy accounts, the plugin calls `GET /v8/management/credentials` on CLIProxyAPI to list the accounts. In Desktop, this runs on the session’s OpenCode server, which returns only the selected model’s quota, account labels, reset times, and safe status information.

For each Claude, Codex, Devin, and Antigravity account, it then asks CLIProxyAPI's `POST /v8/management/requests/api-call` to call the upstream quota endpoint with each account's credential. These are the same requests the CLIProxyAPI Management Center makes, one per account on each refresh. Claude accounts are the exception: Anthropic rate-limits its usage endpoint, so the plugin caches each Claude probe for five minutes.

The plugin also reads the `quota.signals` that CLIProxyAPI recorded from the Claude and Codex rate-limit headers. Those signals change only when CLIProxyAPI serves a request, so they go stale after a manual reset, and they never include the Fable window. Each window shows whichever of the two was observed last.

If a request fails, the plugin keeps the last answer it got for that account, Fable included. It shows only the recorded signals until the first answer arrives. A window whose reset time has passed counts as renewed.

To pick the provider for the selected model, the plugin strips a `cpa-` prefix from the model ID and lowercases it. A `modelProviders` prefix wins first, in the order listed. Otherwise the rest matches in this order:

| Model ID | Provider |
| --- | --- |
| `ag-claude-`, `ag-gpt-oss`, `gpt-oss` | Antigravity, Claude and GPT group |
| `ag-`, `gemini-` | Antigravity, Gemini group |
| `codex-`, `gpt-`, `o<digit>` | Codex |
| `claude-` | Claude |
| `devin-`, `swe-` | Devin |

A `codex/`, `claude/`, or `devin/` prefix also works.

## Development

```sh
bun install
bun run build:gui
bun run typecheck
bun run test
bun script/check-tests.ts
```

`bun test` reports coverage and fails below 95% of lines or functions. `bun script/check-tests.ts` fails if any test still passes when every source function returns `undefined`. CI runs the type check, the tests, and that check in parallel on every push and pull request.

`bun run build:gui` uses the official GUI preset. Include the rebuilt `dist/gui-experimental.cjs` when changing the GUI: GitHub subdirectory installs use the prebuilt `./gui-experimental` export. The GUI smoke check uses a synthetic loopback proxy and a Desktop registry fixture.

`script/fake-proxy.ts` serves fake recorded quota signals on port 18317 with the key `test-key`, for testing the UI without a real proxy:

```sh
bun script/fake-proxy.ts &
CLIPROXY_URL=http://127.0.0.1:18317 CLIPROXY_MANAGEMENT_KEY=test-key opencode --standalone
```

See [CODING_STANDARDS.md](CODING_STANDARDS.md) before changing the code.

## License

MIT
