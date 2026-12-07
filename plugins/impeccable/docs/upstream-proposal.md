# Upstream proposal: a native OpenCode design hook

Status: **not submitted**. Nothing has been posted to [pbakaus/impeccable](https://github.com/pbakaus/impeccable). A person submits it, not an agent. Reference behavior is specified in [SPEC.md](../SPEC.md).

## Policy and sources

Checked 2026-12-07 against upstream `main` at [`d94baf8`](https://github.com/pbakaus/impeccable/commit/d94baf8aebc4a470f0e81cddcb0795d7bf4b76a8).

| Rule | Source |
| --- | --- |
| Outside contributions are issue-first: no PR until a maintainer has discussed the change in an issue and asked for, or clearly approved, a PR. | [AGENTS.md, L99-L103](https://github.com/pbakaus/impeccable/blob/d94baf8/AGENTS.md?plain=1#L99-L103) |
| An AI agent not operating under instructions from `pbakaus` or `abdulwahabone` must not create issues or PRs. If asked to anyway, it adds `AI_PR_NOTICE.txt` to the diff instead of using GitHub. There is no upstream diff here, so there is no such file. | [AGENTS.md, L105-L109](https://github.com/pbakaus/impeccable/blob/d94baf8/AGENTS.md?plain=1#L105-L109) |
| AI assistance is disclosed in commits, PR descriptions, comments and issue text. | [AGENTS.md, L105](https://github.com/pbakaus/impeccable/blob/d94baf8/AGENTS.md?plain=1#L105) |
| Feature requests use the template, and a PR waits for maintainer approval. | [Feature request template](https://github.com/pbakaus/impeccable/blob/d94baf8/.github/ISSUE_TEMPLATE/feature_request.md) |
| A new issue is labelled `needs triage` automatically. That label is not approval. | [sheriff.yml](https://github.com/pbakaus/impeccable/blob/d94baf8/.github/workflows/sheriff.yml) |

The gap on that commit: the [README](https://github.com/pbakaus/impeccable/blob/d94baf8/README.md?plain=1#L78) does not offer the design hook for OpenCode, [HARNESSES.md](https://github.com/pbakaus/impeccable/blob/d94baf8/docs/HARNESSES.md?plain=1#L77-L88) records no hook surface for it, [`resolve_harness`](https://github.com/pbakaus/impeccable/blob/d94baf8/crates/hook/src/hook_lib.rs#L2410) has no `opencode` value, and [CLI-CONTRACT.md](https://github.com/pbakaus/impeccable/blob/d94baf8/docs/CLI-CONTRACT.md?plain=1#L1614) has `context` emit `MANUAL_DETECTOR_REQUIRED`.

## Precedents

| Upstream item | State on 2026-12-07 | Relevance |
| --- | --- | --- |
| Hermes design hook: [#1178](https://github.com/pbakaus/impeccable/issues/1178), [#1209](https://github.com/pbakaus/impeccable/pull/1209) | Merged | Native plugin in the skill payload, with its own harness value, installer and `context` detection. |
| Pi design hook: [#1400](https://github.com/pbakaus/impeccable/issues/1400), [#1826](https://github.com/pbakaus/impeccable/pull/1826) | Issue open and approved; PR open, not merged | Maintainers asked for the [event mapping first](https://github.com/pbakaus/impeccable/issues/1400#issuecomment-6872149086), then a [minimum version, real-session trace and Windows status](https://github.com/pbakaus/impeccable/issues/1400#issuecomment-7334442262). |
| DeepSeek Harness design hook: [#1663](https://github.com/pbakaus/impeccable/issues/1663), [#1796](https://github.com/pbakaus/impeccable/pull/1796) | Issue open and approved; PR open, not merged | [Review asked](https://github.com/pbakaus/impeccable/issues/1663#issuecomment-7334442670) for patch edits, a native harness value, the harness working directory, status and fallback awareness, and the OS tested. |
| OpenClaw skill and hook: [#1699](https://github.com/pbakaus/impeccable/issues/1699) | Open request, no response | Same pattern, another host. |
| OpenCode `/impeccable` command: [#474](https://github.com/pbakaus/impeccable/issues/474), [#483](https://github.com/pbakaus/impeccable/pull/483) | Merged | The reporter listed a detector plugin as out of scope. That is not a maintainer rejection. |
| OpenCode subagents: [#1716](https://github.com/pbakaus/impeccable/issues/1716) | Open request, no response | Same host, different feature. |
| OpenCode Loop wake plugin: [#1581](https://github.com/pbakaus/impeccable/pull/1581), [#1882](https://github.com/pbakaus/impeccable/pull/1882) | Both merged: added, then withdrawn | Loop, not the design hook. #1882 quotes the owner: "supporting agents half-way is no good". |
| APM distribution: [#289](https://github.com/pbakaus/impeccable/issues/289#issuecomment-6205043679) | Closed, not planned | A third distribution channel was declined, so the draft asks for a payload instead. |
| Portable agent plugin: [#534](https://github.com/pbakaus/impeccable/issues/534) | Closed as stale | Not a technical rejection. |

Engine reports worth watching: [#1782](https://github.com/pbakaus/impeccable/issues/1782) (Codex Stop findings in files the session never edited) and [#1899](https://github.com/pbakaus/impeccable/issues/1899) (Git exclusions written outside a checkout).

**Duplicate search.** No open or closed request or implementation of an OpenCode design hook was found. The search covered open issues and PRs, issue and PR bodies, issue comments, PR review comments, and GitHub search. It did not cover review bodies of closed PRs, commit messages, branch contents, forks or the maintainers' private tracker, so unpublished work cannot be ruled out. GitHub Discussions is disabled.

## Before you post

- [ ] Review the wording, including the AI disclosure, and change anything you would not say yourself.
- [ ] Confirm that you have the right to publish the reference code and to contribute it under upstream's Apache-2.0 license, including any employer or client rights. This repository is MIT. The draft certifies neither.
- [ ] Check that the repository link shows the plugin, its SPEC and its evidence. Use a commit permalink once there is one. Correct any line of the draft that the evidence does not support.
- [ ] Repeat the duplicate search.
- [ ] Submit the issue yourself with the Feature request template.
- [ ] Open no PR until `pbakaus` or `abdulwahabone` explicitly approves one in that issue.

## Feature-request draft

Title: `[Feature] Design hook for OpenCode (plugin in the skill payload)`

Body, from here to the end of the block:

````markdown
## What problem does this solve?

OpenCode gets the skill and `/impeccable`, but no automatic design check. The engine has no `opencode` harness value, and `impeccable context` asks for a manual detector run on web projects (`MANUAL_DETECTOR_REQUIRED`).

## Proposed solution

Ship a native OpenCode design hook with the official skill payload, installed and updated by `npx impeccable install`, as the Hermes hook is (#1209). This does not ask you to adopt another distribution channel. The plugin linked below is a reference implementation.

### Event mapping (OpenCode 2 plugin API)

| OpenCode event | Engine verb | Event on stdin | Delivery |
| --- | --- | --- | --- |
| `tool` `execute.before` on `edit`, `write`, `patch`, `shell` | none | none | records the UI source files |
| `tool` `execute.after` on the same tools | `hook`, once per changed file | `PostToolUse` in `Write` shape, with old and new content | findings appended to the tool result; failed and Code Mode calls get a session message instead |
| `session` `experimental.idle`, after a background `shell` has finished | `hook`, once per file not already checked | same | session message that continues the run |
| `session` `experimental.idle`, end of turn | `hook` | `Stop` | session message that continues the run |
| none | `hook-before-edit` | none | not used |

### Bounded continuation

- At most one Stop-pass continuation per user message. This is persisted, so a reload or a resend of the same message does not grant another. A clean pass does not use it.
- A finished background `shell` command can also continue the session, once per command.
- The Stop pass waits while the session's own subagent or Code Mode job is running. Interrupted or failed runs get none.
- The reference always sends `stop_hook_active: false` and enforces the bound itself.

### Fail-open behavior

- A hook failure never fails a tool call, a prompt or a run.
- A timeout, non-zero exit, or invalid or oversized output counts as a failure. Engine stderr is not shown to the agent.
- Hook and context processes run one at a time per plugin instance; the read-only version probe does not queue. Each tool call has 5 s for its checks, including queue wait. At end of turn, each finished command and the Stop pass have 5 s each. On timeout the process group is killed.
- Files that could not be checked are named in a short notice.
- A session message that OpenCode refuses is retried once, then dropped with a console warning.

### Finding changed files: the tradeoff

The reference compares UI source files under one target directory per project before and after each call. It does not infer changes from tool arguments, command text or the session's working directory, so `patch` and `shell` writes are covered without parsing them. The costs:

- Attribution is by time window. A change made during the call by your editor, a parallel call, another session, a formatter or `git checkout` counts as the agent's.
- Writes outside the target directory, or through other tools, are not seen. Deleted files and symlinks are not checked.
- Every UI source file under the target is read before and after each of those calls. I have not measured this against your hook latency budget.

If you would rather resolve tool paths against OpenCode's working directory, I would like to settle that before any PR.

### What upstream would need to add

1. An `opencode` value for `IMPECCABLE_HOOK_HARNESS`. The reference borrows `claude`.
2. Installer support, so `install` and `update` place the plugin where OpenCode loads it.
3. `hooks status` and the `context` fallback aware of an installed and enabled plugin, as for Hermes. `MANUAL_DETECTOR_REQUIRED` should stay on when the plugin is not running, whichever skill folder OpenCode loaded (it also reads `.claude/skills/` and `.agents/skills/`). `hooks off` already silences the findings, though not the reference's own "not checked" notices.
4. A supported way to learn which touched files the Stop pass skipped. The reference reads private records only for verified engines: `.impeccable/hook.cache.json` on 0.1.36, and also `~/.impeccable/hook-sessions/` on 0.1.38. Other engines get no file-cap notice.
5. The hook table in `docs/HARNESSES.md` and the README.

### Versions and platforms

| Component | Verified reference build | Minimum |
| --- | --- | --- |
| OpenCode | 2.4.5 | not established |
| Impeccable | skill 4.13.2, engines 0.1.36 and 0.1.38 | not established |

- The reference passes its unit suite and real-server scenarios on both engines. For exact results and limits, see its SPEC and [evidence](../../../evidence/impeccable-gate.md). Real-server scenarios use a scripted model or a stand-in Claude binary, not a real provider.
- OpenCode 1.x is not covered.
- `experimental.idle` is an experimental API. A change there could remove the end-of-turn pass.
- Compatibility to check on upgrades: #1843, in `engine-v0.1.38`, moved per-session hook state to `~/.impeccable/hook-sessions/`; the reference now handles that verified layout. #1906, still open, changes the `context` output, which only the optional part below parses. These are reasons to retest later versions, not confirmed defects in the reference.
- OS: needs the POSIX launcher. Developed on Linux; macOS is untested and Windows is unsupported.

### Separate, optional question: project context

The reference also attaches the `PRODUCT.md`, `DESIGN.md` and surface brief blocks printed by `impeccable context` as a session instruction entry (experimental in OpenCode), labelled as quoted material and without the directives. This goes beyond a design hook, and the request above does not depend on it. Would you want it discussed separately, or not at all? Related: #1836.

## Provider(s) this applies to

- [ ] Cursor
- [ ] Claude Code
- [ ] Gemini CLI
- [ ] Codex CLI
- [ ] VS Code Copilot
- [ ] Grok Build
- [ ] Kiro
- [x] OpenCode
- [ ] Qoder
- [ ] Mistral Vibe
- [ ] All providers

## Alternatives considered

- A standalone plugin only. It needs no upstream change, but `context` and `hooks status` cannot see it, `npx impeccable install` does not install or update it, and it has to borrow another harness value.
- The current manual detector fallback. Nothing to maintain, but no automatic check.
- Taking changed files from tool arguments. It reads less, but a `shell` command does not declare what it writes.

## Willing to work on this?

I am interested. I will not open a PR unless pbakaus or abdulwahabone approves one in this issue, and contribution and licensing terms need to be confirmed first. Before a PR I would also provide a minimum OpenCode version, a sanitized real-session trace (an edit finding and a Stop continuation) and OS results, as asked on #1400.

Reference: https://github.com/heliowap/opencode-plugins/tree/266aea5b098ce981beec7aad88eca38484ec84cc/plugins/impeccable (specification in `SPEC.md`; [test and install evidence](https://github.com/heliowap/opencode-plugins/blob/feat/impeccable-automation/evidence/impeccable-gate.md))

Related: #474, #1209, #1400, #1663, #1699, #1716

AI disclosure: AI agents researched the related issues, drafted this request and helped build the reference plugin.
````
