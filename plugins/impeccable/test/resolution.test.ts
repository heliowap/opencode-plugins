import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { resolve } from "../src/discovery.ts";

let base: string;
let project: string;
let home: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "impeccable-resolution-")));
  project = join(base, "project");
  home = join(base, "home");
  await mkdir(project);
  await mkdir(home);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function put(path: string, content = "") {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

// Discovery never runs the launcher, so an empty executable stands in for the official one.
async function skill(directory: string) {
  await put(join(directory, "scripts/impeccable"), "#!/bin/sh\n");
  await chmod(join(directory, "scripts/impeccable"), 0o755);
}

const projectSkill = () => skill(join(project, ".opencode/skills/impeccable"));
const documented = (directory: string) => put(join(project, directory, "DESIGN.md"), "# Design\n");
const workspace = (directory: string) => put(join(project, directory, "package.json"), "{}");
const manifest = (workspaces: unknown) =>
  put(join(project, "package.json"), JSON.stringify({ workspaces }));

const run = (
  overrides: Partial<Parameters<typeof resolve>[0]> & { location?: string } = {},
) =>
  resolve({
    projectDirectory: project,
    locationDirectory: join(project, overrides.location ?? "."),
    options: {},
    env: { HOME: home },
    platform: "linux",
    ...overrides,
  });

const ready = (target: string, skillDirectory = join(project, ".opencode/skills/impeccable")) => ({
  status: "ready",
  projectRoot: project,
  targetDirectory: join(project, target),
  skillDirectory,
  launcher: join(skillDirectory, "scripts/impeccable"),
});

const inactive = (reason: string, quiet: boolean) => ({ status: "inactive", reason, quiet });

const nothingDocumented = "no PRODUCT.md or DESIGN.md at the project root or in a declared workspace";

describe("target", () => {
  test.each(["PRODUCT.md", "DESIGN.md"])("a standalone root with %s is the target", async (name) => {
    await put(join(project, name), "# Doc\n");
    await projectSkill();

    expect(await run()).toEqual(ready("."));
  });

  test("a project with no document is left alone, quietly", async () => {
    await manifest(["apps/*"]);
    await workspace("apps/web");
    await put(join(project, "docs/DESIGN.md"), "# Not a root or workspace document\n");
    await projectSkill();

    expect(await run()).toEqual(inactive(nothingDocumented, true));
  });

  test("the only documented workspace wins over the monorepo's overview document", async () => {
    await manifest(["apps/*", "packages/*"]);
    await workspace("apps/web");
    await workspace("apps/api");
    await documented(".");
    await documented("apps/web");
    await projectSkill();

    expect(await run()).toEqual(ready("apps/web"));
    expect(await run({ location: "apps/api" })).toEqual(ready("apps/web"));
  });

  test("an overview document is the target when no workspace has its own", async () => {
    await manifest(["apps/*"]);
    await workspace("apps/web");
    await documented(".");
    await projectSkill();

    expect(await run({ location: "apps/web" })).toEqual(ready("."));
  });

  test("two documented workspaces stay inactive unless the Location is inside one", async () => {
    await manifest(["apps/*"]);
    await workspace("apps/web");
    await workspace("apps/admin");
    await documented("apps/web");
    await documented("apps/admin");
    await mkdir(join(project, "apps/admin/src"));
    await projectSkill();

    expect(await run()).toEqual(
      inactive(
        "2 documented workspaces (apps/admin, apps/web): set the targetDirectory option or start OpenCode inside one",
        false,
      ),
    );
    expect(await run({ location: "apps/admin/src" })).toEqual(ready("apps/admin"));
  });

  test("workspaces follow the manifest's globs, exclusions and object form", async () => {
    await manifest({ packages: ["apps/**", "!apps/legacy", "./site/"] });
    await workspace("apps/clients/web");
    await workspace("apps/legacy");
    await workspace("apps/web/node_modules/dependency");
    await documented("apps/clients/web");
    await documented("apps/legacy");
    await documented("apps/web/node_modules/dependency");
    await projectSkill();

    expect(await run()).toEqual(ready("apps/clients/web"));

    await workspace("site");
    await documented("site");
    expect(await run()).toEqual(
      inactive(
        "2 documented workspaces (apps/clients/web, site): set the targetDirectory option or start OpenCode inside one",
        false,
      ),
    );
  });

  test("a documented directory is a workspace only with its own package.json", async () => {
    await manifest(["apps/*"]);
    await documented("apps/notes");
    await workspace("apps/web");
    await documented("apps/web");
    await projectSkill();

    expect(await run()).toEqual(ready("apps/web"));
  });

  test("a workspace pattern cannot reach outside the project", async () => {
    const neighbor = join(base, "neighbor");
    await put(join(neighbor, "package.json"), "{}");
    await put(join(neighbor, "DESIGN.md"), "# Neighbor\n");
    await mkdir(join(project, "apps"));
    await symlink(neighbor, join(project, "apps/linked"), "dir");
    await manifest(["../neighbor", join(base, "neighbor"), "apps/linked", "apps/web"]);
    await projectSkill();

    expect(await run()).toEqual(inactive(nothingDocumented, true));

    await workspace("apps/web");
    await documented("apps/web");
    expect(await run()).toEqual(ready("apps/web"));
  });

  test("an unreadable directory under a workspace pattern is passed over", async () => {
    await manifest(["apps/**"]);
    await workspace("apps/web");
    await documented("apps/web");
    await mkdir(join(project, "apps/locked"));
    await chmod(join(project, "apps/locked"), 0o000);
    await projectSkill();

    const resolution = await run();
    await chmod(join(project, "apps/locked"), 0o755);

    expect(resolution).toEqual(ready("apps/web"));
  });

  test("a manifest that cannot be read is an error, not a standalone project", async () => {
    await manifest(["apps/*"]);
    await workspace("apps/web");
    await documented("apps/web");
    await documented(".");
    await projectSkill();
    await chmod(join(project, "package.json"), 0o000);

    await expect(run()).rejects.toThrow("EACCES");

    await chmod(join(project, "package.json"), 0o644);
    expect(await run()).toEqual(ready("apps/web"));
  });

  test("a document that links outside the project does not document it", async () => {
    await put(join(base, "elsewhere.md"), "# Elsewhere\n");
    await symlink(join(base, "elsewhere.md"), join(project, "DESIGN.md"));
    await projectSkill();

    expect(await run()).toEqual(inactive(nothingDocumented, true));
  });

  test("an unreadable manifest is not mistaken for a standalone project", async () => {
    await put(join(project, "package.json"), "{ not json");
    await documented(".");
    await projectSkill();

    expect(await run()).toEqual(
      inactive(
        "package.json is not valid JSON, so its workspaces are unknown: set the targetDirectory option",
        false,
      ),
    );
  });

  test("targetDirectory picks one workspace, documented or not", async () => {
    await manifest(["apps/*"]);
    await workspace("apps/web");
    await workspace("apps/admin");
    await documented("apps/web");
    await documented("apps/admin");
    await mkdir(join(project, "tools/ui"), { recursive: true });
    await projectSkill();

    expect(await run({ options: { targetDirectory: "apps/web" } })).toEqual(ready("apps/web"));
    expect(await run({ options: { targetDirectory: join(project, "tools/ui") } })).toEqual(
      ready("tools/ui"),
    );
  });

  test.each([
    ["apps/missing", "targetDirectory apps/missing is not a directory"],
    ["README.md", "targetDirectory README.md is not a directory"],
    ["..", "targetDirectory .. is outside the project"],
    ["escape", "targetDirectory escape is outside the project"],
  ])("targetDirectory %s is refused with its reason", async (targetDirectory, reason) => {
    await put(join(project, "README.md"));
    await symlink(base, join(project, "escape"), "dir");
    await documented(".");
    await projectSkill();

    expect(await run({ options: { targetDirectory } })).toEqual(inactive(reason, false));
  });

  test.each([
    [{ targetDirectory: 3 }, "option targetDirectory must be a non-empty string"],
    [{ skillDirectory: "" }, "option skillDirectory must be a non-empty string"],
  ])("the option %o is refused", async (options, reason) => {
    await documented(".");
    await projectSkill();

    expect(await run({ options })).toEqual(inactive(reason, false));
  });

  test("the home directory is never watched", async () => {
    await put(join(home, "DESIGN.md"), "# Home\n");
    await skill(join(home, ".claude/skills/impeccable"));

    expect(await run({ projectDirectory: home, locationDirectory: home })).toEqual(
      inactive("refusing to watch the home directory or the filesystem root", false),
    );
  });

  test("Windows is not supported", async () => {
    await documented(".");
    await projectSkill();

    expect(await run({ platform: "win32" })).toEqual(
      inactive("Windows is not supported: the official launcher is a POSIX script", true),
    );
  });
});

describe("official skill", () => {
  beforeEach(async () => {
    await documented(".");
  });

  test("a documented project without the skill is left alone, quietly", async () => {
    await put(join(project, ".opencode/skills/impeccable/SKILL.md"), "no launcher\n");

    expect(await run()).toEqual(
      inactive(
        "no official Impeccable skill with an executable scripts/impeccable in the project or global skill folders",
        true,
      ),
    );
  });

  test("a launcher that is not executable is no skill", async () => {
    await projectSkill();
    await chmod(join(project, ".opencode/skills/impeccable/scripts/impeccable"), 0o644);

    expect(await run()).toEqual(
      inactive(
        "no official Impeccable skill with an executable scripts/impeccable in the project or global skill folders",
        true,
      ),
    );
  });

  test.each([
    ".opencode/skills/impeccable",
    ".agents/skills/impeccable",
    ".claude/skills/impeccable",
  ])("the project's %s is found", async (directory) => {
    await skill(join(project, directory));

    expect(await run()).toEqual(ready(".", join(project, directory)));
  });

  test("a skill next to the target wins over the project root's", async () => {
    await manifest(["apps/*"]);
    await workspace("apps/web");
    await documented("apps/web");
    await projectSkill();
    await skill(join(project, "apps/web/.claude/skills/impeccable"));

    expect(await run()).toEqual(
      ready("apps/web", join(project, "apps/web/.claude/skills/impeccable")),
    );
  });

  test.each([
    [{}, ".config/opencode/skills/impeccable"],
    [{ XDG_CONFIG_HOME: "xdg" }, "xdg/opencode/skills/impeccable"],
    [{ OPENCODE_CONFIG_DIR: "custom" }, "custom/skills/impeccable"],
    [{}, ".agents/skills/impeccable"],
    [{}, ".claude/skills/impeccable"],
  ])("the global skill is found with %o at ~/%s", async (variables, directory) => {
    const env = Object.fromEntries(
      Object.entries(variables).map(([name, value]) => [name, join(home, value)]),
    );
    await skill(join(home, directory));

    expect(await run({ env: { HOME: home, ...env } })).toEqual(ready(".", join(home, directory)));
  });

  test("the project's skill wins over a global one", async () => {
    await skill(join(home, ".config/opencode/skills/impeccable"));
    await projectSkill();

    expect(await run()).toEqual(ready("."));
  });

  test("skillDirectory pins the skill, from the home directory too", async () => {
    await projectSkill();
    await skill(join(home, "pinned"));

    expect(await run({ options: { skillDirectory: "~/pinned" } })).toEqual(
      ready(".", join(home, "pinned")),
    );
  });

  test("a skillDirectory without a launcher is not silently replaced", async () => {
    await projectSkill();

    expect(await run({ options: { skillDirectory: "vendor/impeccable" } })).toEqual(
      inactive("skillDirectory vendor/impeccable has no executable scripts/impeccable", false),
    );
  });
});
