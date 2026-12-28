// Only show unambiguous same-repository ancestry. Forks may reuse branch names.
export function stackOf(rows, current) {
  if (current.isCrossRepository || !current.headRefName) return []
  const valid = rows.filter((r) => !r.isCrossRepository && r.headRefName && r.baseRefName)
  const chain = [current]
  const visited = new Set([current.number])
  for (const before of [true, false]) {
    for (;;) {
      const edge = before ? chain[0] : chain.at(-1)
      const matches = valid.filter((r) =>
        before ? r.headRefName === edge.baseRefName : r.baseRefName === edge.headRefName
      )
      if (matches.length !== 1) break
      const next = matches[0]
      if (visited.has(next.number)) return []
      visited.add(next.number)
      if (before) chain.unshift(next)
      else chain.push(next)
    }
  }
  return chain
}
