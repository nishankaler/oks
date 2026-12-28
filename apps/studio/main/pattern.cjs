const { isMainThread, workerData, parentPort, Worker } = require('node:worker_threads')
if (!isMainThread) {
  const { grep } = require('./context.cjs')
  const { root, query } = workerData
  Promise.resolve()
    .then(() => grep(root, query, null, new RegExp(query, 'iu')))
    .then(
      (value) => parentPort.postMessage({ value }),
      (e) => parentPort.postMessage({ error: e.message })
    )
}
function search(root, query, signal) {
  signal?.throwIfAborted()
  if (typeof query !== 'string' || !query.trim() || query.length > 500)
    throw Error('Enter a short pattern.')
  const worker = new Worker(__filename.replace('/app.asar/main/', '/app.asar.unpacked/build/'), {
    workerData: { root, query },
  })
  return new Promise((resolve, reject) => {
    let done = false
    const finish = ({ value, error }) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      worker.terminate()
      if (error) reject(Error(error))
      else resolve(value)
    }
    const cancel = () => finish({ error: 'Pattern search cancelled or timed out.' })
    const timer = setTimeout(cancel, 8000)
    signal?.addEventListener('abort', cancel, { once: true })
    worker.once('message', finish)
    worker.once('error', (e) => finish({ error: e.message }))
    worker.once('exit', cancel)
  })
}
module.exports = { search }
