// Only describe an identifiable foreground check. A shell list or pipeline can
// report a different program's exit code, so leave those to the command log.
function checkKind(command) {
  if (typeof command !== 'string') return
  const line = command
    .trim()
    .replace(/^cd\s+[^;&|\n]+&&\s*/, '')
    .replace(/^(?:\w+=\S+\s+)+/, '')
  if (/[;&|\n\x60]|[$]\(/.test(line) || /^test(?:\s|$)/.test(line)) return
  const script = line
    .replace(/^(?:npm|pnpm|yarn|bun)(?:\s+(?:--prefix|-C|--filter|--cwd)\s+\S+)*\s+(?:run\s+|exec\s+)?/, '')
    .replace(/^(?:npx|bunx|uv run|poetry run|python3? -m)\s+/, '')
    .replace(/^(?:[./\w-]+\/)/, '')
  if (
    /^(?:test(?:[:.-][\w:-]+)?|jest|vitest|pytest|unittest|playwright test|node (?:--\S+ )*--test|(?:cargo|go|swift|deno|bun) test|xcodebuild(?: .*)? test)(?:\s|$)/.test(
      script
    )
  )
    return 'test'
  if (/^(?:build|next build|vite build|cargo build|go build|swift build)(?:\s|$)/.test(script))
    return 'build'
  if (/^(?:typecheck|type-check|check:types|tsc\b.*--noEmit|mypy|pyright|cargo check)(?:\s|$)/.test(script))
    return 'types'
  if (/^(?:lint|eslint|ruff check|biome lint)(?:\s|$)/.test(script)) return 'lint'
}

// Read only runner summaries, before the terminal preview is clipped. Retain
// numeric facts, never arbitrary output as a progress message.
function testCounts(output) {
  const text = output
    .slice(-12000)
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\r/g, '\n')
  const lines = text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const result = {}
  for (const line of lines) {
    // Node TAP/spec, Deno and Bun.
    const field = line.match(/^(?:#|ℹ)\s+(pass|fail|cancelled|skipped|todo)\s+(\d+)$/i)
    const bun = line.match(/^(\d+) (pass|fail|skip|todo)$/)
    if (field || bun) {
      const name = (field?.[1] || bun[2]).toLowerCase()
      const key = name === 'skip' ? 'skipped' : name
      if (Object.hasOwn(result, key)) return
      result[key] = Number(field?.[2] || bun[1])
      continue
    }
    // Jest/Vitest, pytest, Playwright, Deno and cargo test.
    if (
      !/^(?:Tests\s+:?\s*|Tests:\s*|test result: |ok \||failed \||=*\s*\d+ (?:passed|failed|skipped|errors?\b|xfailed|xpassed|flaky)\b)/i.test(
        line
      )
    )
      continue
    for (const match of line.matchAll(
      /\b(\d+) (passed|failed|skipped|ignored|pending|todo|errors?|xfailed|xpassed|flaky)\b/gi
    )) {
      const type = match[2].toLowerCase()
      const key =
        type === 'passed'
          ? 'pass'
          : type === 'failed'
            ? 'fail'
            : type.startsWith('error')
              ? 'errors'
              : type === 'flaky'
                ? 'flaky'
                : 'skipped'
      result[key] = (result[key] || 0) + Number(match[1])
    }
  }
  if (Object.values(result).some((n) => !Number.isSafeInteger(n))) return
  if (Object.keys(result).length) return result
}

module.exports = { checkKind, testCounts }
