// Puts the official skill and its engine in the ignored .cache/, so no test depends on a user install.
// The release archive is checked against pinned.json, and the official launcher checks its engine
// against the manifest inside that archive. The second engine is checked against pinned.json.
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cache, engineHome, officialSkill, otherEngine, pinned, release } from "./skill.ts";

async function run(command: string[], env: Record<string, string>) {
  const child = Bun.spawn(command, { env, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if ((await child.exited) !== 0) throw new Error(`${command.join(" ")} failed: ${err || out}`);
  return out.trim();
}

async function download(url: string, sha256: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (digest !== sha256) throw new Error(`${url}: sha256 ${digest}, expected ${sha256}`);
  return bytes;
}

async function fetchOtherEngine() {
  const asset = `impeccable-${process.platform}-${process.arch}`;
  const sha256 = (pinned.otherEngine.sha256 as Record<string, string>)[asset];
  if (!sha256) throw new Error(`no pinned engine ${pinned.otherEngine.version} for ${asset}`);
  const bytes = await download(`${pinned.otherEngine.releases}/${asset}`, sha256);
  await mkdir(dirname(otherEngine), { recursive: true });
  await Bun.write(`${otherEngine}.part`, bytes);
  await chmod(`${otherEngine}.part`, 0o755);
  await rename(`${otherEngine}.part`, otherEngine);
}

async function fetchSkill() {
  const bytes = await download(pinned.archive, pinned.sha256);
  const staging = await mkdtemp(join(cache, "staging-"));
  const archive = join(staging, "universal.zip");
  await Bun.write(archive, bytes);
  await run(["unzip", "-q", archive, `${pinned.skillPath}/*`, "-d", join(staging, "skill")], {
    PATH: "/usr/bin:/bin",
  });
  await rm(release, { recursive: true, force: true });
  await rename(join(staging, "skill"), release);
  await rm(staging, { recursive: true, force: true });
}

await mkdir(join(cache, "home"), { recursive: true });
const launcher = join(officialSkill, "scripts/impeccable");
if (!existsSync(launcher)) {
  if (process.env.IMPECCABLE_TEST_SKILL_DIR) throw new Error(`no launcher at ${launcher}`);
  await fetchSkill();
}
const version = await run([launcher, "engine-probe"], {
  PATH: "/usr/bin:/bin",
  HOME: join(cache, "home"),
  IMPECCABLE_HOME: engineHome,
  IMPECCABLE_NO_TELEMETRY: "1",
});
console.log(`${version} from ${officialSkill}`);
if (!existsSync(otherEngine)) await fetchOtherEngine();
