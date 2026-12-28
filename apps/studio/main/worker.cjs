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
    const code = '(function(input){"use strict";\n' + source + '\n})'
    const script = validate
      ? 'typeof ' + code
      : 'JSON.stringify(' + code + '(JSON.parse(' + JSON.stringify(input) + ')))'
    const result = vm.evalCode(script)
    if (result.error) {
      const error = vm.dump(result.error)
      result.error.dispose()
      throw Error(error?.message || 'Invalid script')
    }
    const raw = vm.getString(result.value)
    result.value.dispose()
    if (raw.length > 256000) throw Error('Result is larger than 256 KB.')
    parentPort.postMessage({ value: validate ? true : JSON.parse(raw) })
  } catch (e) {
    parentPort.postMessage({ error: String(e.message).slice(0, 500) })
  } finally {
    vm.dispose()
  }
})
