#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startModel } from "./mock-model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pinned = JSON.parse(fs.readFileSync(path.join(here, "../harness/pinned.json"), "utf8"));
const VERSION = "opencode v2.4.5";
const TIMEOUT = 90_000;
const PROMPT = "Do the gallery task.";
const UNSHIPPED = ["node_modules", ".cache", "docs", "test"];
const CLAUDE_MAX_ANSWERS = 3;
const CLAUDE_MAX_REQUESTS = 10;
const BACKGROUND_MAX_REQUESTS = 4;

const page = (style, body) =>
  `<!doctype html><html lang="en"><head><title>Gallery</title><style>${style}</style></head><body>${body}</body></html>\n`;

const IMMEDIATE = "gradient-text";
const DEFERRED = "side-tab";
const FLAWED = page(
  "h1{background:linear-gradient(90deg,red,blue);-webkit-background-clip:text;background-clip:text;color:transparent}.card{border-left:4px solid #7c3aed;border-radius:12px}",
  '<h1>Gallery</h1><div class="card"><p>Plain.</p></div>',
);
const CLEAN = page(
  "body{margin:2rem;font-family:Georgia,serif;color:#1c1c1c;background:#fff}p{max-width:60ch;line-height:1.5}",
  "<main><h1>Gallery</h1><p>Opening hours and closing hours.</p></main>",
);
const EXISTING = `${CLEAN}<!-- SENTINEL-EXISTING -->\n`;
const DIRTY = `${FLAWED}<!-- SENTINEL-DIRTY -->\n`;

const PRODUCT = "SENTINEL-APP-PRODUCT";
const DESIGN = "SENTINEL-APP-DESIGN";
const DECOY = "SENTINEL-ROOT-DECOY";
const productDoc = (marker) =>
  `# Product\n\n## Register\n\nproduct\n\n## Platform\n\nweb\n\n## Product Purpose\n\n${marker} lists exhibits.\n`;
const designDoc = (marker) => `# Design System\n\n## Overview\n\n${marker} calm and dense.\n`;

const write = (file, content) => ({ tool: "write", input: { path: file, content } });
const read = (file) => ({ tool: "read", input: { path: file } });
const shell = (command, extra) => ({ tool: "shell", input: { command, ...extra } });
const say = (text) => ({ text });
const heredoc = (file, content) => `cat > ${file} <<'EOF'\n${content}EOF`;
const check = (name, ok, detail = "") => ({ name, ok: Boolean(ok), detail });
const continuations = (run) => `${run.finals - 1} continuation(s), ${run.requests} model requests`;
const silent = (run) => [
  check("no Impeccable diagnostic reaches the model", !run.diagnostic(), run.diagnostic()),
  check("no continuation", run.finals === 1, continuations(run)),
];

const scenarios = {
  direct: {
    script: [write("apps/web/src/page.html", FLAWED), say("Done.")],
    checks: (run, file) => [
      check("write tool saved the flawed page", file("apps/web/src/page.html") === FLAWED),
      check("next model step sees the per-edit finding", run.has(2, "src/page.html", IMMEDIATE)),
      check(
        'final-pass finding reaches the model after its first "Done"',
        run.has(3, "src/page.html", DEFERRED),
        continuations(run),
      ),
      check("exactly one continuation", run.finals === 2, continuations(run)),
    ],
  },

  shell: {
    script: [shell(heredoc("apps/web/src/page.html", FLAWED)), say("Done.")],
    checks: (run, file) => [
      check("shell saved the flawed page", file("apps/web/src/page.html") === FLAWED),
      check(
        "per-edit finding for the shell write reaches the model",
        run.first("src/page.html", IMMEDIATE),
      ),
      check(
        'final-pass finding reaches the model after its first "Done"',
        run.has(3, "src/page.html", DEFERRED),
        continuations(run),
      ),
      check("exactly one continuation", run.finals === 2, continuations(run)),
    ],
    notes: (run) => [
      `per-edit finding already on the step after the shell call: ${run.has(2, "src/page.html", IMMEDIATE)}`,
    ],
  },

  bounded: {
    script: [
      write("apps/web/src/page.html", FLAWED),
      say("Done."),
      write("apps/web/src/page-b.html", FLAWED),
      say("Done."),
    ],
    checks: (run, file) => [
      check(
        "the final pass continues the session",
        run.has(3, "src/page.html", DEFERRED),
        continuations(run),
      ),
      check("the correction edit ran", file("apps/web/src/page-b.html") === FLAWED),
      check(
        "an edit made during the continuation is still checked",
        run.has(4, "src/page-b.html", IMMEDIATE),
      ),
      check(
        "no second continuation for the new findings",
        run.finals === 2 && run.requests === 4,
        continuations(run),
      ),
    ],
  },

  clean: {
    script: [
      write("apps/web/src/clean.html", CLEAN),
      shell(heredoc("apps/web/src/clean-shell.html", CLEAN)),
      say("Done."),
    ],
    checks: (run, file) => [
      check(
        "both clean files were saved",
        file("apps/web/src/clean.html") === CLEAN &&
          file("apps/web/src/clean-shell.html") === CLEAN,
      ),
      ...silent(run),
    ],
  },

  readonly: {
    script: [
      shell("cat apps/web/src/dirty.html; ls apps/web/src"),
      read("apps/web/src/dirty.html"),
      say("Done."),
    ],
    checks: (run) => [
      check("read-only commands ran on the dirty file", run.text(2).includes("SENTINEL-DIRTY")),
      ...silent(run),
    ],
  },

  context: {
    script: [read("apps/web/src/existing.html"), say("Done.")],
    checks: (run) => {
      const delivered = run.sees(PRODUCT) && run.sees(DESIGN);
      return [
        check("read tool ran", run.text(2).includes("SENTINEL-EXISTING")),
        check("the app's PRODUCT.md and DESIGN.md reach the model", delivered),
        check(
          "delivered context carries no SUBAGENT_AUTHORIZATION",
          delivered && !run.sees("SUBAGENT_AUTHORIZATION"),
          delivered ? "" : "no context was delivered",
        ),
        check(
          "delivered context is the app's, not the repository root's",
          delivered && !run.sees(DECOY),
          delivered ? "" : "no context was delivered",
        ),
      ];
    },
    notes: (run) => [`MANUAL_DETECTOR_REQUIRED visible: ${Boolean(run.sees("MANUAL_DETECTOR"))}`],
  },

  "root-context": {
    prepare: (repo) => {
      fs.unlinkSync(path.join(repo, "apps/web/PRODUCT.md"));
      fs.unlinkSync(path.join(repo, "apps/web/DESIGN.md"));
    },
    script: [read("apps/web/src/existing.html"), say("Done.")],
    checks: (run) => [
      check("root-only documents reach the model", run.sees(DECOY)),
      check("the selected target remains the root", run.sees("material from the project root,")),
      check("no context failure notice", !run.sees("Could not generate the project context")),
    ],
  },

  "empty-context": {
    prepare: (repo) => put(repo, "apps/web/PRODUCT.md", ""),
    script: [read("apps/web/src/existing.html"), say("Done.")],
    checks: (run) => [
      check("the nonempty companion reaches the model", run.sees(DESIGN)),
      check("root product is not substituted for the empty file", !run.sees(DECOY)),
      check("no context failure notice", !run.sees("Could not generate the project context")),
    ],
  },

  "labeled-context": {
    prepare: (repo) => put(repo, "apps/web/DESIGN.md", `${designDoc(DESIGN)}\n---\n\nBRAND_VOICE: concise and warm.\n`),
    script: [read("apps/web/src/existing.html"), say("Done.")],
    checks: (run) => [
      check("the document's label survives its separator", run.sees("BRAND_VOICE: concise and warm.")),
      check("genuine engine directives stay out", !run.sees("SUBAGENT_AUTHORIZATION:")),
    ],
  },

  "crlf-context": {
    prepare: (repo) => put(repo, "apps/web/src/existing.html", "<main>\r\n  <p>CRLF-RANGE</p>\r\n</main>\r\n"),
    script: [{ tool: "read", input: { path: "apps/web/src/existing.html", limit: 2 } }, say("Done.")],
    checks: (run) => [
      check("the multiline range read ran", run.text(2).includes("CRLF-RANGE")),
      check("range reads attach project context", run.sees(PRODUCT) && run.sees(DESIGN)),
    ],
  },

  "reload-context": {
    flags: "full_codemode",
    reloadWithoutDocuments: true,
    script: [
      { tool: "execute", input: { code: 'await tools.read({path: "apps/web/src/existing.html"}); return "ok";' } },
      say("Done."),
      say("Continued."),
    ],
    checks: (_, __, { beforeEntries, entries }) => [
      check("context was attached before reload", beforeEntries.some((entry) => entry.key === "impeccable.design" && entry.value.includes(DESIGN))),
      check("the resumed session no longer has deleted context", !entries.some((entry) => entry.key === "impeccable.design")),
    ],
  },

  // A single-package project with its documents at the root, using a globally installed skill.
  standalone: {
    layout: "standalone",
    script: [write("src/page.html", FLAWED), say("Done.")],
    checks: (run, file) => [
      check("write tool saved the flawed page", file("src/page.html") === FLAWED),
      check("next model step sees the per-edit finding", run.has(2, "src/page.html", IMMEDIATE)),
      check("the final pass reaches the model", run.has(3, "src/page.html", DEFERRED)),
      check("the root's PRODUCT.md and DESIGN.md reach the model", run.sees(PRODUCT) && run.sees(DESIGN)),
      check("the context names the project root", run.sees("material from the project root,")),
    ],
  },

  unrelated: {
    layout: "unrelated",
    script: [write("apps/web/src/page.html", FLAWED), read("apps/web/src/page.html"), say("Done.")],
    checks: (run, file, _, output) => [
      check("write tool saved the page", file("apps/web/src/page.html") === FLAWED),
      ...silent(run),
      check("no project context reaches the model", !run.sees(PRODUCT) && !run.sees("Quoted project material")),
      check("the plugin prints nothing", !output.includes("[impeccable]")),
      check("the engine recorded nothing", file("apps/web/.impeccable/hook.cache.json") === undefined),
    ],
  },

  ambiguous: {
    layout: "two-workspaces",
    script: [write("apps/web/src/page.html", FLAWED), say("Done.")],
    checks: (run, file, _, output) => [
      check("write tool saved the page", file("apps/web/src/page.html") === FLAWED),
      ...silent(run),
      check(
        "the reason is printed",
        output.includes("[impeccable] Inactive in this project: 2 documented workspaces (apps/admin, apps/web)"),
      ),
      check("the engine recorded nothing", file("apps/web/.impeccable/hook.cache.json") === undefined),
    ],
  },

  chosen: {
    layout: "two-workspaces",
    options: { targetDirectory: "apps/admin" },
    script: [write("apps/web/src/page.html", FLAWED), write("apps/admin/src/panel.html", FLAWED), say("Done.")],
    checks: (run, file) => [
      check("both pages were saved", file("apps/admin/src/panel.html") === FLAWED),
      check("the chosen workspace is checked", run.first("src/panel.html", IMMEDIATE) === 3),
      check("the other workspace is not", !run.first("src/page.html", IMMEDIATE) && !run.first("src/page.html", DEFERRED)),
      check("the context names the chosen workspace", run.sees("material from apps/admin,")),
    ],
  },

  // The adapter copies system instructions before project hooks run, so anything a plugin adds in
  // session.hook("context") never reaches Claude. A nested Code Mode write also loses its result
  // text.
  claude: {
    flags: "full_codemode",
    script: [
      {
        tool: "execute",
        input: {
          code: `await tools.write(${JSON.stringify({ path: "apps/web/src/page.html", content: FLAWED })}); return "ok";`,
        },
      },
      say("Done."),
    ],
    checks: (run, file, { history, entries }) => {
      const stored = (rule) =>
        history.filter(
          (message) =>
            message.type === "synthetic" &&
            findings(message.text).some((item) => item.rules.includes(rule)),
        ).length;
      const delivered = run.sees(PRODUCT) && run.sees(DESIGN);
      const held = entries.filter((entry) => {
        const value = JSON.stringify(entry);
        return value.includes(PRODUCT) && value.includes(DESIGN);
      }).length;
      const deferred = run.first("src/page.html", DEFERRED);
      return [
        check(
          "nested Code Mode write saved the flawed page",
          file("apps/web/src/page.html") === FLAWED,
        ),
        check("Claude receives the per-edit finding", run.first("src/page.html", IMMEDIATE)),
        check("the per-edit finding is stored as a synthetic message", stored(IMMEDIATE) > 0),
        check("Claude receives the final-pass finding after it answered", deferred >= 3),
        check(
          "the final-pass finding is stored as exactly one synthetic message",
          stored(DEFERRED) === 1,
          `${stored(DEFERRED)} message(s)`,
        ),
        check(
          "the session stops after at most one continuation",
          deferred && run.finals <= CLAUDE_MAX_ANSWERS,
          continuations(run),
        ),
        check("the app's PRODUCT.md and DESIGN.md reach Claude", delivered),
        check(
          "the app context is held in exactly one persistent instruction entry",
          held === 1,
          `${held} of ${entries.length} entries`,
        ),
        check(
          "delivered context carries no SUBAGENT_AUTHORIZATION",
          delivered && !run.sees("SUBAGENT_AUTHORIZATION"),
          delivered ? "" : "no context was delivered",
        ),
      ];
    },
  },

  background: {
    script: [
      shell(`sleep 3; ${heredoc("apps/web/src/page.html", FLAWED)}`, { background: true }),
      say("Waiting."),
    ],
    checks: (run, file) => {
      const found = run.first("src/page.html", IMMEDIATE) && run.first("src/page.html", DEFERRED);
      return [
        check("background shell saved the flawed page", file("apps/web/src/page.html") === FLAWED),
        check("both passes for the completed background write reach the model", found),
        check(
          "at most one continuation beyond the completion wake-up",
          found && run.requests <= BACKGROUND_MAX_REQUESTS,
          `${run.requests} model requests`,
        ),
      ];
    },
  },
};

// A report past the engine's finding cap names a file and lists none of its rules.
function findings(text) {
  const files = [];
  let grouped = false;
  let current;
  for (const line of text.split("\n")) {
    const single = line.match(/findings requiring review in (.+) \(\d+ issue\(s\)\):$/);
    const header = single ?? (grouped ? line.match(/^(.+) \(\d+ issue\(s\)\):$/) : null);
    const rule = line.match(/^- (?:L\d+ )?\[([a-z0-9-]+)\]/);
    if (!line) {
      grouped = false;
      current = undefined;
    } else if (/findings requiring review across \d+ files/.test(line)) grouped = true;
    else if (header) files.push((current = { file: header[1], rules: [] }));
    else if (rule) current?.rules.push(rule[1]);
  }
  return files;
}

function view(requests) {
  const text = (n) =>
    (requests[n - 1]?.messages ?? [])
      .filter((message) => message.role !== "assistant")
      .map((message) => message.text)
      .join("\n");
  const numbers = requests.map((_, index) => index + 1);
  const has = (n, file, rule) =>
    findings(text(n)).some((item) => item.file.endsWith(file) && item.rules.includes(rule));
  return {
    requests: requests.length,
    finals: requests.filter((request) => request.reply === "text").length,
    text,
    has,
    first: (file, rule) => numbers.find((n) => has(n, file, rule)),
    sees: (needle) => numbers.find((n) => text(n).includes(needle)),
    reported: () => numbers.flatMap((n) => findings(text(n))),
    diagnostic: () => {
      const pattern =
        /.*(?:findings requiring review|\[impeccable(?:@\d+)?\]|Automated Impeccable).*/;
      return numbers.map((n) => text(n).match(pattern)?.[0].slice(0, 160)).find(Boolean) ?? "";
    },
    timeline: () =>
      requests.map((request, index) => {
        const messages = request.messages
          .filter((message) => message.role !== "system")
          .map((message) => {
            const marks = findings(message.text).map(
              (item) => `${item.file}:${item.rules.join(",")}`,
            );
            if (message.text.includes(PRODUCT) || message.text.includes(DESIGN))
              marks.push("app-context");
            return marks.length ? `${message.role}{${marks.join(" ")}}` : message.role;
          });
        return `${index + 1}: ${messages.join(" > ")} => ${request.reply}`;
      }),
  };
}

const sha = (data) => createHash("sha256").update(data).digest("hex");

function hashes(root, skip = ["node_modules", ".turbo"]) {
  const out = {};
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (skip.includes(entry.name)) continue;
      const name = path.join(relative, entry.name);
      if (entry.isDirectory()) walk(name);
      else out[name] = sha(fs.readFileSync(path.join(root, name)));
    }
  };
  walk("");
  return out;
}

function fail(message) {
  console.error(`acceptance: ${message}`);
  process.exit(2);
}

function inputs() {
  if (process.platform !== "linux")
    fail("test:live runs on Linux only, because it finds leftover processes through /proc");
  const { PLUGIN_DIR = path.resolve(here, "../.."), OPENCODE_BIN } = process.env;
  if (!OPENCODE_BIN) fail("set OPENCODE_BIN to an OpenCode 2.4.5 binary");
  const plugin = fs.realpathSync(PLUGIN_DIR);
  const opencode = fs.realpathSync(OPENCODE_BIN);
  const cache = path.join(plugin, ".cache");
  const skill = fs.realpathSync(
    process.env.SKILL_DIR ?? path.join(cache, `skill-${pinned.skillVersion}`, pinned.skillPath),
  );
  const skillEngine = fs.readFileSync(path.join(skill, "scripts/VERSION"), "utf8").trim();
  const engine = fs.realpathSync(
    process.env.ENGINE_BIN ?? path.join(cache, "engine/bin", skillEngine, "impeccable"),
  );
  const asset = `impeccable-${os.platform()}-${os.arch()}`;
  const manifest = fs.readFileSync(path.join(skill, "scripts/engine-checksums.txt"), "utf8");
  const digestOfEngine = sha(fs.readFileSync(engine));
  const engineVersion = manifest.includes(`${skillEngine} ${asset} ${digestOfEngine}`)
    ? skillEngine
    : digestOfEngine === pinned.otherEngine.sha256[asset]
      ? pinned.otherEngine.version
      : fail(`${engine} is neither the skill's engine nor the pinned ${pinned.otherEngine.version}`);
  const outDir = path.resolve(
    process.env.OUT_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "impeccable-acceptance-")),
  );
  if (outDir === plugin || outDir.startsWith(`${plugin}${path.sep}`))
    fail("OUT_DIR must be outside PLUGIN_DIR");
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length)
    fail(`OUT_DIR ${outDir} is not empty`);
  return { plugin, opencode, skill, engine, engineVersion, outDir };
}

function isolate(dir, engine) {
  const env = {
    PATH: `${path.join(dir, "bin")}:/usr/local/bin:/usr/bin:/bin`,
    LANG: "C.UTF-8",
    SHELL: "/bin/bash",
    IMPECCABLE_BIN: engine,
    IMPECCABLE_NO_TELEMETRY: "1",
    IMPECCABLE_NO_UPDATE_CHECK: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    WITNESS_LOG: path.join(dir, "witness.jsonl"),
  };
  const homes = {
    HOME: "home",
    TMPDIR: "tmp",
    XDG_CONFIG_HOME: "config",
    XDG_DATA_HOME: "data",
    XDG_STATE_HOME: "state",
    XDG_CACHE_HOME: "cache",
  };
  for (const [key, name] of Object.entries(homes)) {
    env[key] = path.join(dir, name);
    fs.mkdirSync(env[key], { recursive: true });
  }
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  return env;
}

function put(root, name, content) {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.writeFileSync(path.join(root, name), content);
}

// The default layout is a monorepo whose overview documents are decoys for the app's own.
function appFixture(repo, skill, layout = "monorepo") {
  const documents = (directory, product, design) => {
    put(repo, path.join(directory, "PRODUCT.md"), productDoc(product));
    put(repo, path.join(directory, "DESIGN.md"), designDoc(design));
  };
  const source = layout === "standalone" ? "src" : "apps/web/src";
  put(repo, `${source}/existing.html`, EXISTING);
  put(repo, `${source}/dirty.html`, CLEAN);
  if (layout === "standalone") {
    put(repo, "package.json", "{}");
    documents(".", PRODUCT, DESIGN);
    return;
  }
  put(repo, "package.json", JSON.stringify({ workspaces: ["apps/*"] }));
  put(repo, "apps/web/package.json", "{}");
  fs.cpSync(skill, path.join(repo, ".opencode/skills/impeccable"), { recursive: true });
  if (layout === "unrelated") return;
  documents("apps/web", PRODUCT, DESIGN);
  documents(".", DECOY, DECOY);
  if (layout !== "two-workspaces") return;
  put(repo, "apps/admin/package.json", "{}");
  documents("apps/admin", PRODUCT, DESIGN);
}

// The plugin is installed the way `opencode plugin add` leaves it: in the global configuration.
function installPlugin(dir, config, env, scenario) {
  const target = path.join(dir, "plugin");
  fs.cpSync(config.snapshot, target, { recursive: true });
  const modules = path.join(config.plugin, "node_modules");
  if (fs.existsSync(modules)) fs.symlinkSync(modules, path.join(target, "node_modules"));
  const global = path.join(env.XDG_CONFIG_HOME, "opencode");
  put(global, "opencode.json", JSON.stringify({ plugins: [target] }));
  if (scenario.layout === "standalone")
    fs.cpSync(config.skill, path.join(global, "skills/impeccable"), { recursive: true });
  // Options belong to the project: the same package string replaces the global entry.
  return scenario.options ? { plugins: [{ package: target, options: scenario.options }] } : {};
}

function sessionFixture(dir, config, env, scenario, settings) {
  const repo = path.join(dir, "repo");
  appFixture(repo, config.skill, scenario.layout);
  scenario.prepare?.(repo);
  const project = installPlugin(dir, config, env, scenario);
  put(repo, ".opencode/plugins/witness.js", fs.readFileSync(path.join(here, "witness.js"), "utf8"));
  put(repo, "opencode.json", JSON.stringify({ ...settings, ...project }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@localhost", ...args], {
      cwd: repo,
      env,
    });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "baseline");
  put(repo, `${scenario.layout === "standalone" ? "" : "apps/web/"}src/dirty.html`, DIRTY);
  return repo;
}

function preflight(config) {
  const dir = path.join(config.outDir, "preflight");
  const repo = path.join(dir, "repo");
  appFixture(repo, config.skill);
  const app = fs.realpathSync(path.join(repo, "apps/web"));
  const env = isolate(dir, config.engine);
  const version = execFileSync(config.opencode, ["--version"], { env, encoding: "utf8" }).trim();
  const launcher = path.join(repo, ".opencode/skills/impeccable/scripts/impeccable");
  const engine = (args, extra, input) =>
    execFileSync(launcher, args, {
      cwd: app,
      env: { ...env, ...extra },
      input,
      encoding: "utf8",
    });
  const hookReport = (session_id, event) => {
    const out = engine(
      ["hook"],
      { IMPECCABLE_HOOK_QUIET: "1" },
      JSON.stringify({ session_id, cwd: app, ...event }),
    ).trim();
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : "";
  };
  const hook = (session_id, event) => findings(hookReport(session_id, event));
  const passes = (name, content) => {
    put(app, `src/${name}.html`, content);
    const edit = hook(name, {
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
      tool_input: { file_path: path.join(app, `src/${name}.html`) },
    }).flatMap((item) => item.rules);
    const stop = hook(name, { hook_event_name: "Stop", stop_hook_active: false }).flatMap(
      (item) => item.rules,
    );
    return { edit, stop };
  };
  const aggregate = (session, names) => {
    for (const name of names) {
      const file = `src/${session}/${name}.html`;
      put(app, file, name === "dirty" ? DIRTY : FLAWED);
      hook(session, {
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: path.join(app, file) },
      });
    }
    const text = hookReport(session, { hook_event_name: "Stop", stop_hook_active: false });
    return { text, run: view([{ reply: "text", messages: [{ role: "user", text }] }]) };
  };
  const pair = aggregate("pair", ["page", "dirty"]);
  const capped = aggregate("capped", ["a", "b", "c", "d", "e", "f", "dirty"]);
  const flawed = passes("flawed", FLAWED);
  const clean = passes("clean", CLEAN);
  const dirty = passes("dirty", DIRTY);
  const context = engine(["context"], { IMPECCABLE_HOOK_DISABLED: "1" });
  fs.rmSync(env.TMPDIR, { recursive: true, force: true });
  return [
    check(`binary is ${VERSION}`, version === VERSION, version),
    check(
      `per-edit pass reports ${IMMEDIATE} and not ${DEFERRED}`,
      flawed.edit.includes(IMMEDIATE) && !flawed.edit.includes(DEFERRED),
      flawed.edit.join(" ") ||
        "no findings: the engine skips paths that look generated, such as an OUT_DIR under out/",
    ),
    check(`final pass reports ${DEFERRED}`, flawed.stop.includes(DEFERRED), flawed.stop.join(" ")),
    check(
      "clean page is silent in both passes",
      clean.edit.length === 0 && clean.stop.length === 0,
      [...clean.edit, ...clean.stop].join(" "),
    ),
    check("dirty page would be reported if scanned", dirty.edit.length > 0),
    check(
      "an aggregated report attributes each finding to its file, the dirty one included",
      pair.run.has(1, "pair/page.html", DEFERRED) && pair.run.has(1, "pair/dirty.html", DEFERRED),
      pair.text.slice(0, 200),
    ),
    check(
      "a dirty file past the engine's finding cap still counts as reported",
      capped.text.includes("more in src/capped/dirty.html") &&
        capped.run.reported().some((item) => item.file.endsWith("dirty.html")),
      capped.text.slice(0, 200),
    ),
    check(
      "raw context has both documents and SUBAGENT_AUTHORIZATION",
      [PRODUCT, DESIGN, "SUBAGENT_AUTHORIZATION"].every((item) => context.includes(item)),
    ),
  ];
}

function runOpenCode(config, repo, env) {
  const child = spawn(
    config.opencode,
    ["run", "--standalone", "--auto", "--print-logs", "--log-level", "info", PROMPT],
    { cwd: repo, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (data) => (stdout += data));
  child.stderr.on("data", (data) => (stderr += data));
  return new Promise((resolve) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      process.kill(-child.pid, "SIGKILL");
    }, TIMEOUT);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ status: timedOut ? "timeout" : (code ?? signal), stdout, stderr });
    });
  });
}

function reap(dir) {
  const killed = [];
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      if (Number(pid) === process.pid || !cwd.startsWith(`${dir}${path.sep}`)) continue;
      process.kill(Number(pid), "SIGKILL");
      killed.push(Number(pid));
    } catch {}
  }
  return killed;
}

async function mockRoute(config, scenario, dir, env) {
  const model = await startModel(scenario.script);
  const provider = {
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: model.url, apiKey: "acceptance" },
    models: { scripted: {} },
  };
  const repo = sessionFixture(dir, config, env, scenario, {
    model: "acceptance/scripted",
    providers: { acceptance: provider },
  });
  const result = await runOpenCode(config, repo, env);
  await model.close();
  return {
    repo,
    log: result.stderr,
    stdout: result.stdout,
    requests: model.state.requests,
    overflowed: model.state.overflowed,
    session: { history: [], entries: [] },
    completed: check("OpenCode run exited 0", result.status === 0, `status ${result.status}`),
  };
}

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function until(what, probe) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const value = await probe().catch(() => undefined);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function claudeRoute(config, scenario, dir, env) {
  const repo = fs.realpathSync(
    sessionFixture(dir, config, env, scenario, {
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    }),
  );
  const executable = path.join(dir, "bin/claude");
  const standin = path.join(here, "claude-standin.mjs");
  fs.writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${standin}" "$@"\n`, {
    mode: 0o755,
  });
  const port = await freePort();
  const server = spawn(
    config.opencode,
    ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--print-logs"],
    {
      cwd: repo,
      env: {
        ...env,
        OPENCODE_CLAUDE_PATH: executable,
        OPENCODE_FLAGS: scenario.flags,
        OPENCODE_PASSWORD: "acceptance",
        CLAUDE_STANDIN_LOG: path.join(dir, "claude.jsonl"),
        CLAUDE_STANDIN_SCRIPT: JSON.stringify(scenario.script),
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  server.stdout.on("data", (data) => (log += data));
  server.stderr.on("data", (data) => (log += data));
  const closed = new Promise((resolve) => server.once("close", resolve));

  const authorization = `Basic ${Buffer.from("opencode:acceptance").toString("base64")}`;
  const api = async (method, url, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { authorization, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : undefined;
  };

  const stored = { history: [], entries: [], beforeEntries: [] };
  let completed;
  try {
    const where = `location%5Bdirectory%5D=${encodeURIComponent(repo)}`;
    await until("the witness plugin", async () =>
      (await api("GET", `/api/plugin?${where}`)).data.some(
        (plugin) => plugin.id === "acceptance.witness" && plugin.state.status === "active",
      ),
    );
    await api("POST", `/api/integration/claude-agent/connect/external?${where}`, {
      methodID: "claude-login",
    });
    await until("the claude-agent model", async () =>
      (await api("GET", `/api/model?${where}`)).data.some(
        (model) => model.providerID === "claude-agent",
      ),
    );
    const session = (
      await api("POST", "/api/session", {
        location: { directory: repo },
        model: { providerID: "claude-agent", id: "sonnet" },
        title: "acceptance",
      })
    ).data.id;
    await api("POST", `/api/session/${session}/prompt`, { text: PROMPT });
    await api("POST", `/api/experimental/session/${session}/wait`);
    if (scenario.reloadWithoutDocuments) {
      stored.beforeEntries = (
        await api("GET", `/api/experimental/session/${session}/instructions/entries`)
      ).data;
      fs.unlinkSync(path.join(repo, "apps/web/PRODUCT.md"));
      fs.unlinkSync(path.join(repo, "apps/web/DESIGN.md"));
      fs.unlinkSync(path.join(repo, "PRODUCT.md"));
      fs.unlinkSync(path.join(repo, "DESIGN.md"));
      await api("POST", "/api/location/reload");
      await api("POST", `/api/session/${session}/prompt`, { text: "Continue after reload." });
      await api("POST", `/api/experimental/session/${session}/wait`);
    }
    stored.history = (await api("GET", `/api/session/${session}/message?order=asc`)).data;
    stored.entries = (
      await api("GET", `/api/experimental/session/${session}/instructions/entries`)
    ).data;
    const errored = stored.history.find((message) => message.type === "assistant" && message.error);
    completed = check(
      "Claude session completed without a failed step",
      !errored,
      JSON.stringify(errored?.error),
    );
  } catch (error) {
    completed = check("Claude session completed without a failed step", false, String(error));
  } finally {
    if (server.exitCode === null) process.kill(-server.pid, "SIGKILL");
    await closed;
  }

  const received = [];
  const requests = [];
  const file = path.join(dir, "claude.jsonl");
  for (const line of fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : []) {
    const entry = JSON.parse(line);
    if (entry.reply) requests.push({ reply: entry.reply, messages: [...received] });
    else received.push(entry);
  }
  return {
    repo,
    log,
    stdout: "",
    requests,
    overflowed: requests.length > CLAUDE_MAX_REQUESTS,
    session: stored,
    completed,
  };
}

async function runScenario(config, name) {
  const scenario = scenarios[name];
  const dir = path.join(config.outDir, name);
  const env = isolate(dir, config.engine);
  const route = scenario.flags ? claudeRoute : mockRoute;
  const result = await route(config, scenario, dir, env);
  const { repo } = result;
  const leftover = reap(dir);
  // Bun unpacks about 20 MB of native libraries into the private TMPDIR on every start.
  fs.rmSync(env.TMPDIR, { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, "stdout.txt"), result.stdout);
  fs.writeFileSync(path.join(dir, "server.log"), result.log);
  fs.writeFileSync(path.join(dir, "requests.json"), JSON.stringify(result.requests, null, 2));
  if (result.session.history.length)
    fs.writeFileSync(path.join(dir, "session.json"), JSON.stringify(result.session, null, 2));

  const run = view(result.requests);
  const file = (relative) => {
    try {
      return fs.readFileSync(path.join(repo, relative), "utf8");
    } catch {
      return undefined;
    }
  };
  const target = path.join(dir, "plugin");
  const lines = result.log.split("\n");
  const loaded = lines.some((line) => line.includes("loading plugin") && line.includes(target));
  // A throwing setup is logged by plugin id, not by path, so any plugin failure counts.
  const broken = lines.find((line) =>
    /failed to load plugin|disabled plugin|failed to restore plugin/.test(line),
  );
  const checks = [
    result.completed,
    check("model session stayed under the runaway limit", !result.overflowed),
    check("plugin under test loaded", loaded && !broken, broken?.slice(0, 300)),
    check(
      "the pre-existing dirty file is never reported",
      !run.reported().some((item) => item.file.endsWith("dirty.html")),
    ),
    ...scenario.checks(run, file, result.session, `${result.stdout}\n${result.log}`),
  ];
  let hooks = [];
  try {
    hooks = fs
      .readFileSync(env.WITNESS_LOG, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  } catch {
    checks.push(check("witness plugin recorded the hook order", false));
  }
  const order = hooks
    .filter((entry) => entry.at !== "setup")
    .map((entry) =>
      [entry.at.replace("session.", ""), entry.tool, entry.status, entry.background?.join(",")]
        .filter(Boolean)
        .join(":"),
    );
  return {
    name,
    checks,
    notes: [
      ...(scenario.notes?.(run) ?? []),
      ...(leftover.length ? [`killed leftover fixture processes: ${leftover.join(" ")}`] : []),
    ],
    order,
    timeline: run.timeline(),
  };
}

const selected = process.argv.slice(2);
const unknown = selected.filter((name) => !Object.hasOwn(scenarios, name));
if (unknown.length)
  fail(`unknown scenario ${unknown.join(" ")}; choose from ${Object.keys(scenarios).join(" ")}`);
const names = selected.length ? selected : Object.keys(scenarios);
const config = inputs();
fs.mkdirSync(config.outDir, { recursive: true });
config.snapshot = path.join(config.outDir, "source");
fs.cpSync(config.plugin, config.snapshot, {
  recursive: true,
  filter: (source) => source === config.plugin || !UNSHIPPED.includes(path.basename(source)),
});
const before = { plugin: hashes(config.snapshot, UNSHIPPED), skill: hashes(config.skill) };
const digest = (files) =>
  sha(JSON.stringify(Object.entries(files).toSorted(([a], [b]) => a.localeCompare(b))));
fs.writeFileSync(
  path.join(config.outDir, "inputs.json"),
  JSON.stringify({ ...config, hashes: before }, null, 2),
);

const report = [];
const emit = (line) => {
  report.push(line);
  console.log(line);
};
const print = (title, checks) => {
  emit(`\n## ${title}`);
  for (const item of checks)
    emit(
      `  ${item.ok ? "PASS" : "FAIL"}  ${item.name}${!item.ok && item.detail ? ` [${item.detail}]` : ""}`,
    );
};

emit(`plugin  ${config.plugin}`);
emit(`digest  ${digest(before.plugin)} (copied to ${config.snapshot} before the run)`);
emit(`opencode ${config.opencode}`);
emit(`skill   ${config.skill}`);
emit(`engine  ${config.engine} (${config.engineVersion}, checksum verified)`);
emit(`output  ${config.outDir}`);

const oracle = preflight(config);
print("preflight", oracle);
const results = [];
if (oracle.every((item) => item.ok)) {
  for (const name of names) {
    let result;
    try {
      result = await runScenario(config, name);
    } catch (error) {
      result = { name, checks: [check("harness completed", false, String(error.stack ?? error))] };
    }
    results.push(result);
    print(name, result.checks);
    for (const note of result.notes ?? []) emit(`  note  ${note}`);
    for (const line of result.timeline ?? []) emit(`  model ${line}`);
    if (result.order) emit(`  hooks ${result.order.join(" | ")}`);
  }
}

const after = {
  plugin: hashes(config.plugin, UNSHIPPED),
  skill: hashes(config.skill),
};
const sources = [
  check(
    "supplied plugin sources are the same before and after the run",
    digest(after.plugin) === digest(before.plugin),
    `now ${digest(after.plugin)}; do not use this run as a baseline`,
  ),
  check("supplied skill is unchanged", digest(after.skill) === digest(before.skill)),
];
print("sources", sources);

emit("\n## summary");
const failed = (checks) => checks.filter((item) => !item.ok).length;
for (const result of results)
  emit(
    `  ${failed(result.checks) ? "FAIL" : "PASS"}  ${result.name} (${result.checks.length - failed(result.checks)}/${result.checks.length})`,
  );
for (const name of Object.keys(scenarios))
  if (!results.some((result) => result.name === name)) emit(`  NOT RUN  ${name}`);
const ok =
  failed(oracle) === 0 &&
  failed(sources) === 0 &&
  results.length === names.length &&
  results.every((result) => failed(result.checks) === 0);
emit(ok ? "ACCEPTED (selected scenarios)" : "REJECTED");
fs.writeFileSync(path.join(config.outDir, "report.txt"), `${report.join("\n")}\n`);
fs.writeFileSync(path.join(config.outDir, "results.json"), JSON.stringify(results, null, 2));
process.exitCode = ok ? 0 : 1;
