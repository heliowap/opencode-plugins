import type { Base, Facts } from "./facts.ts"

const OPTION = 'this plugin\'s "base" option'

const plural = (count: number, noun: string) => `${count} ${count === 1 ? noun : `${noun}s`}`

const head = (facts: Facts) => {
  const commit = facts.head ?? "an unknown commit"
  return facts.branch ? `Base check: branch ${facts.branch} at ${commit}.` : `Base check: detached HEAD at ${commit}.`
}

const base = (base: Base) => {
  if (base.state === "missing") return `Base: no base ref resolved; set ${OPTION}.`
  if (base.state === "unresolved") return `Base: ${base.ref} does not resolve here; check ${OPTION}.`
  if (base.state === "unreadable") return `Base: the distance to ${base.ref} could not be counted.`
  if (base.behind === 0) return `Base: current with ${base.ref}.`
  return `Base: ${plural(base.behind, "commit")} behind ${base.ref}.`
}

// A detached HEAD has no upstream to be in sync with, so it gets no line at all.
const upstream = (facts: Facts) => {
  if (!facts.branch) return undefined
  if (!facts.upstream) return `Upstream: ${facts.branch} tracks nothing.`
  const { ref, behind, ahead } = facts.upstream
  if (behind === 0 && ahead === 0) return `Upstream: in sync with ${ref}.`
  if (ahead === 0) return `Upstream: ${plural(behind, "commit")} behind ${ref}.`
  if (behind === 0) return `Upstream: ${plural(ahead, "commit")} ahead of ${ref}.`
  return `Upstream: ${plural(behind, "commit")} behind and ${ahead} ahead of ${ref}.`
}

const worktree = (facts: Facts) => {
  if (facts.dirty === undefined) return "Worktree: could not be read."
  if (facts.dirty === 0) return "Worktree: clean."
  return `Worktree: ${plural(facts.dirty, "uncommitted change")}, so a rebase here would need a stash.`
}

export const describe = (facts: Facts) =>
  [
    head(facts),
    base(facts.base),
    upstream(facts),
    worktree(facts),
    facts.fetch === "failed"
      ? "Fetch: git fetch --prune failed, so these counts come from local refs and may be stale."
      : undefined,
  ]
    .filter((candidate) => candidate !== undefined)
    .join("\n")
