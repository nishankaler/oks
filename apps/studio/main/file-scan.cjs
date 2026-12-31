// One worker per typing session. Send closes it without waiting for a scan to finish.
const { parentPort, workerData } = require('node:worker_threads')
const { readFile, lstat } = require('node:fs/promises')
const path = require('node:path')
const { codeContext } = require('./code-context.cjs')
const { localPath } = require('./library.cjs')
const { privateName } = require('./shared/text-safety.cjs')

const root = workerData.root
// Names only. A later match must still pass the live project and content checks.
const declarations = new Map()
const controller = new AbortController()
const signal = controller.signal
parentPort.on('message', async (request) => {
  if (!request) {
    controller.abort()
    parentPort.close()
    return
  }
  try {
    if (request.refs?.length) {
      // Warm the filesystem cache only. Send still resolves and reads attachments live.
      let budget = 512 * 1024
      for (const ref of request.refs.slice(0, 30)) {
        signal.throwIfAborted()
        if (privateName.test(ref) || ref.split('/').some((part) => part.startsWith('.'))) continue
        const full = await localPath(root, ref)
        if (full !== path.join(root, ref)) continue
        const stat = await lstat(full)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > budget) continue
        budget -= stat.size
        await readFile(full, { signal })
      }
      parentPort.postMessage([])
      return
    }
    const result = await codeContext({ root, project: { root }, declarations }, request.text, signal)
    parentPort.postMessage(result.filtered ? { filtered: true } : result.rows)
  } catch {
    if (!signal.aborted) parentPort.postMessage([])
  }
})
