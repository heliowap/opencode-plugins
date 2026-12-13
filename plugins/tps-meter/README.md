# tps-meter

Formerly `heliowap/opencode-v2-tps-meter`.

OpenCode 2 plugin that shows a tokens-per-second meter in the CLI prompt footer and the Desktop session header. The Desktop version targets OpenCode 2.5.1.

- While the model streams, the meter shows a live estimate such as `~42 tok/s`. It counts streamed text, reasoning, and tool-input characters at four characters per token, averaged since the first streamed character of the step.
- When a step ends, both views report an exact rate such as `104.8 tok/s`. The meter divides the provider's output plus reasoning tokens across the turn's steps by the summed time from each step's request dispatch to the end of its stream. OpenCode's own assistant footer can start timing at the first token, so its value can differ.

The live estimate only sees what the provider streams. Models that think without streaming their reasoning, or stream a summary of it, show a live value well below the exact one.

Desktop measures the events it receives from open sessions, including sessions on a connected remote server. It hides the meter when there is no reading or the header needs more room for the title.

## Install

Add the package to `plugins` in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": ["github:heliowap/opencode-plugins#main::path:plugins/tps-meter"]
}
```

The same package enables both views. To turn off only the Desktop meter, use **Settings > Extensions > Plugins**.

## Development

```sh
bun install
bun run typecheck
bun run build:gui
bun run test
```

Include the rebuilt `dist/gui-experimental.cjs` with any GUI changes. Git subdirectory installs use this prebuilt bundle.

See [CODING_STANDARDS.md](CODING_STANDARDS.md).
