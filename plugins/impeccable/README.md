# impeccable

Runs the official [Impeccable](https://github.com/pbakaus/impeccable) design hook automatically while an OpenCode agent edits a UI project. The agent gets findings on the tool result, one chance to fix the rest before it stops, and your `PRODUCT.md` and `DESIGN.md` as session context.

Plugin id: `allcont.impeccable`. Not affiliated with Impeccable, and none of it is bundled: you install the official skill yourself.

[SPEC.md](SPEC.md) is the full contract: activation, timing, data, trust and known gaps.

## Requirements

- OpenCode 2.4.5. Linux; macOS is untested; Windows is unsupported.
- The official Impeccable skill, in the project or global:

  ```sh
  npx impeccable install --providers=opencode
  ```

  Verified with skill 4.13.2 (engine 0.1.36), and with engine 0.1.38.
- A `PRODUCT.md` or `DESIGN.md` in your project root or in a `package.json` workspace.

## Install

```sh
opencode plugin add 'github:heliowap/opencode-plugins#main::path:plugins/impeccable'
```

A global install is inert elsewhere: in a project it cannot serve, it registers nothing and never fails. It is also silent where there are no documents, or one clear target and no skill. Several documented workspaces (even with no skill installed), options that do not fit the project and files it cannot read write one line to the server's stderr.

**It runs the skill's launcher without asking, and a repository can ship its own copy of that skill. Documents are quoted into the session, even one that links outside the repository.** Read [Trust boundaries](SPEC.md#trust-boundaries) before opening repositories you do not trust.

## What it watches

| Your project | Target |
| --- | --- |
| One documented workspace | That workspace, even if the root also has documents |
| Several documented workspaces | The one you started OpenCode in; from elsewhere, none |
| Documents only at the root | The whole project |
| No documents | Nothing |

## Options

Both are optional. To choose for one project, add an entry to **that project's** `opencode.json`, repeating exactly the package string of your global entry:

```jsonc
// <project>/opencode.json
{
  "plugins": [
    {
      "package": "github:heliowap/opencode-plugins#main::path:plugins/impeccable",
      "options": { "targetDirectory": "apps/web" }
    }
  ]
}
```

The project's entry replaces the global one, options included. A different package string loads a second copy, which OpenCode rejects as a duplicate ID.

| Option | Meaning |
| --- | --- |
| `targetDirectory` | Watch this directory. It needs no `PRODUCT.md` or `DESIGN.md` |
| `skillDirectory` | Run this copy of the official skill, such as `~/.config/opencode/skills/impeccable` |

**Keep `targetDirectory` out of the global configuration.** There it applies to every repository, and activates any that has that path, documented or not.

OpenCode watches configuration changes. Use `/reload` to force a fresh activation after changing documents, workspaces or skill locations. A background server discards plugin output, so to see why the plugin is inactive, run a prompt with `opencode run --standalone --print-logs` and look for `[impeccable]`.

## What happens

| When | The agent gets |
| --- | --- |
| After `edit`, `write`, `patch` or `shell` changes a UI file | Findings on the tool result |
| A background shell ends | Findings in a message |
| It is about to stop | The final pass, which continues the turn at most once per prompt |
| It reads or changes a UI file | Your product and design documents as quoted context |

Clean files are silent. A check that cannot run says which files went unchecked and never fails the tool.

## Turn it off

- Findings only: run `<skill directory>/scripts/impeccable hooks off` in the target, or set `IMPECCABLE_HOOK_DISABLED=1` for the server. Context stays.
- One project: add `"-allcont.impeccable"` to its `plugins`.
- Everywhere: `opencode plugin remove 'github:heliowap/opencode-plugins#main::path:plugins/impeccable'`.

Rules and ignores are Impeccable's: configure them as the skill documents.

## Development

```sh
bun install
bun run typecheck
bun run test
OPENCODE_BIN=$(command -v opencode) bun run test:live   # Linux
```

The tests download the pinned official release into `.cache/`. Needs `node` (22.12 or newer) and `unzip`. See [Tests](SPEC.md#tests).
