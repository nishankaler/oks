const { test } = require('node:test')
const assert = require('node:assert/strict')
const { options, runCLI } = require('../main/cli-provider.cjs')

const provider = 'claude'
test(provider + ' reads only a reviewed prompt on stdin and returns public answers and usage', async () => {
  const flags = options(provider, 'example', 'high')
  assert.ok(flags.includes('--effort'))
  assert.equal(flags[flags.indexOf('--tools') + 1], 'Read,Glob,Grep')
  const script = `
 const prompt=require('node:fs').readFileSync(0,'utf8')
 if(prompt!=='Hello' || process.env.OPENKEY_API_KEY || process.env.STUDIO_TEST_ASAR)process.exit(2)
 if(process.env.CLAUDE_CONFIG_DIR!==process.cwd() || process.env.CODEX_HOME)process.exit(3)
 const usage={input_tokens:9,output_tokens:5}
 const rows=   [{type:'assistant',message:{content:[{type:'thinking',thinking:'omit'},{type:'text',text:'Public response'}]}},{type:'result',result:'Public response',usage}]
 for(const row of rows)console.log(JSON.stringify(row))
 `
  const updates = []
  const result = await runCLI({
    program: process.execPath,
    cwd: __dirname,
    config: __dirname,
    args: ['-e', script, provider],
    prompt: 'Hello',
    signal: new AbortController().signal,
    provider,
    update: (e) => updates.push(e),
  })
  assert.equal(result.usage.totalTokens, 14)
  assert.deepEqual(
    updates.map((e) => e.content.text),
    ['Public response']
  )
})
test('CLI providers reject option injection and support cancellation', async () => {
  assert.throws(() => options('claude', '--shell'))
  assert.throws(() => options('other'))
  const controller = new AbortController()
  const job = runCLI({
    program: process.execPath,
    cwd: __dirname,
    args: ['-e', 'setInterval(()=>{},10000)'],
    prompt: 'wait',
    signal: controller.signal,
    provider: 'claude',
    update: () => {},
  })
  controller.abort()
  assert.equal((await job).stopReason, 'cancelled')
})
test('Agent handoffs reject OpenKey keys before opening a confirmation', async () => {
  const { runExternal } = require('../main/external-session.cjs')
  for (const provider of ['claude', 'acp']) {
    await assert.rejects(
      runExternal(
        { library: { project: () => ({ root: __dirname }) } },
        {},
        { provider, program: process.execPath, text: 'never send ok_live_p1.fake' }
      ),
      /credentials/
    )
  }
})

test('generic CLI handoff cannot launch Codex outside the managed account flow', () => {
  assert.throws(() => options('codex'), /Unknown/)
  assert.throws(() => runCLI({ provider: 'codex', signal: new AbortController().signal }), /Unknown/)
  assert.ok(
    !Object.keys(require('../main/cli-provider.cjs').installed()).some((name) => /codex/i.test(name))
  )
  assert.ok(!require('../main/acp-presets.cjs').presets.some(({ id }) => /codex/i.test(id)))
})
