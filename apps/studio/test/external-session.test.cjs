const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Library } = require('../main/library.cjs')
const { Agent } = require('../main/agent.cjs')
const { runExternal, promptAgent, handoff, executable } = require('../main/external-session.cjs')

const fixture = String.raw`
const output=data=>console.log(JSON.stringify({jsonrpc:'2.0',...data}))
const update=value=>output({method:'session/update',params:{sessionId:'sample',update:value}})
let reply
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params,result}=JSON.parse(line)
 if(method==='initialize')output({id,result:{protocolVersion:1}})
 if(method==='session/new')output({id,result:{sessionId:'sample',configOptions:[{category:'model',id:'which',type:'select'}]}})
 if(method==='session/set_config_option')output({id,result:{}})
 if(method==='session/prompt'){
  if(params.prompt[0].text==='wait')return
  reply=id
  update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'skip'}})
  update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Ready'}})
  output({id:101,method:'session/request_permission',params:{sessionId:'sample',toolCall:{title:'Create file'},options:[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'no'}]}})
 }
 if(id===101){
  if(result.outcome.optionId==='once')require('node:fs').writeFileSync('result.txt','ok')
  update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:' '+result.outcome.optionId}})
  output({id:reply,result:{stopReason:'end_turn',usage:{inputTokens:10,outputTokens:3,totalTokens:13}}})
 }
})
`
function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-acp-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const library = new Library(dir),
    root = path.join(dir, 'repo')
  fs.mkdirSync(root)
  const project = library.open(root).id
  fs.writeFileSync(path.join(dir, 'fake.cjs'), fixture)
  const spec = {
    program: process.execPath,
    args: [path.join(dir, 'fake.cjs')],
    model: 'example',
    project,
    text: 'test',
  }
  return { spec, dir, library, root }
}
test('external agents require review, report usage, record public messages and checkpoint edits', async (t) => {
  const { dir, spec, library } = setup(t)
  const queue = { rows: new Map() }
  const done = Promise.withResolvers()
  const agent = new Agent(dir, library, {}, (event) => {
    if (event.method === 'approval') agent.respond(event.id, true)
    if (event.method === 'turn/completed') done.resolve(event.params.turn)
  })
  assert.equal(await runExternal(agent, queue, spec, () => false), undefined)
  assert.equal(library.data.chats.length, 0)
  const { chat } = await runExternal(agent, queue, spec, () => true)
  const turn = await done.promise
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(turn.tokens, 13)
  assert.equal(agent.active.size, 0)
  assert.equal(turn.items.at(-1).text, 'Ready once')
  assert.equal(turn.items.find((i) => i.operation === 'acp').checkpoints[0].path, 'result.txt')
  assert.doesNotMatch(JSON.stringify(agent.history(chat.id)), /skip/)
  assert.match(handoff([turn]), /User: test/)
  assert.throws(() => executable({ ...spec, program: 'invalid' }))
  assert.throws(() => executable({ ...spec, args: ['openkey_p1.example'] }))
})
test('ACP decline chooses reject once and cancellation stops a hanging agent', async (t) => {
  const { spec, root } = setup(t)
  const controller = new AbortController()
  const chunks = []
  const options = {
    ...spec,
    signal: controller.signal,
    cwd: root,
    prompt: 'test',
    update: (u) => chunks.push(u),
    approve: () => false,
  }
  await promptAgent(options)
  assert.equal(chunks.at(-1).content.text, ' no')
  assert.ok(!fs.existsSync(path.join(root, 'result.txt')))
  const wait = promptAgent({ ...options, prompt: 'wait' })
  setTimeout(() => controller.abort(), 100)
  await assert.rejects(wait, /stopped/)
})

test('ACP resumes in the original chat and skips replay without exposing session handles', async (t) => {
  const { resumeOptions } = require('../main/external-session.cjs')
  const { dir, spec, library, root } = setup(t)
  const controller = new AbortController()
  await assert.rejects(
    promptAgent({ ...spec, cwd: root, resumeId: 'sample', signal: controller.signal }),
    /no longer load/
  )
  fs.writeFileSync(
    spec.args[0],
    fixture.replace('protocolVersion:1', 'protocolVersion:1,agentCapabilities:{loadSession:true}').replace(
      "if(method==='session/new')",
      `
    if(method==='session/load'){
      if(params.sessionId!=='sample'||params.cwd!==process.cwd())process.exit(3)
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'replay'}})
      require('node:fs').writeFileSync('loaded','yes')
      output({id,result:{configOptions:[{category:'model',id:'which',type:'select'}]}})
    }
    if(method==='session/new')`
    )
  )
  const queue = { rows: new Map() }
  let done = Promise.withResolvers()
  const agent = new Agent(dir, library, {}, (event) => {
    if (event.method === 'approval') agent.respond(event.id, false)
    if (event.method === 'turn/completed') done.resolve(event.params.turn)
  })
  const { chat } = await runExternal(agent, queue, spec, () => true)
  await done.promise
  const choice = resumeOptions(agent, chat.id)
  assert.deepEqual(choice, { program: fs.realpathSync(process.execPath), model: 'example' })
  const request = { id: chat.id, project: chat.project, text: 'more', resume: true }
  await assert.rejects(
    runExternal(agent, queue, { ...request, include: true }, () => true),
    /cannot be resumed/
  )
  done = Promise.withResolvers()
  await runExternal(agent, queue, request, (title) => title === 'Resume external session?')
  const turn = await done.promise
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(turn.items.at(-1).text, 'Ready no')
  assert.equal(fs.readFileSync(path.join(root, 'loaded'), 'utf8'), 'yes')
  assert.doesNotMatch(JSON.stringify(agent.history(chat.id)), /sample|replay/)
  agent.saveHistory(chat.id, [])
  assert.equal(resumeOptions(agent, chat.id), undefined)
})
