# impeccable: port gate

Run on 2026-12-07 against the reviewed tree on top of `f71c9f3`, Linux x64. Inputs: skill 4.13.2, engines pinned in `plugins/impeccable/test/harness/pinned.json`, OpenCode 2.4.5.

Published implementation: [`266aea5b098ce981beec7aad88eca38484ec84cc`](https://github.com/heliowap/opencode-plugins/commit/266aea5b098ce981beec7aad88eca38484ec84cc). The subsequent evidence/proposal update changes no runtime or package files.

Both final real-server runs used harness digest `5ebecad036f16a281df5310719d53af9d70671a2f2e879dcb3a82f2cf609f21d` (tests, `docs/`, dependencies and cache excluded). Only README/SPEC reload wording changed afterward. All 17 runtime/package files are byte-identical to that proof; their path-and-content digest is `d26cd9589480920402ea9e7fff8cb77e892f79bad779b63bc3720c2fde355cda`.

| Check | Result | Exit |
| --- | --- | --- |
| CI matrix row on a fresh copy of the publishable files (Bun 1.4.3, Node 22.23.5, empty caches, private `HOME`): install, typecheck | clean | 0 |
| Same row: unit suite, engine 0.1.36 | 155/155 | 0 |
| Same row: real server, engine 0.1.36 | 12/12 scenarios | 0 |
| Final unit suite forced onto engine 0.1.38 | 155/155 | 0 |
| Real server, engine 0.1.38 | 12/12 scenarios | 0 |
| Earlier `opencode plugin add` from a local git ref, documented and unrelated project, then `plugin remove` | active and reporting; inert and silent; before review fixes | 0 |
| Final `bun run check`: all 10 plugins, root and `lint:repo` | pass | 0 |
| Initial whole-repo check with the wrong local OpenCode and no `sqlite3` | two untouched host suites failed | 1 |
| Real pre-commit hook on the implementation commit | all 10 plugins, root and `lint:repo` pass | 0 |
| `scripts/trial-install.sh 266aea5b098ce981beec7aad88eca38484ec84cc impeccable` | isolated public-ref add/load/update/remove pass; bogus target refused; live config hashes and service unchanged | 0 |

The final whole-repo run uses the existing sibling suites' pinned OpenCode versions (2.2.7 and 2.0.32), real SQLite 3.45.1 extracted locally, and a temporary shell-only 30 s default test timeout for those two suites instead of 5 s under parallel load. No repository code, hook or assertion was changed for this environment. Linux skips the 32 macOS-only enforcement tests already conditional in `protect-agents-md`.

Test-first, each recorded red before its change:

| Behavior | Red | Exit | Green | Exit |
| --- | --- | --- | --- | --- |
| Target and skill discovery | 31 of 33 fail with fixed-path activation | 1 | 33/33 | 0 |
| Inert outside supported projects, target-based labels, English texts | 24 fail | 1 | all pass | 0 |
| Private engine record on verified versions, including 0.1.38 | 2 of 6 fail | 1 | 6/6 | 0 |
| Unreadable manifest cannot silently activate the root | resolver activates; adapter registers four hooks | 1 | both regression tests pass | 0 |
| Tooling excluded while hidden UI sources remain watched | four files found, six expected | 1 | exact six-file snapshot passes | 0 |

## Two-axis review

- **Standards:** literal assertions, prior presence, error handling and small pure policies corrected. Remaining inherited assertion/style items and naming smells were non-blocking.
- **Spec:** project-only target options, external-document and executable trust boundaries clarified; legitimate hidden sources restored; upstream version claims updated.
- Project configuration can replace global plugin options. Pinning `skillDirectory` is not a security boundary. The official engine can read outward-linked documents. These limits are explicit in SPEC.

The public-ref trial loaded exactly one `allcont.impeccable` from the pinned package, with state `active`. It ran in an unrelated project, where the plugin registers no automation.

Not run: macOS, Windows or a real model provider on this build.
