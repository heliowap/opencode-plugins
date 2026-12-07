// Reads package.json, the two documents and the skill folders: never OpenCode configuration,
// provider settings or credentials.
import { constants } from "node:fs";
import { access, glob, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { record } from "./record.ts";
import {
  type Choice,
  documents,
  expandPath,
  inactive,
  parseManifest,
  parseOptions,
  refused,
  type Resolution,
  selectTarget,
  skillCandidates,
  unsupported,
  within,
  workspaceGlobs,
} from "./resolution.ts";

type Input = {
  projectDirectory: string;
  locationDirectory: string;
  options: unknown;
  env: Record<string, string | undefined>;
  platform: string;
};

const code = (error: unknown) => (record(error) ? error.code : undefined);
const absent = (error: unknown) => code(error) === "ENOENT" || code(error) === "ENOTDIR";

// Absent is an answer. Any other failure goes to the adapter: guessing past it could watch the
// wrong directory.
const ifPresent = <Value>(read: Promise<Value>) =>
  read.catch((error: unknown) => {
    if (absent(error)) return undefined;
    throw error;
  });
const canonical = (path: string) => ifPresent(realpath(path));
const status = (path: string) => ifPresent(stat(path));

async function documented(directory: string, root: string) {
  for (const name of documents) {
    const file = await canonical(join(directory, name));
    // Only a document inside the project activates it. This does not limit what `context` reads.
    if (file && within(root, file) && (await status(file))?.isFile()) return true;
  }
  return false;
}

async function discoverTarget(root: string, location: string): Promise<Choice> {
  const rootDocumented = await documented(root, root);
  const text = await ifPresent(readFile(join(root, "package.json"), "utf8"));
  const parsed = text === undefined ? { manifest: undefined } : parseManifest(text);
  if (!parsed)
    return {
      reason:
        "package.json is not valid JSON, so its workspaces are unknown: set the targetDirectory option",
      quiet: !rootDocumented,
    };
  const { include, exclude } = workspaceGlobs(parsed.manifest);
  const workspaces = new Set<string>();
  if (include.length)
    for await (const match of glob(include, { cwd: root, exclude })) {
      const directory = await canonical(dirname(join(root, match)));
      if (!directory || directory === root || !within(root, directory)) continue;
      if (await documented(directory, root)) workspaces.add(directory);
    }
  return selectTarget({ root, location, workspaces: [...workspaces], rootDocumented });
}

async function explicitTarget(value: string, root: string, home: string): Promise<Choice> {
  const target = await canonical(expandPath(value, root, home));
  if (!target || !(await status(target))?.isDirectory())
    return { reason: `targetDirectory ${value} is not a directory`, quiet: false };
  if (!within(root, target))
    return { reason: `targetDirectory ${value} is outside the project`, quiet: false };
  return { target };
}

async function launcherIn(skillDirectory: string) {
  const launcher = join(skillDirectory, "scripts/impeccable");
  if (!(await status(launcher))?.isFile()) return undefined;
  return access(launcher, constants.X_OK).then(
    () => launcher,
    (error: unknown) => {
      // Here EACCES is the answer: the file is there and is not executable.
      if (absent(error) || code(error) === "EACCES") return undefined;
      throw error;
    },
  );
}

export async function resolve(input: Input): Promise<Resolution> {
  const platform = unsupported(input.platform);
  if (platform) return platform;
  const parsed = parseOptions(input.options);
  if ("reason" in parsed) return inactive(parsed.reason);
  const { targetDirectory, skillDirectory } = parsed.options;
  const home = input.env.HOME || homedir();
  const projectRoot = await canonical(input.projectDirectory);
  if (!projectRoot) return inactive("the project directory cannot be read", true);
  const location = (await canonical(input.locationDirectory)) ?? projectRoot;
  const choice = targetDirectory
    ? await explicitTarget(targetDirectory, projectRoot, home)
    : await discoverTarget(projectRoot, location);
  if ("reason" in choice) return inactive(choice.reason, choice.quiet);
  const { target } = choice;
  const refusal = refused(target, await canonical(home));
  if (refusal) return refusal;

  const candidates = skillDirectory
    ? [expandPath(skillDirectory, projectRoot, home)]
    : skillCandidates({ projectRoot, target, home, env: input.env });
  for (const candidate of candidates) {
    const launcher = await launcherIn(candidate);
    if (launcher)
      return {
        status: "ready",
        projectRoot,
        targetDirectory: target,
        skillDirectory: candidate,
        launcher,
      };
  }
  return skillDirectory
    ? inactive(`skillDirectory ${skillDirectory} has no executable scripts/impeccable`)
    : inactive(
        "no official Impeccable skill with an executable scripts/impeccable in the project or global skill folders",
        true,
      );
}
