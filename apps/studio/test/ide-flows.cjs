// All inputs and project changes here target the parent test's disposable profile.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
module.exports = async ({
  studio,
  wait,
  run,
  el,
  click,
  set,
  has,
  command,
  screenshot,
  root,
  dir,
  group,
  replies,
  prompts,
  choose,
  keepWorking,
  resize,
}) => {
  function write(file, value) {
    const target = path.join(dir, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const message = el('textarea[aria-label=Message]') + '?.value'
  const button = (title, parent = '.modal') =>
    '[...document.querySelectorAll(' +
    JSON.stringify(parent + ' button') +
    ')].find(b=>!b.disabled && b.textContent.trim()===' +
    JSON.stringify(title) +
    ')'
  async function press(title, parent) {
    const target = button(title, parent)
    await wait(target)
    await run(target + '.click()')
  }
  const close = () => click('.modal [title="Close"]')
  const draftHas = (value) => wait(message + '.includes(' + JSON.stringify(value) + ')')
  const plugin = '.codex/plugins/cache/examples/demo/1.0.0/'
  write(plugin + '.codex-plugin/plugin.json', {
    name: 'Studio Helper',
    skills: './skills/',
    interface: { defaultPrompt: ['Explain this fixture.'] },
  })
  write(plugin + '.app.json', {
    apps: { github: { id: 'fixture-registration' }, example: { id: 'app-example' } },
  })
  write(plugin + 'skills/explain/SKILL.md', 'Use the exact local fixture example.')
  write(plugin + '.mcp.json', { mcpServers: { sample: { url: 'https://example.org/mcp' } } })
  write('extension/package.json', {
    name: 'Studio Snippets',
    contributes: {
      languages: [
        {
          id: 'studio-demo',
          aliases: ['Studio Demo'],
          extensions: ['.oks'],
          configuration: './language.json',
        },
      ],
      snippets: [
        { language: 'javascript', path: './snippets.json' },
        { language: 'studio-demo', path: './custom.json' },
      ],
      themes: [{ path: 'dark.json' }],
    },
  })
  write('extension/snippets.json', { Greeting: { prefix: 'hello', body: '// hello studio' } })
  write('extension/language.json', { comments: { lineComment: '--' } })
  write('extension/custom.json', { Welcome: { prefix: 'salute', body: 'salute world' } })
  write('extension/dark.json', {
    name: 'Night',
    colors: {
      'editor.background': '#222222',
      'editor.foreground': '#eeeeee',
    },
  })
  if (!(await run('!!document.querySelector(".modelPanel[data-open]")'))) await click('.modelLabel')
  if ((await run(el('.contextRingButton') + '.getAttribute("aria-label")')) !== 'Permissions: Read Only')
    await click('.contextRingButton')
  const localApps = (await studio('connections')).rows
  await press('Plugins', '.side')
  await press('Browse plugins', '.pageHead')
  await press('Scan this Mac', '.packLibrary')
  await press('Review all local (1)', '.packLibrary')
  await wait(has('1 selected · 0 skipped'))
  await press('Cancel')
  assert.deepEqual(await studio('pluginPacks', 'list'), [])
  await click('.packLibrary .marketInspect')
  await wait(has('Studio Helper'))
  await wait(el('.packApp .connectorIcon img') + '?.naturalWidth > 0')
  await screenshot('local-plugin')
  await press('Review connection')
  await wait(el('input[name=url]') + '?.value==="https://example.org/mcp"')
  await press('Cancel')
  assert.deepEqual((await studio('connections')).rows, localApps)
  await click('.packLibrary .marketInspect')
  await press('Import plugin')
  await press('Review GitHub')
  await wait(el('.packApp .appLink'))
  await press('Cancel', '.packApp .appLink')
  assert.deepEqual((await studio('connections')).rows, localApps)
  await click('.packContents summary')
  await press('Use in chat')
  await wait(el('textarea[aria-label=Message]'))
  await wait(el('.selectedTags button') + '?.textContent.trim()==="explain"')
  assert.equal(await run(el('.contextRingButton') + '.getAttribute("aria-label")'), 'Permissions: Read Only')
  await click('.contextRingButton')
  await press('Plugins', '.side')
  await press('Browse plugins', '.pageHead')
  await press('Scan this Mac', '.packLibrary')
  await press('Review all local (1)', '.packLibrary')
  await press('Import selected')
  await wait('!' + el('.modal'))
  assert.equal((await studio('pluginPacks', 'list')).length, 1)
  await click('button.toolSetsOpen')
  await set('Studio Helper', '.toolSets input[type=search]')
  await click('.toolSetOption[data-kind=plugin] input')
  await set('Explain code', '.toolSets input[aria-label="Set name"]')
  await click('.toolSetSave')
  await wait(el('.toolSetDelete'))
  const saved = await run('JSON.parse(localStorage.getItem("studio.toolSets.v1"))')
  assert.equal(saved[0].name, 'Explain code')
  assert.equal(saved[0].refs[0].name, 'explain')
  assert.equal((await studio('selectionSize', saved[0].refs)) > 0, true)
  await assert.rejects(studio('selectionSize', [{ ...saved[0].refs[0], name: 'Renamed' }]), /changed/)
  await close()
  await click('button.toolSetsOpen')
  await set('Explain code', '.toolSets select')
  await wait(el('.toolSetOption input:checked'))
  await resize(true)
  await wait(el('.toolSets') + '.scrollWidth <= ' + el('.toolSets') + '.clientWidth')
  await screenshot('tools-compact')
  await click('.toolSetUse')
  await wait(el('textarea[aria-label=Message]'))
  assert.equal(await run('document.querySelectorAll(".selectedTags button").length'), 1)
  await resize(false)
  await set('Use my new plugin')
  const sent = prompts.length
  await press('Plugins', '.side')
  await press('Browse plugins', '.pageHead')
  await set('Studio Helper', '.pluginControls .filter input')
  await wait('document.querySelectorAll(".marketRow").length===1')
  await click('.packLibrary .packManage')
  await press('Add to draft', '.packPrompts')
  await draftHas('Use my new plugin\n\nExplain this fixture.')
  assert.equal(prompts.length, sent)
  const fixture = require('./fixtures/plugin-server.cjs')
  write('sample.cjs', '(' + fixture.toString() + ')()')
  await press('Plugins', '.side')
  await press('Browse plugins', '.pageHead')
  await click('.packLibrary .packManage')
  await press('Add MCP server', '.packContents .packApp')
  await set('LocalFixture', '.modal input[name=name]')
  await set('stdio', '.modal form select')
  await set(process.env.npm_node_execpath || 'node', '.modal input[name=command]')
  await set(JSON.stringify([path.join(dir, 'sample.cjs')]), '.modal input[name=args]')
  await press('Connect')
  await wait('!' + el('.modal'))
  const connection = (await studio('connections')).rows.find((r) => r.name === 'LocalFixture')
  assert.deepEqual(connection.tools, ['ping'])
  await click('.packLibrary .packManage')
  await set(connection.id, 'select[aria-label="Tool for example"]')
  await close()
  await click('.packLibrary .packManage')
  await wait(el('select[aria-label="Tool for example"]') + '?.value===' + JSON.stringify(connection.id))
  await press('Use in chat', '.packApp')
  await wait(message + '?.includes("Explain this fixture.")')
  assert.equal(await run('document.querySelectorAll(".selectedTags button").length'), 2)
  assert.equal(prompts.length, sent)
  replies.push({ studio: 'mcp', server: connection.id, tool: 'ping', arguments: {} }, 'The plugin worked.')
  await click('[aria-label="Send message"]')
  await wait(el('.approval .primary'))
  assert.equal(prompts.length, sent + 1)
  await click('.approval .primary')
  await wait(has('The plugin worked.'))
  assert.match(JSON.stringify(prompts.at(-1)), /STUDIO_FIXTURE_PONG/)
  await studio('disconnectService', connection.id)
  assert.deepEqual((await studio('connections')).rows, localApps)
  assert.equal(JSON.stringify(prompts.at(-1)).split('Use the exact local fixture example').length, 2)
  assert.equal((await studio('library')).current, group.id)
  await press('Plugins', '.side')
  await press('Browse plugins', '.pageHead')
  choose(path.join(dir, 'extension'))
  await press('Add plugin', '.pageHead')
  await press('Choose file or folder')
  await press('Import plugin')
  await press('Use editor colors')
  await wait('document.documentElement.dataset.editorPalette === "active"')
  await close()
  await press('Reset editor colors', '.packLibrary')
  await wait('!document.documentElement.dataset.editorPalette')
  await require('./marketplace-plugins.cjs')({
    dir,
    write,
    studio,
    press,
    wait,
    run,
    click,
    close,
    set,
    el,
    has,
    choose,
    screenshot,
    resize,
  })
  await press('New chat⌘N', '.side')
  await wait(el('textarea[aria-label=Message]'))
  console.log(
    'Passed plugin scan, batch review, saved sets, draft suggestions, mapped app via approved stdio MCP, chat context and editor palette.'
  )
  write('long-one.md', 'a'.repeat(20000))
  write('long-two.md', 'b'.repeat(20000))
  for (const file of ['long-one.md', 'long-two.md']) {
    choose(path.join(dir, file))
    const pack = await studio('pluginPacks', 'pick')
    await studio('pluginPacks', 'install', pack.token)
  }
  const selected = (await studio('plugins', false)).filter((row) => row.name.startsWith('long-'))
  assert.equal(selected.length, 2)
  await assert.rejects(
    studio('send', {
      project: group.id,
      model: 'key-test',
      text: 'Check budget',
      mode: 'edit',
      tags: selected,
    }),
    /36,000/
  )
  assert.equal((await studio('library')).chats.length, 3)

  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Studio Fixture',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root }
    )
  write('Project/main.js', 'function greet() {\n  return "Hello"\n}\n')
  write('Project/README.md', '# Demo project\n\n## Usage\n\nCall greet to say hello.\n')
  write(
    'Project/demo.test.cjs',
    'console.error("main.js:2:3: error: demo diagnostic")\nprocess.exitCode = 1\n'
  )
  write(
    'Project/steps.cjs',
    [
      'function add(value) {',
      '  const delta = 1',
      '  const answer = value + delta',
      '  return answer',
      '}',
      'console.log("RESULT", add(41))',
    ].join('\n')
  )
  write('Project/sample file.ts', '// hi\r\n🧭foo')
  write('Project/other.ts', '// hi\n  foo')
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'Fixture')
  choose(root)
  await click('[title="Open a project folder"]')
  await command('project-tools')
  await wait(el('[aria-label="Project tools"]'))
  await screenshot('project-hub')
  await close()
  await command('codebase')
  const initialPrompts = prompts.length
  await set('What does greet return in main.js?', '[aria-label="Codebase question"]')
  await press('Search')
  await click('input[aria-label^="Include main.js"]')
  await screenshot('ask-codebase')
  await press('Add to draft')
  await draftHas('Cite file paths and line numbers')
  await draftHas('function greet()')
  assert.equal(prompts.length, initialPrompts)
  console.log('Passed local codebase question, citation draft and manual excerpt selection.')
  await command('knowledge')
  await press('New note')
  await set('API convention', '.modal form input')
  await set('Always preserve the greeting.', '.modal form textarea')
  await press('Save note')
  await press('Add to draft')
  await draftHas('Always preserve the greeting.')
  await command('knowledge')
  await press('Wiki')
  await wait(has('README.md'))
  await screenshot('project-knowledge')
  await close()
  await command('tasks')
  await press('Paste list')
  await set('- [ ] Check greeting\n- [x] Confirm location', '.taskBoard textarea[name=list]')
  await press('Add tasks')
  await click('[aria-label="Select Check greeting"]')
  await screenshot('project-tasks')
  await press('Review selected (1)')
  replies.push('Test task reviewed.')
  await press('Run task')
  await wait(el('[aria-label="Status for Check greeting"]') + '?.value==="review"')
  await press('Check greeting', '.taskBoard')
  await press('Add result to draft')
  await draftHas('Test task reviewed.')
  assert.match(JSON.stringify(prompts.at(-1)), /Check greeting/)
  console.log('Passed project hub, knowledge notes, wiki, checklist import and reviewed agent handoff.')

  await command('debug')
  const entry = '[aria-label="Debug entry file"]'
  await wait(el(entry) + '?.disabled === false')
  await set('steps.cjs', entry)
  await wait(el('.debugLines'))
  await press('Clear all')
  await click('[aria-label="Breakpoint line 3"]')
  await press('Start debugging')
  await wait(el('.debugLine.focused [aria-label="Breakpoint line 3"]'))
  await wait(el('.debugDetails') + '?.textContent.includes("41")')
  keepWorking()
  await screenshot('debugger')
  await press('Step over')
  await wait(el('.debugLine.focused [aria-label="Breakpoint line 4"]'))
  await press('Continue')
  await wait(el('.debugOutput') + '?.textContent.includes("RESULT 42")')
  await wait(has('Exit 0'))
  await press('Start debugging')
  await wait(el('.debugDetails'))
  await press('Stop', '.projectDebug')
  await wait(el('.debugActions [role=status]') + '?.textContent.trim().toLowerCase()==="stopped"')
  await close()
  console.log(
    'Passed breakpoint, locals, quit cancellation, step, continue and stop through Node debugger UI.'
  )

  const mockServer = require('./fixtures/language-server.cjs')
  // The helper has a restricted PATH. Use the test runner's actual Node,
  // including when a version manager installed it outside the system paths.
  const nodePath =
    process.env.npm_node_execpath || execFileSync('/usr/bin/which', ['node'], { encoding: 'utf8' }).trim()
  write('fixture-server', '#!' + nodePath + '\n(' + mockServer.toString() + ')()')
  const server = path.join(dir, 'fixture-server')
  fs.chmodSync(server, 0o700)
  choose(server)
  await command('language')
  await set('sample file.ts', '.languageTools input[list=languageFiles]')
  await set('0', 'select[aria-label="Imported language server"]')
  await wait(el('.languageTools input[readonly]') + '?.value==="typescript-language-server"')
  assert.equal(await run('!!' + el('[aria-label="Active language server"]')), false)
  await press('Choose language server…')
  await wait(el('[aria-label="Active language server"]'))
  await set('2', '.languageTools label:nth-child(1) input[type=number]')
  await set('3', '.languageTools label:nth-child(2) input[type=number]')
  await press('Hover')
  await wait(has('🧭 <b>text</b>'))
  assert.equal(await run(el('.languageText b') + ' != null'), false)
  await press('References')
  await wait(has('sample file.ts:2:3'))
  assert.equal(await run('document.querySelectorAll(".languageTools .ptResult").length'), 1)
  await press('Completions')
  await wait(el('.languageText') + '?.textContent.includes("foo")')
  await press('Definition')
  await wait(has('other.ts:2:3'))
  await screenshot('language-tools')
  await click('.languageTools .ptResult button')
  await wait(el('.previewHead b') + '?.title==="other.ts"')
  await click('[title="Edit in Studio"]')
  await wait(has('Ln 2, Col 3'))
  await run(
    'document.querySelector(".fileEdit textarea").dispatchEvent(new KeyboardEvent("keydown", {key:"F12", bubbles:true, cancelable:true}))'
  )
  await wait(el('.languageTools input[list=languageFiles]') + '?.value==="other.ts"')
  await close()
  await click('[title="Language tools for this file"]')
  await wait(el('.languageTools input[list=languageFiles]') + '?.value==="other.ts"')
  await close()
  await click('[title="Close panel"]')
  console.log('Passed local language server, hover, references, completions and source navigation.')
  await command('language')
  await set('sample file.ts', '.languageTools input[list=languageFiles]')
  await press('Choose language server…')
  await wait(el('[aria-label="Active language server"]'))
  await set('2', '.languageTools label:nth-child(1) input[type=number]')
  await set('3', '.languageTools label:nth-child(2) input[type=number]')
  await press('Rename')
  await set('newSymbol', '[aria-label="New identifier"]')
  await press('Preview rename')
  await wait('document.querySelectorAll(".languageRename section").length===2')
  const checkNames = (name) => {
    assert.equal(fs.readFileSync(path.join(root, 'sample file.ts'), 'utf8'), '// hi\r\n🧭' + name)
    assert.equal(fs.readFileSync(path.join(root, 'other.ts'), 'utf8'), '// hi\n  ' + name)
  }
  checkNames('foo')
  await screenshot('rename-preview')
  await press('Review rename')
  await wait(has('Renamed 2 occurrences.'))
  checkNames('newSymbol')
  await close()
  await command('replace')
  await press('Undo batch · 2 files')
  await wait(has('Restored 2 files.'))
  checkNames('foo')
  await close()
  console.log('Passed preview, reviewed two-file rename and guarded batch undo.')

  await click('[title="Files and changes"]')
  await press('Changes', '.inspector')
  await command('symbols')
  await wait(has('greet'))
  await click('.ptResult button')
  await click('[title="Edit in Studio"]')
  const contents = el('textarea[aria-label="File contents"]')
  const sourceText = (word) => 'function greet() {\n  return "' + word + '"\n}\n'
  const unchanged = async (word) => assert.equal(await run(contents + '.value'), sourceText(word))
  await wait(contents)
  await unchanged('Hello')
  if (
    !(await studio('editorAccessibility')) &&
    (await run(
      'matchMedia("(forced-colors: none) and (prefers-contrast: no-preference)").matches && !document.documentElement.hasAttribute("data-custom")'
    ))
  ) {
    await wait(el('.editSurface[data-painted] .syntax-keyword'))
    await wait(el('.editRuns') + '.textContent === ' + contents + '.value')
    await run('{const e=' + contents + '; e.focus(); e.setSelectionRange(17,17)}')
    await wait('document.querySelectorAll(".syntax-pair").length===2')
    await screenshot('editor-syntax')
    await click('.syntaxToggle')
    await wait('!' + el('.editHighlight'))
    await click('.syntaxToggle')
    await wait(el('.editSurface[data-painted]'))
    console.log('Passed syntax highlighting, matching brackets and plain text fallback.')
  } else {
    await wait(el('.syntaxToggle') + '.disabled')
    assert.equal(await run(el('.editHighlight') + ' !== null'), false)
    console.log('Passed native accessibility or contrast fallback.')
  }
  await set('const n=1\n', 'textarea[aria-label="File contents"]')
  await click('[title^="Format document"]')
  await wait(has('Formatted draft'))
  assert.equal(await run(contents + '.value'), 'const n = 1\n')
  assert.equal(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), sourceText('Hello'))
  const key = (shift) =>
    run(
      contents +
        '.dispatchEvent(new KeyboardEvent("keydown",{code:"KeyZ", key:"z",metaKey:true,shiftKey:' +
        shift +
        ',bubbles:true,cancelable:true}))'
    )
  await key(false)
  await wait(contents + '.value==="const n=1\\n"')
  await key(true)
  await wait(contents + '.value==="const n = 1\\n"')
  await key(false)
  await key(false)
  await unchanged('Hello')
  const conflict = '<<<<<<< HEAD\ncurrent\n||||||| base\nprevious\n=======\nincoming\n>>>>>>> branch\n'
  await set(conflict + sourceText('Hello'), 'textarea[aria-label="File contents"]')
  await wait(el('.mergeConflicts'))
  await click('[aria-label="Go to conflict"]')
  await screenshot('merge-conflict')
  await click('[data-resolution="incoming"]')
  await wait('!' + el('.mergeConflicts'))
  assert.equal(await run(contents + '.value'), 'incoming\n' + sourceText('Hello'))
  assert.equal(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), sourceText('Hello'))
  await key(false)
  await wait(el('.mergeConflicts'))
  await click('[data-resolution="base"]')
  await wait('!' + el('.mergeConflicts'))
  assert.equal(await run(contents + '.value'), 'previous\n' + sourceText('Hello'))
  await key(false)
  await key(false)
  await unchanged('Hello')
  console.log('Passed three-way merge choices and undo without saving or staging.')
  await assert.rejects(studio('formatDraft', group.id, 'bad.js', 'const a=1'), /project folder/)
  await assert.rejects(
    studio('formatDraft', (await studio('library')).current, 'bad.js', 'function {'),
    /Unexpected|expected/i
  )
  await click('[title^="Find and replace"]')
  await set('Hello', '[aria-label="Find in file"]')
  await set('Bonjour', '[aria-label="Replacement"]')
  await press('Replace all')
  await wait(contents + '.value.includes("Bonjour")')
  await unchanged('Bonjour')
  await screenshot('editor')
  await click('[title^="Undo ("]')
  await wait(contents + '.value.includes("Hello")')
  await unchanged('Hello')
  await click('[title^="Redo ("]')
  await wait(contents + '.value.includes("Bonjour")')
  await click('[title="Close find"]')
  await unchanged('Bonjour')
  await run('{const e=' + contents + ';e.focus();e.setSelectionRange(0,0)}')
  await click('[title^="Insert a snippet"]')
  await wait(has('Greeting'))
  await click('.editChoices button')
  await wait(contents + '.value.includes("hello studio")')
  await click('[title^="Undo ("]')
  await wait('!' + contents + '.value.includes("hello studio")')
  await unchanged('Bonjour')
  // Accept into the unsaved buffer only. No context from outside the selection is sent.
  await run(
    '{ const e=' +
      contents +
      '; const i=e.value.indexOf("Bonjour"); e.focus(); e.setSelectionRange(i,i+7) }'
  )
  await click('.assistTrigger')
  await set('Use a friendly greeting', '[aria-label="Inline instruction"]')
  replies.push('Bienvenue')
  await press('Request suggestion')
  await wait(el('[aria-label="Proposed code"]') + '?.textContent==="Bienvenue"')
  assert.deepEqual(JSON.parse(prompts.at(-1).at(-1).content), {
    language: 'js',
    instruction: 'Use a friendly greeting',
    selected: 'Bonjour',
  })
  await screenshot('inline-assist')
  await press('Accept')
  await wait(contents + '.value.includes("Bienvenue")')
  await unchanged('Bienvenue')
  assert.equal(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), sourceText('Hello'))
  await click('[title^="Undo ("]')
  await wait(contents + '.value.includes("Bonjour")')
  await unchanged('Bonjour')
  await click('.fileEdit button.primary')
  await wait('!' + el('.fileEdit'))
  assert.equal(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), sourceText('Bonjour'))
  await click('[title="File history"]')
  await wait(el('.explorerHistory .entry'))
  await close()
  await click('[title="Git blame"]')
  await wait(el('.explorerLine'))
  await close()
  await click('[title="New file"]')
  await set('draft.oks', '.explorerAction input')
  await click('.explorerAction button.primary')
  await wait('!' + el('.explorerAction'))
  assert.ok(fs.existsSync(path.join(root, 'draft.oks')))
  await wait(el('.previewHead b') + '?.title==="draft.oks"')
  await click('[title="Edit in Studio"]')
  await wait(has('Studio Demo'))
  await click('[title^="Insert a snippet"]')
  await wait(has('Welcome'))
  await click('.editChoices button')
  await wait(contents + '.value==="salute world"')
  await click('[title^="Toggle line comment"]')
  await wait(contents + '.value==="-- salute world"')
  await close()
  await press('Discard edits')
  assert.equal(fs.readFileSync(path.join(root, 'draft.oks'), 'utf8'), '')
  console.log('Passed user-defined VS Code languages, scoped snippets and comments.')
  await click('[title="Close panel"]')
  console.log(
    'Passed Changes to symbol navigation, editor replacements, undo, redo, snippet insertion and explorer history.'
  )
  await command('review-notes')
  await click('[aria-label="Comment on line 2"]')
  await set('Check the translation', '[aria-label="Review comment"]')
  await press('Save note')
  await wait(el('.rnThreads article'))
  await screenshot('review-notes')
  if (await run(button('Select open') + ' != null')) await press('Select open')
  await click('.rnFooter .primary')
  await draftHas('Check the translation')
  await command('tests')
  await click('.ptResult [title^="Run node"]')
  await press('1 problem', '.projectTools')
  await wait(has('demo diagnostic'))
  await wait(el('[title="Add diagnostic to draft"]'))
  await screenshot('test-problems')
  await click('[title="Add diagnostic to draft"]')
  await draftHas('demo diagnostic')
  await command('replace')
  await set('Bonjour', '[aria-label="Find text"]')
  await set('Hola', '[aria-label="Replace with"]')
  await press('Preview')
  await click('.replaceSelection input')
  await screenshot('project-replace')
  await press('Review changes')
  await wait(has('Updated 1 file.'))
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /Hola/)
  await press('Undo batch · 1 file')
  await wait(has('Restored 1 file.'))
  assert.equal(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), sourceText('Bonjour'))
  await close()
  const beforeBuild = await studio('library')
  await command('tasks')
  await press('Check greeting', '.taskBoard')
  await press('Review run')
  await click('.taskReview input[type=checkbox]')
  await screenshot('worktree-task')
  replies.push(
    { studio: 'create', path: 'task-result.txt', content: 'Isolated change' },
    'Build task is ready.'
  )
  await press('Review worktree')
  await wait(has('Allow once'))
  const afterBuild = await studio('library')
  const build = afterBuild.projects.find((p) => p.id === afterBuild.current)
  assert.notEqual(build.id, beforeBuild.current)
  assert.equal(path.dirname(build.root), path.join(dir, 'Worktrees'))
  assert.equal(fs.existsSync(path.join(build.root, 'task-result.txt')), false)
  await click('.approval .primary')
  await wait(has('Build task is ready.'))
  // The final text can stream in before the completed turn is saved for task review.
  await wait(el('.composer [aria-label="Send message"]'))
  assert.equal(fs.readFileSync(path.join(build.root, 'task-result.txt'), 'utf8'), 'Isolated change')
  assert.equal(fs.existsSync(path.join(root, 'task-result.txt')), false)
  assert.equal(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), sourceText('Bonjour'))
  assert.equal(fs.readFileSync(path.join(build.root, 'main.js'), 'utf8'), sourceText('Hello'))
  const board = await studio('taskBoard', beforeBuild.current, 'list')
  const reviewed = board.tasks.find((task) => task.title === 'Check greeting')
  assert.equal(reviewed.status, 'review')
  assert.equal(reviewed.runs[0].project, build.id)
  console.log(
    'Passed approved Build task worktree, individual edit review, original project preservation and result tracking.'
  )
  assert.equal(replies.length, 0)
  console.log('Passed source-linked local review, approved failing test, diagnostics and fix draft.')
  await command('chat')
  await wait(has('No folder · Open folder'))
  await command('compare')
  await wait(el('[aria-label="Comparison prompt"]'))
  assert.equal(
    await run('document.querySelectorAll("[aria-label=\\"Comparison workspace\\"] option").length'),
    1
  )
  await set('Compare two answers', '[aria-label="Comparison prompt"]')
  await click('.compareChoices button[aria-pressed=false]')
  replies.push('First fixture answer.', 'Second fixture answer.')
  await click('.modal .footer button.primary')
  await wait(el('aside.companion'))
  await wait(has('First fixture answer.'))
  await wait(has('Second fixture answer.'))
  const lanes = (await studio('library')).chats.filter((c) => c.comparison)
  assert.equal(lanes.length, 2)
  assert.ok(lanes.every((c) => c.project === group.id && c.comparison.branch === 'No folder'))
  assert.ok(prompts.slice(-2).every((msgs) => msgs[0].content.includes('no project folder')))
  await screenshot('chat-compare')
  console.log('Passed a two-model comparison without a folder or a worktree.')
}
