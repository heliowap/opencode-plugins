# opencode-plugins

Every OpenCode plugin from `heliowap`, one per directory under `plugins/`. Install only the ones you want.

## Plugins

| Directory | Plugin ids | Description |
| --- | --- | --- |
| `base-check` | `base-check` | Tells an OpenCode session how stale its git base is, before the first prompt runs, without touching the working tree |
| `cliproxy-quota` | `cliproxy.quota.server`, `cliproxy.quota`, `cliproxy.quota.refresh` | Shows CLIProxyAPI and native account quota in the terminal and Desktop |
| `cold-read` | `cold-read` | Makes agents ask the user self-contained questions: rejects terse questions once with a cold-read checklist |
| `goal` | `goal`, `goal.status`, `goal.controls` | Codex-style `/goal`: a persistent, audited objective that keeps a session working across turns |
| `impeccable` | `allcont.impeccable` | Runs the official Impeccable design hook automatically while OpenCode edits a documented UI project |
| `model-policy` | `model-policy` | Enforces the model route of delegated subagent work. Absorbs the former `heliowap/opencode-v2-model-routes`, which restricted OpenAI and Anthropic models in the catalog to approved providers. |
| `protect-agents-md` | `protect-agents-md` | Denies agent edits to the global `AGENTS.md` until the user approves them |
| `redact-secrets` | `redact-secrets` | Masks secrets in tool results and errors |
| `tps-meter` | `tps.meter.server`, `tps.meter` | Shows live tokens per second in the terminal and Desktop |
| `unpushed-work` | `local.unpushed-work` | After each successful turn, reports uncommitted and unpushed work across local repositories |

Imported from the former `heliowap/opencode-v2-*` repositories, since deleted; the name-to-SHA map lives in `evidence/subtree-imports.tsv`.

## Install

Interactive (pick from a numbered list, then confirm):

```sh
./install.ts
```

Non-interactive:

```sh
./install.ts --all
./install.ts goal tps-meter
./install.ts --dry-run --all   # print the commands, run nothing
```

The installer runs `opencode plugin add` for each plugin and keeps going if one fails. It prints a summary and exits 1 if any install failed. An unknown name exits 2 and installs nothing. With no arguments and no TTY it prints usage and exits 2.

`OPENCODE_PLUGINS_INTERACTIVE=1` forces the interactive prompt when stdin is not a TTY. It exists for the tests only.

Manually, one plugin at a time:

```sh
opencode plugin add 'github:heliowap/opencode-plugins#main::path:plugins/<name>'
```

Or list the specs in your OpenCode config:

```json
{
  "plugins": [
    "github:heliowap/opencode-plugins#main::path:plugins/goal",
    "github:heliowap/opencode-plugins#main::path:plugins/tps-meter"
  ]
}
```

For OpenCode Desktop 2.5.1, add [cliproxy-quota](plugins/cliproxy-quota/README.md) or
[tps-meter](plugins/tps-meter/README.md) to the global `opencode.jsonc` on the computer
running the app. Each package includes its Desktop interface.

## Development

```sh
bun install && bun run check
```

Adding a plugin, host suites, install proofs, and evidence: [docs/development.md](docs/development.md).

## Issues

File issues in this repository with a `plugin:<name>` label, for example `plugin:goal`.
