const { parentPort } = require('node:worker_threads')
const { newQuickJSWASMModuleFromVariant } = require('quickjs-emscripten-core')
const variant = require('@jitl/quickjs-singlefile-cjs-release-sync').default
const modulePromise = newQuickJSWASMModuleFromVariant(variant)
// No JS host objects are installed. Every invocation starts in a clean realm.
parentPort.on('message', async ({ source, input, validate }) => {
  const vm = (await modulePromise).newContext()
  vm.runtime.setMemoryLimit(24 * 1024 * 1024)
  vm.runtime.setMaxStackSize(384 * 1024)
  const deadline = Date.now() + 1500
  vm.runtime.setInterruptHandler(() => Date.now() > deadline)
  try {
    const code = '(async function(input){"use strict";\n' + source + '\n})'
    const script = validate
      ? 'typeof ' + code
      : 'globalThis.__compute = {done:false}; (async()=>{try{' +
        '__compute.value = JSON.stringify(await ' +
        code +
        '(' +
        (typeof input === 'string' ? input : (JSON.stringify(input) ?? 'null')) +
        ')) ?? "null"' +
        '}catch(error){__compute.error=String(error?.message||error)}finally{__compute.done=true}})()'
    const result = vm.evalCode(script)
    if (result.error) {
      const error = vm.dump(result.error)
      result.error.dispose()
      throw Error(error?.message || 'Invalid script')
    }
    if (validate) {
      const valid = vm.getString(result.value) === 'function'
      result.value.dispose()
      parentPort.postMessage({ value: valid })
      return
    }
    result.value.dispose()
    while (true) {
      const jobs = vm.runtime.executePendingJobs()
      if (jobs.error) {
        const error = vm.dump(jobs.error)
        jobs.error.dispose()
        throw Error(error?.message || 'Invalid script')
      }
      if (jobs.value?.alive) jobs.value.dispose()
      const state = vm.evalCode('__compute.done ? "done" : "pending"')
      if (state.error) {
        const error = vm.dump(state.error)
        state.error.dispose()
        throw Error(error?.message || 'Invalid script')
      }
      const done = vm.getString(state.value) === 'done'
      state.value.dispose()
      if (done) break
      if (Date.now() > deadline || jobs.value === 0) throw Error('Computation timed out.')
    }
    const resultText = vm.evalCode('JSON.stringify({value:__compute.value,error:__compute.error})')
    if (resultText.error) {
      const error = vm.dump(resultText.error)
      resultText.error.dispose()
      throw Error(error?.message || 'Invalid script')
    }
    const completed = JSON.parse(vm.getString(resultText.value))
    resultText.value.dispose()
    if (completed.error) throw Error(completed.error)
    const raw = completed.value
    if (raw.length > 256000) throw Error('Result is larger than 256 KB.')
    parentPort.postMessage({ value: validate ? true : JSON.parse(raw) })
  } catch (e) {
    parentPort.postMessage({ error: String(e.message).slice(0, 500) })
  } finally {
    vm.dispose()
  }
})
