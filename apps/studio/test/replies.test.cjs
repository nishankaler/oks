const {test}=require('node:test')
const assert=require('node:assert/strict')
const {streamText}=require('../main/stream.cjs')
const {listings}=require('../main/registry.cjs')
function events(chunks,complete=true){
 const payload=chunks.map(delta=>'data: '+JSON.stringify({choices:[{delta}]})+'\r\n\r\n').join('')+(complete?'data: [DONE]\r\n\r\n':'')
 const bytes=Buffer.from(payload)
 return new Response(new ReadableStream({start(controller){
   for(let i=0;i<bytes.length;i+=3)controller.enqueue(bytes.subarray(i,i+3))
   controller.close()
 }}))
}
test('streams split UTF-8 and public summaries, hiding keys and private fields', async () => {
  const parts = [],
    notes = [],
    previews = []
  const response = events([
    { reasoning_content: 'private', reasoning: 'private', reasoning_summary: 'Reviewed ' },
    {
      reasoning_summary: [
        { type: 'summary_text', text: 'the files.' },
        { type: 'other', text: 'private' },
      ],
    },
    { content: 'Hello 🌎! op' },
    { content: 'enkey_p1.' },
    { content: 'secretvalue' },
    { content: ' is hidden.' },
  ])
  const result = await streamText(
    response,
    (t) => parts.push(t),
    null,
    (t, live) => (live ? previews : notes).push(t)
  )
  assert.deepEqual(previews, ['Reviewed ', 'Reviewed the files.'])
  assert.deepEqual(notes, ['Reviewed the files.'])
  assert.equal(result, 'Hello 🌎! [hidden] is hidden.')
  assert.equal(parts.join(''), result)
  assert.ok(parts.length > 1)
})
test('a single buffered reply places the summary before the first answer update', async () => {
  const rows = []
  const response = new Response(
    'data: {"choices":[{"delta":{"reasoning_summary":"Checked.","content":"Done."}}]}\n\ndata: [DONE]\n\n'
  )
  await streamText(response, (text) => rows.push(text), null, (text, live) => {
    if (live) rows.push(text)
  })
  assert.deepEqual(rows, ['Checked.', 'Done.'])
})
test('summary previews mask split keys and never display action data', async () => {
  const seen = []
  await streamText(
    events([
      { reasoning_summary: 'Looking at op' },
      { reasoning_summary: 'enkey_p1.abc' },
      { reasoning_summary: 'def in the file.' },
      { reasoning_summary: ' {"stu' },
      { reasoning_summary: 'dio":"run","argv":["private"]}' },
      { content: 'Done' },
    ]),
    null,
    null,
    (text, live) => {
      if (live) seen.push(text)
    }
  )
  assert.equal(seen.at(-1).trim(), 'Looking at [hidden] in the file.')
  assert.doesNotMatch(seen.join(''), /private|abc|def|studio/)
})
test('partial tool envelopes never render or execute',async()=>{
 for(const prefix of ['','```json\n']){
   const partial=events([{content:prefix+'{'},{content:'"studio":"run"'}],false)
   await assert.rejects(streamText(partial,()=>assert.fail('Tool envelope in reply')),/Incomplete/)
 }
})
test('registry search only returns supported credential-free endpoints',()=>{
 const remote={type:'streamable-http',url:'https://example.org/mcp'}
 const servers=[{server:{name:'org.example/demo',title:'Demo',remotes:[remote,remote,{...remote,url:'http://localhost/mcp'},{...remote,url:'https://example.com/mcp?key=value'},{...remote,type:'sse',url:'https://example.org/sse'},{...remote,url:'https://{tenant}.example.com/mcp'}]}}]
 assert.deepEqual(listings({servers}).map(r=>[r.url,r.type]),[[remote.url,'http'],['https://example.org/sse','sse']])
})
test('composer triggers at the cursor, keeps URLs and email addresses intact, and handles nested files', async()=>{
 const {trigger,commands,projectName}=await import('../src/palette.mjs')
 assert.equal(trigger('x@example.com',13),null)
 assert.equal(trigger('https://example.com',19),null)
 assert.deepEqual(trigger('See @src/chat and more',13),{char:'@',query:'src/chat',start:4,end:13})
 assert.equal(trigger('use /plan',9).query,'plan')
 assert.equal(projectName('openkey-studio'),'OpenKey Studio')
 const options=commands({active:{}}).map(c=>c.id)
 for(const id of ['worktree','plan','model','ide-context','reasoning','mcp','computer','browser','fork','review'])assert.ok(options.includes(id))
})

const pair = { base: 'https://example.test/v1', model: 'test', key: '' }
const chat = { model: pair.model, messages: [{ role: 'user', content: 'Question' }] }
test(
  'code and ordinary JSON render while the stream is still open, and cancel interrupts the request',
  { timeout: 5000 },
  async (t) => {
    const controller = new AbortController()
    const first = Promise.withResolvers()
    const text = '```js\nconst data = {"ready":true}\n'
    let requests = 0
    t.mock.method(global, 'fetch', async () => {
      requests++
      return new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(
              Buffer.from('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n')
            )
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } }
      )
    })
    const { generate } = require('../main/models.cjs')
    const reply = generate(pair, chat, controller.signal, first.resolve)
    assert.equal(await first.promise, text)
    controller.abort()
    await assert.rejects(reply, { name: 'AbortError' })
    assert.equal(requests, 1)
  }
)

test('all direct transports use native tools and consume JSON fallback replies without resending', async (t) => {
  const { generate } = require('../main/models.cjs')
  const { agentTools } = require('../main/agent-tools.cjs')
  const { toolCall } = require('./chat-fixture.cjs')
  const replies = {
    chat: {
      choices: [
        {
          message: { content: null, tool_calls: [toolCall({ studio: 'read', path: '.' })] },
          finish_reason: 'tool_calls',
        },
      ],
    },
    responses: {
      status: 'completed',
      output: [
        {
          id: 'item1',
          type: 'function_call',
          status: 'completed',
          call_id: 't1',
          name: 'read',
          arguments: '{"path":"."}',
        },
      ],
    },
    messages: {
      content: [{ type: 'tool_use', id: 't1', name: 'read', input: { path: '.' } }],
      stop_reason: 'tool_use',
    },
    gemini: {
      candidates: [
        {
          content: { parts: [{ functionCall: { name: 'read', args: { path: '.' } } }] },
          finishReason: 'STOP',
        },
      ],
    },
  }
  const calls = []
  let current
  t.mock.method(global, 'fetch', async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) })
    return Response.json(replies[current])
  })
  for (current of Object.keys(replies)) {
    const reply = await generate(
      { ...pair, protocol: current },
      { ...chat, tools: agentTools('read', true, []) },
      t.signal
    )
    assert.equal(reply.text, '')
    assert.deepEqual(
      reply.calls.map((c) => [c.name, c.input]),
      [['read', { path: '.' }]]
    )
    const { url, body } = calls.at(-1)
    assert.ok(body.tools.length)
    if (current === 'gemini') assert.match(url, /:streamGenerateContent\?alt=sse$/)
    else assert.equal(body.stream, true)
    if (current === 'responses') assert.equal(body.store, false)
  }
  assert.equal(calls.length, 4)
})
