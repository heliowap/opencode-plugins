import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pinned from "./pinned.json" with { type: "json" };

export { pinned };
export const cache = fileURLToPath(new URL("../../.cache", import.meta.url));
export const release = join(cache, `skill-${pinned.skillVersion}`);
/** An installed official skill to test against, or the pinned release in the cache. */
export const officialSkill =
  process.env.IMPECCABLE_TEST_SKILL_DIR || join(release, pinned.skillPath);
/** `IMPECCABLE_HOME` for the tests: the launcher downloads and verifies its engine here. */
export const engineHome = join(cache, "engine");
/** A second engine, newer than the pinned skill's, run through `IMPECCABLE_BIN`. */
export const otherEngine = join(cache, `engine-${pinned.otherEngine.version}`, "impeccable");
