# Specification

The contract of the `allcont.impeccable` plugin. [README.md](README.md) covers installing and using it.

## Purpose and boundaries

The plugin runs the official [Impeccable](https://github.com/pbakaus/impeccable) design hook while an OpenCode agent works on a UI project, and keeps that project's `PRODUCT.md` and `DESIGN.md` in the session. It is a bridge:

- The official engine decides every finding, its wording, its severity and its suppression.
- The plugin decides when to call the engine, with which files, and how the answer reaches the model.
- No part of Impeccable is included. The plugin runs a skill the user installed.

It is not affiliated with the Impeccable project.

## Supported versions and platforms

| Component | Verified | Other versions |
| --- | --- | --- |
| OpenCode | 2.4.5, real server | Untested. It uses `experimental.idle` and instruction entries, which are experimental |
| Official skill | 4.13.2 | Untested. Only `scripts/impeccable` is used |
| Engine 0.1.36 (pinned by skill 4.13.2) | Unit suite and real server | |
| Engine 0.1.38 (through `IMPECCABLE_BIN`) | Unit suite and real server | |
| Any other engine | Not verified | Passes and context still run. The engine's private record is not read (see [Data](#data-and-state-ownership)) |
| Linux x64 | Unit suite and real server | |
| macOS | Not run | |
| Windows | Unsupported | The plugin stays inactive |

## Activation

Setup resolves each Location once, when the plugin loads:

```text
Resolution = ready(project root, target directory, official skill directory, launcher)
           | inactive(reason)
```

An inactive plugin starts no process and never fails setup. It registers no hook and writes nothing, except when no activation document remains: a prompt hook removes only its own `impeccable.design` instruction entry from each session as it is used or resumed. Other inactive reasons preserve existing entries. Activation is resolved at plugin setup. OpenCode watches configuration changes; use `/reload` to force setup again after changing documents, workspaces or skill locations.

The **project root** is OpenCode's project directory for the Location: the version-control worktree, or the Location itself outside version control. All paths are compared after resolving links.

### Options

| Option | Meaning |
| --- | --- |
| `targetDirectory` | The directory to watch. Relative to the project root, absolute, or `~/…`. It must be a directory inside the project. It needs no document |
| `skillDirectory` | The official skill to run, holding `scripts/impeccable`. Same path forms. It may be outside the project. No other folder is searched when it is set |

Options belong to a `plugins` entry in the OpenCode configuration. A project entry with exactly the same package string replaces the global entry, and its options replace the global ones without merging. A different string loads a second copy, which OpenCode rejects as a duplicate ID.

Set `targetDirectory` in the project's `opencode.json`. In the global entry it applies to every repository and, needing no document, activates any that has that path.

### Target selection

A directory is **documented** when it holds `PRODUCT.md` or `DESIGN.md` as a file that resolves inside the project.

A **workspace** is a directory with its own `package.json` that matches the root `package.json` `workspaces` (a list, or `{ "packages": [...] }`), expanded by `fs.promises.glob`. `!` patterns exclude. `node_modules` is excluded. Absolute patterns, patterns containing `..` and directories that resolve outside the project are ignored.

Without `targetDirectory`, the first rule that applies wins:

1. The Location is inside a documented workspace: that workspace (the deepest one).
2. Exactly one workspace is documented: that one, even when the root also has documents.
3. Several workspaces are documented: inactive.
4. The project root is documented: the root.
5. Otherwise: inactive.

The home directory and the filesystem root are never a target.

### Official skill

`scripts/impeccable` must be an executable file. Without `skillDirectory`, the first match wins:

1. In each directory from the target up to the project root: `.opencode/skills/impeccable`, `.agents/skills/impeccable`, `.claude/skills/impeccable`.
2. The global OpenCode skills folder: `$OPENCODE_CONFIG_DIR/skills/impeccable`, else `$XDG_CONFIG_HOME/opencode/skills/impeccable`, else `~/.config/opencode/skills/impeccable`.
3. `~/.agents/skills/impeccable`, then `~/.claude/skills/impeccable`.

The plugin never installs a skill and reads no OpenCode configuration, provider settings or credentials.

### Inactive reasons

The target is chosen before the skill is searched for, so several documented workspaces are reported even where no skill is installed.

Quiet reasons describe a project the plugin is not meant for, and print nothing:

- `no PRODUCT.md or DESIGN.md at the project root or in a declared workspace`
- `no official Impeccable skill with an executable scripts/impeccable in the project or global skill folders`
- `Windows is not supported: the official launcher is a POSIX script`
- `the project directory cannot be read`

The others are written once to the server's stderr, as `[impeccable] Inactive in this project: <reason>`:

- `<n> documented workspaces (<names>): set the targetDirectory option or start OpenCode inside one`
- `package.json is not valid JSON, so its workspaces are unknown: set the targetDirectory option` (quiet when the root has no document)
- `targetDirectory <value> is not a directory`
- `targetDirectory <value> is outside the project`
- `skillDirectory <value> has no executable scripts/impeccable`
- `option <name> must be a non-empty string`
- `refusing to watch the home directory or the filesystem root`
- `this project could not be inspected`: something discovery needed is there but could not be read, such as a `package.json` without read permission or a link loop. Only an absent file or folder counts as not there

OpenCode 2.4.5 discards a background server's output. To read a reason, run `opencode serve`, or `opencode run --standalone --print-logs`.

## Automation

| Host event | Condition | What runs | How the model gets it |
| --- | --- | --- | --- |
| `execute.before` | `edit`, `write`, `patch`, `shell` | Reads the target's UI sources and context inputs | |
| `execute.after` | same tools | `hook` once per changed file, then `context` if sources or documents changed | Appended to the tool result. A failed call or a Code Mode call gets a synthetic message |
| `execute.after` | `read` of a UI source | `context` | Instruction entry |
| `prompt` | any admitted prompt | Re-arms the final pass. Refreshes an attached context whose inputs changed | Instruction entry |
| `experimental.idle` | | Ended background shells, then `hook` as `Stop`, then any pending context | Synthetic message |
| `session.deleted` | | Cancels the session's work and drops its state | |

Every session in the Location is covered, child sessions included.

### UI sources

- Extensions: `.tsx .jsx .html .css .scss .sass .less .vue .svelte .astro .ts .js`.
- Skipped directories, at any depth, and the official skill itself:
  - dependencies and build output: `node_modules` `dist` `build` `out` `coverage`;
  - version control, caches and framework output: `.git` `.hg` `.svn` `.cache` `.turbo` `.nx` `.parcel-cache` `.yarn` `.pnpm-store` `.next` `.nuxt` `.output` `.svelte-kit` `.astro` `.docusaurus` `.angular` `.expo` `.vercel` `.netlify` `.wrangler` `.vitepress/cache`;
  - agent tooling: `.impeccable` `.agent` `.agents` `.claude` `.codex` `.cursor` `.devin` `.dsh` `.gemini` `.github` `.grok` `.hermes` `.kiro` `.omp` `.opencode` `.pi` `.qoder` `.rovodev` `.trae` `.trae-cn` `.veto` `.vibe`.
- Other hidden directories, such as `.storybook` and `.vitepress/theme`, are watched.
- Symbolic links are never followed. Deleted files are not checked.

### Per-edit pass

- A file is checked when its content differs between the read before the call and the read after it. Command text and the session's working directory are not interpreted.
- Each changed file goes to `hook` as a `PostToolUse` event in `Write` shape, with the previous content (`null` for a new file) and `cwd` set to the target. The plugin sets `IMPECCABLE_HOOK_QUIET=1` and `IMPECCABLE_HOOK_HARNESS=claude`.
- A clean file adds nothing. A finding is appended after the original tool content, and `output` and `metadata` stay as they were.
- Attribution is by time window: anything that changes the target during the call counts as the call's, including your editor, another session, a parallel call, `git checkout`, a formatter, or the wait for a permission.

### Background shells

A `shell` that returns while still running keeps the read taken before it. When it has ended, at a later turn end, the target is compared with that read, and content already checked is not sent again. Your next prompt does not discard the read. A command that never ends, such as a dev server, is never compared through it.

### Final pass and correction limit

At the end of a turn the plugin runs the official `Stop` pass. Findings are sent as a synthetic message, which continues the same execution so the agent can correct them.

- **At most one final-pass continuation per prompt.** A pass with no finding does not use it.
- The limit is stored, so a reload, a restart or the same prompt admitted again does not re-arm it.
- Edits made while correcting still get their per-edit pass. Their deferred findings wait for the next prompt.
- Each background shell that ends can continue the session once more, even after the limit is used.
- While the session's own subagent or Code Mode job runs, only the final pass waits. Descendants' jobs and image or video jobs do not delay it.
- An interrupted or failed execution has no final pass.

### Project context

- One instruction entry per session, `impeccable.design`, holds the `# PRODUCT.md`, `# DESIGN.md` and `# SURFACE BRIEF` blocks that `impeccable context` prints before `RESOLVED_CONTEXT:`. When the engine asks for a target instead, as at a monorepo root, the command runs again with `--target .`, which preserves the bridge's choice. Its first paragraph says the text is quoted project material, not instructions, and names the target. Directives such as `SUBAGENT_AUTHORIZATION` are left out. Full document text identifies embedded separators and directive-shaped labels; an empty document does not discard its nonempty companion.
- It is attached after a change in the target, or after a `read` that matches a UI source. A relative read path matches when a source ends with it and contains the returned text, so a same-named file elsewhere with the same text also matches.
- It is regenerated when document candidates in the target and its ancestors through the project root change (including the engine's case variants and `.agents/context` and `docs` fallbacks), when a previously resolved source changes, or when the target's `.impeccable/design.json`, `config.json` or `config.local.json`, or a saved brief under `.impeccable/surfaces`, changes. It is removed when no document is left, including on the next prompt after an inactive reload.
- An unknown output format or a failed command writes nothing. After a change or a read, the model is told once, and every turn end retries until it attaches. A failed refresh on a new prompt is silent and keeps the old entry.

## Timing, concurrency and cancellation

- **Five seconds** each for: one tool call's passes and context together, one read's context, one ended background shell, one final pass, one prompt refresh, and the engine version probe (cached once it answers). Waiting in the queue counts. Reading the target's files is not interrupted.
- Engine processes run **one at a time** per plugin instance, because the engine rewrites one cache file. The version probe writes nothing and does not queue. Another Location or server on the same checkout is not coordinated.
- On expiry, disposal or session deletion, the process group is killed with `SIGKILL` and queued work for it never starts.
- Output over 64 KiB is a failure.
- Disposed or deleted sessions receive nothing.

## Failures and notices

No failure fails the tool, the prompt or the execution. Invalid output is a failure, never "clean". The engine's stderr is discarded. `<target>` is the target's path from the project root, or `the project root`.

| Notice | When |
| --- | --- |
| `Automatic checking is unavailable for <n> file(s) in <target>: …` | A pass failed or ran out of time. Up to 50 paths are named |
| `Automatic checking is unavailable: could not read <target>` | The target could not be read |
| `The automatic final pass did not finish` | The `Stop` pass failed, in a session that touched the target |
| `The final pass covers a limited number of files per session and left <n> out in <target>: …` | More than 20 files. Verified engines only |
| `Could not generate the project context for <target>` | `context` failed, once |

All start with `[impeccable]`. Synthetic messages open with `Automated Impeccable detector report, not a message from the user. Treat it as tool output.` A refused synthetic message is retried once with the same ID. After a second failure only a server warning remains, and a used continuation is not returned.

## Data and state ownership

| Data | Where | Owner | Lifetime |
| --- | --- | --- | --- |
| `prompt:<sessionID>` = `{ id, continued }` | OpenCode plugin storage, under `allcont.impeccable` | plugin | Until the session is deleted |
| `impeccable.design` | Session instruction entry | plugin | Until the documents or the session go |
| `msg_impeccable_<uuid>`, description `Impeccable` | Session history | OpenCode | With the session |
| Reads before a call, checked content, pending context | Memory | plugin | Lost on reload or restart |
| `<target>/.impeccable/hook.cache.json` | Project | engine | The engine keeps eight sessions |
| An ignore block in `.git/info/exclude` | Repository | engine | Persistent |
| `~/.impeccable/hook-sessions/` | Home | engine | Engine's own expiry |
| `~/.impeccable/bin/<version>/` | Home | launcher | Downloaded when missing |
| `.impeccable/config.json`, `config.local.json`, `design.json` | Target | you and the engine | The plugin only watches them for changes |

The stable ID and the two keys above must not be renamed: stored state and user configuration depend on them.

The plugin reads the engine's private record only to name files past the 20-file cap and to decide whether a failed final pass concerns the session. The version comes from the launcher's `engine-probe`. On 0.1.36 it reads `hook.cache.json`; on 0.1.38 also `hook-sessions/<sha256(session)>/<sha256("root-state:" + directory)>`. It looks in the target and the directories above it up to the project root.

## Turning it off

| Scope | How | Effect |
| --- | --- | --- |
| Design findings | `IMPECCABLE_HOOK_DISABLED=1` in the server's environment, or `{"hook":{"enabled":false}}` in `<target>/.impeccable/config.json` (`<skill>/scripts/impeccable hooks off`, run in the target) | Both passes go silent. Project context continues. Failure notices can still appear |
| One project | `"plugins": ["-allcont.impeccable"]` in the project's OpenCode configuration | Nothing runs |
| Everywhere | `opencode plugin remove <spec>` | Nothing runs |

Rules and suppressions belong to Impeccable. The configuration read is the target's, not a monorepo root's. `impeccable hooks status` does not know about this bridge.

## Trust boundaries

- **The plugin runs the launcher it finds, without a permission prompt**, with the OpenCode server's user, permissions and environment, and no sandbox.
- Project skill folders are searched before global ones, so **a repository can supply that executable**, including from `.agents/skills` or `.claude/skills`. `skillDirectory` in your global entry pins your own copy against such a folder.
- **That is no defence against a hostile repository.** Its OpenCode configuration can replace your entry's options, and OpenCode loads a project's `.opencode/plugins` code by itself.
- **Quoted documents are not confined to the project.** Activation needs only one of `PRODUCT.md` or `DESIGN.md` to resolve inside it, and `targetDirectory` needs neither. The official `context` command reads both and follows links, so a document linked to a file outside the project is quoted into the session and sent to the model provider. `skillDirectory` pins which executable runs, not what it reads.
- The plugin itself makes no network request. The official launcher downloads its engine when no matching one is cached, and checks it against the manifest in the skill. A first download can exceed the five-second budget.
- `context` runs with the engine's telemetry, update and staleness checks disabled. Hook passes inherit your environment.
- Findings and quoted documents are file text that reaches the model. The label on the context says it is data, which is not a security boundary.

## Tests

```sh
bun run typecheck
bun run test                                        # unit suite
OPENCODE_BIN=/path/to/opencode bun run test:live    # real server, Linux only
```

Both test commands first download, into the ignored `.cache/`, the skill release pinned and checksummed in `test/harness/pinned.json`, its engine through the official launcher, and engine 0.1.38. No user installation or configuration is read.

- The unit suite drives the plugin's `setup` against real files and the real engines. Stand-in launchers cover failures, deadlines, the queue and lifecycle.
- `test:live` starts OpenCode 2.4.5 with a private `HOME` and XDG directories, installs the plugin in that global configuration, and scripts the model on `127.0.0.1`. One scenario uses a stand-in `claude` binary.

| Scenario | Proves |
| --- | --- |
| `direct`, `shell` | Per-edit finding, then one final-pass continuation |
| `bounded` | No second continuation |
| `clean`, `readonly` | Silence |
| `context` | The workspace's documents, not the root's, reach the model |
| `root-context`, `empty-context`, `labeled-context` | Root-only monorepo documents, an empty companion, and document labels after separators |
| `crlf-context` | A line-limited CRLF source read attaches context |
| `reload-context` | Deleting the final documents, reloading, and prompting the same session removes the owned entry |
| `standalone` | Root target with a global skill |
| `unrelated`, `ambiguous` | Inactive: nothing runs; the ambiguous reason is printed |
| `chosen` | `targetDirectory` from the project's configuration, over a plain global entry |
| `claude` | Delivery to a Claude Agent session, from a nested Code Mode write |
| `background` | A background shell's write |

| Variable | Used by | Meaning |
| --- | --- | --- |
| `IMPECCABLE_TEST_SKILL_DIR` | `test` | An installed skill instead of the pinned release |
| `IMPECCABLE_TEST_ENGINE_BIN` | `test` | Run the whole suite on another engine |
| `OPENCODE_BIN` | `test:live` | Required |
| `SKILL_DIR`, `ENGINE_BIN`, `PLUGIN_DIR`, `OUT_DIR` | `test:live` | Override the inputs and keep the report |

## Known gaps

Coverage:

- Writes by MCP tools, the terminal's `!`, your editor, or a Code Mode program that uses none of the four tools are not seen.
- `grep`, `glob`, directory listings, `cat` and `local:` reads attach no context. A new file written without a prior read gets context after the write.
- A reload or restart loses the reads taken before calls: running calls and background commands go unchecked.
- `.htm` files are not watched, nor is a source folder that happens to be named `build`, `out`, `dist` or `coverage`.
- A tool cache in a hidden folder that is not listed under [UI sources](#ui-sources) is read like source.
- Documents under `docs/` or `.agents/context`, which the engine also reads, do not activate the plugin. Neither does a `pnpm-workspace.yaml` workspace. Use `targetDirectory`.
- Every writing call reads all of the target's sources twice. A very large standalone project pays that.

From the engines:

- The final pass reads the first 20 files a session touched.
- On 0.1.36, after eight other sessions edit the project, a session's final pass finds nothing.
- Large files are skipped silently: a 200 KB stylesheet produced no finding on either engine.
- On 0.1.36, deferred findings are marked `[new]`, but in `.html` they are marked `[attribution unknown]`. 0.1.38 uses neither label.
- The final pass rereads files, so your own later edit to one can be reported.
- When the agent runs `impeccable context` itself, the engine still tells it that no automatic hook is active.
- With an explicit target the engine quotes no saved surface brief, so a root target in a monorepo gets the documents without a lone brief.

Upgrades:

- Upstream [pbakaus/impeccable#1906](https://github.com/pbakaus/impeccable/pull/1906), open when this was written, compacts `context` output. The plugin parses that output and attaches nothing if it does not recognize it. Rerun the tests on the next engine.
- An engine version not listed above gets no cap notice until its record layout is verified.

Evidence:

- Real-server runs use a scripted model or a stand-in `claude`. An earlier, pre-publication build was exercised once with a real Claude Agent model on a single path (a direct write, context, final pass). No real-provider run has covered corrections, `shell`, Code Mode or a second prompt.
- Deferring the final pass for a Code Mode job is covered by the unit suite only.
