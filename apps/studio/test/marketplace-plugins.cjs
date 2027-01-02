// All fixture sources stay inside the isolated Electron test profile.
const assert = require('node:assert/strict')
const path = require('node:path')

// The unified library constructs the catalog as soon as Plugins first opens.
let fixture
function install() {
  const sha = 'b'.repeat(40)
  const listing = {
    name: 'studio-demo',
    plugins: [
      { name: 'public-example', displayName: 'Public example', source: './plugins/public-example' },
    ],
  }
  const base = 'https://api.github.com/repos/studio-test/sample'
  const raw = 'https://raw.githubusercontent.com/studio-test/sample/' + sha + '/'
  const documents = {
    '.claude-plugin/marketplace.json': JSON.stringify(listing),
    'plugins/public-example/.claude-plugin/plugin.json': JSON.stringify({
      name: 'Public example',
      hooks: 'ignored',
    }),
    'plugins/public-example/commands/demo.md': 'Use the approved public example.',
  }
  const traffic = []
  const previous = global.fetch
  global.fetch = async (url, opts) => {
    if (url === 'https://openkey.site/v1/chat/completions') return previous(url, opts)
    traffic.push(url)
    assert.equal(opts.credentials, 'omit')
    if (url === base + '/commits/HEAD') return new Response(sha)
    if (url === base + '/git/trees/' + sha + '?recursive=1')
      return Response.json({
        tree: Object.entries(documents).map(([path, text]) => ({
          path,
          mode: '100644',
          type: 'blob',
          size: Buffer.byteLength(text),
        })),
      })
    if (
      url === raw + '.agents/plugins/marketplace.json' ||
      url === raw + '.agents/plugins/api_marketplace.json'
    )
      return new Response(null, { status: 404 })
    if (url.startsWith(raw) && Object.hasOwn(documents, url.slice(raw.length)))
      return new Response(documents[url.slice(raw.length)])
    throw Error('Unexpected request')
  }
  fixture = { traffic, previous, base, raw, documents, sha }
}
module.exports = async ({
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
}) => {
  const { traffic, previous, base, raw, documents, sha } = fixture
  try {
    const baseline = (await studio('pluginPacks', 'list')).length
    const localApps = (await studio('connections')).rows
    const search = '.pluginControls input[placeholder="Search plugins"]'
    await wait(el('.pluginMarkets .marketRow'))
    await wait('document.querySelectorAll(".marketRows .marketRow").length > 12')
    assert.equal(await run('document.querySelectorAll(".pluginMarkets .filter input").length'), 1)
    assert.equal(
      await run(
        'document.querySelectorAll(".marketPaging, .marketPageEnd, [title=\\"Next page\\"]").length'
      ),
      0
    )
    assert.equal(await run('document.querySelectorAll(".page .tabs:not(.pluginViews), .marketHost, .marketHosts").length'), 0)
    await set('Web browser', search)
    await wait(el('.marketRow .pluginIdentity') + '?.title.startsWith("Web browser")')
    await click('.marketRow .pluginIdentity')
    await wait(has('Use tabs, links, forms'))
    await set('Studio Helper', search)
    await wait(el('.marketRow .packManage'))
    await set('Code review', search)
    await wait(el('.marketRow[data-instruction="review"]'))
    await set('Linear', search)
    await wait(el('.marketRow[data-provider="Linear"] .marketInspect'))
    assert.equal(await run('document.querySelectorAll(\'.marketRow[data-provider="Linear"]\').length'), 1)
    await set('', search)
    const publicList = await studio('pluginPacks', 'catalog')
    assert.ok(publicList.markets.length >= 10 && publicList.rows.length >= 2500)
    assert.equal(traffic.length, 0)
    await resize(true)
    await resize(false)
    await run('document.querySelector(".scroll.page").scrollTop=0')
    const assets = [...new Set(Object.values(require('../assets/connector-art.json')).map((x) => x.file))]
    const failed = await run(
      'Promise.all(' +
        JSON.stringify(assets) +
        '.map(async file=>{const img=new Image();img.src="./connectors/"+file;try{await img.decode();return img.naturalWidth>0?null:file}catch{return file}})).then(rows=>rows.filter(Boolean))'
    )
    assert.deepEqual(failed, [])
    await wait(el('.studioAppChoices [title="Connect GitHub"]'))
    await press('All apps', '.studioApps')
    await wait(el('[aria-label="Plugin status"] .chosen') + '?.textContent==="Apps"')
    // Installed controls and bundled instructions can fill the first rows.
    // Find the connector explicitly, then restore the initial grid checks.
    await set('Airtable', search)
    await wait(el('.marketRow[data-provider="Airtable"] img') + '?.naturalWidth > 0')
    await set('', search)
    await press('All', '.pluginViews')
    await wait(el('.studioApps'))
    await wait(el('.marketRow .pluginIdentity') + '?.title.startsWith("Web browser")')
    await run('document.querySelector(".scroll.page").scrollTop=0')
    await wait(
      'Array.from(document.querySelectorAll(".marketRows .marketRow")).every(r => {const image=r.querySelector(".pluginIdentity img");const calendar=r.querySelector(".pluginIdentity .lucide-calendar-days");if(r.dataset.plugin==="Apple Calendar")return calendar?.getBBox().width>0 && calendar.getBoundingClientRect().height>0;return !!r.querySelector(".pluginIdentity .connectorIcon[data-initial]") || (image?.complete && image.naturalWidth>0)})'
    )
    await screenshot('s2-plugins')
    await run('document.querySelector(\'.toast[role="alert"] button\')?.click()')
    await wait('!' + el('.toast[role="alert"]'))
    assert.ok(
      await run(
        'Array.from(document.querySelectorAll(".marketRow")).every(r => r.offsetHeight <= 68 && r.scrollWidth <= r.clientWidth + 1 && r.querySelectorAll(".quickAction").length === 1 && r.querySelector(".quickAction").getClientRects().length)'
      )
    )
    assert.doesNotMatch(
      await run('document.querySelector(".marketRows").innerText'),
      /Claude Code|Codex|claude-plugins-official/
    )
    await screenshot('plugin-catalog')
    await set('adobe', search)
    await wait(el('.marketRow .connectorIcon img') + '?.naturalWidth > 0')
    await set('Linear', search)
    await wait(el('.marketRow[data-provider="Linear"] img') + '?.naturalWidth > 0')
    const grouped = publicList.rows.find(
      (row) => row.variants?.length > 1 && row.variants.every((v) => !v.reason)
    )
    assert.ok(grouped)
    await set(grouped.name, search)
    const variants = '.marketRow[data-plugin="' + grouped.name + '"] .variantChoice select'
    await wait(el(variants) + '?.options.length===' + grouped.variants.length)
    await click('.marketRow[data-plugin="' + grouped.name + '"] .pluginIdentity')
    await wait(el(variants) + '?.getClientRects().length')
    const other = grouped.variants.find((v) => v.id !== grouped.id)
    await set(other.id, variants)
    await wait(el('.variantChoice select') + '?.value===' + JSON.stringify(other.id))
    await set('google', search)
    await wait(el('.marketRow[data-provider="Google Drive"] img') + '?.naturalWidth > 0')
    await screenshot('plugin-catalog-connectors')
    await set('outlook', search)
    await wait(el('.marketRow[data-plugin="outlook-email"] img') + '?.naturalWidth > 0')
    await set('', search)
    await wait(el('.studioAppChoices [title="Connect GitHub"]'))
    await press('All apps', '.studioApps')
    await wait(el('[aria-label="Plugin status"] .chosen') + '?.textContent==="Apps"')
    await wait(el('.marketRow[data-provider="Airtable"] img') + '?.naturalWidth > 0')
    await press('All', '.pluginViews')
    await wait(el('.studioApps'))
    await wait(el('.marketRow .pluginIdentity') + '?.title.startsWith("Web browser")')
    console.log(
      'Passed renderer decoding for ' +
        assets.length +
        ' bundled connector images plus the existing app logos.'
    )
    await run('document.querySelector(".marketSentinel")?.scrollIntoView({ block: "end" })')
    await wait('document.querySelectorAll(".marketRows .marketRow").length > 60')
    assert.equal(await run('document.querySelectorAll(".marketPaging, .marketPageEnd").length'), 0)
    await set('commit-commands', search)
    await wait(el('.marketRow[data-plugin="commit-commands"]'))
    await set('xcode', search)
    await wait(el('.marketRow[data-plugin="xcode"] .marketUnavailable'))
    assert.equal(traffic.length, 0)
    await set('', search)
    await resize(true)
    await wait(el('.marketRow'))
    assert.ok(
      await run(
        'document.querySelector(".pageHead h1").scrollWidth <= document.querySelector(".pageHead h1").clientWidth+1'
      )
    )
    assert.ok(
      await run(
        'Array.from(document.querySelectorAll(".marketRow")).every(r => r.offsetHeight <= 68 && r.scrollWidth <= r.clientWidth+1)'
      )
    )
    await screenshot('plugin-catalog-small')
    assert.ok(
      await run(
        'document.querySelector(".pluginMarkets").scrollWidth <= document.querySelector(".pluginMarkets").clientWidth+1'
      )
    )
    await resize(false)
    await press('Sources', '.pluginMarkets')
    await set('studio-test/sample', '.marketSource [aria-label="GitHub repository"]')
    await press('Add source')
    await wait(el('.marketRow[data-plugin="public-example"]'))
    assert.equal(traffic.length, 4)
    await click('.marketRow[data-plugin="public-example"] .marketInspect')
    await wait(
      has('Use the approved public example.').replace(
        'document.body.innerText',
        'document.body.textContent'
      )
    )
    await click('.packContents summary')
    await screenshot('plugin-catalog-review')
    assert.equal((await studio('pluginPacks', 'list')).length, baseline)
    await press('Import plugin')
    await wait(has('Use in chat'))
    await close()
    await press('Sources', '.pluginMarkets')
    await click('[aria-label="Remove studio-test/sample"]')
    await wait('!' + el('[aria-label="Remove studio-test/sample"]'))
    await close()
    await set('Public example', search)
    await wait(el('.marketRow .packManage'))
    assert.equal(await run('document.querySelectorAll(".marketRow .packManage").length'), 1)
    await set('', search)
    const installed = (await studio('pluginPacks', 'list')).find(
      (p) => p.catalog?.repo === 'studio-test/sample'
    )
    assert.equal(installed.catalog.revision, sha)
    const selected = await studio('pluginPacks', 'installed', installed.id)
    assert.equal(
      (await studio('details', selected.instructions[0].id)).instructions,
      documents['plugins/public-example/commands/demo.md']
    )
    assert.deepEqual(traffic, [
      base + '/commits/HEAD',
      raw + '.claude-plugin/marketplace.json',
      raw + '.agents/plugins/marketplace.json',
      raw + '.agents/plugins/api_marketplace.json',
      base + '/git/trees/' + sha + '?recursive=1',
      raw + 'plugins/public-example/.claude-plugin/plugin.json',
      raw + 'plugins/public-example/commands/demo.md',
    ])
    const folder = '.claude/plugins/marketplaces/studio-demo/'
    write(folder + '.claude-plugin/marketplace.json', {
      name: 'Local Studio marketplace',
      owner: { name: 'Fixture' },
      plugins: [
        {
          name: 'fixture-lsp',
          displayName: 'Fixture language',
          source: './lsp',
          strict: false,
          lspServers: {
            'typescript-lsp': {
              command: 'typescript-language-server',
              extensionToLanguage: { '.ts': 'typescript' },
            },
          },
        },
        { name: 'fixture-scope', source: './', strict: false, skills: ['./skills/pick-me'] },
      ],
    })
    write(folder + 'lsp/.claude-plugin/plugin.json', {
      name: 'fixture-lsp',
      interface: { displayName: 'Fixture language', logo: './assets/connector.svg' },
    })
    write(
      folder + 'lsp/assets/connector.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><circle cx="14" cy="14" r="12" fill="#345ae3"/></svg>'
    )
    write(folder + 'lsp/.lsp.json', {
      'typescript-lsp': {
        command: 'typescript-language-server',
        extensionToLanguage: { '.ts': 'typescript' },
      },
    })
    write(folder + 'skills/pick-me/SKILL.md', 'Use only this one.')
    write(folder + 'skills/else/SKILL.md', 'Ignore unlisted neighbors.')
    await press('Scan this Mac', '.pluginMarkets')
    await wait(el('[aria-label="Plugin status"] .chosen') + '?.textContent==="On this Mac"')
    await wait(el('.marketRow[data-plugin="fixture-lsp"]'))
    await set('fixture-', search)
    await wait('document.querySelectorAll(".marketRow").length===2')
    const localLogo = el('.marketRow[data-plugin="fixture-lsp"] img')
    await wait(localLogo + '?.naturalWidth === 28')
    assert.ok(await run(localLogo + '.src.startsWith("data:image/svg+xml;base64,")'))
    await click('.marketRow[data-plugin="fixture-lsp"] .marketInspect')
    await wait(el('.modal .connectorHeading img') + '?.naturalWidth === 28')
    await close()
    await press('Review all local (2)', '.pluginMarkets')
    await wait(has('2 selected · 0 skipped'))
    await click('.packReviewRow button')
    await wait(el('.batchPreview'))
    await press('Cancel')
    await wait('!' + el('.modal'))
    await press('Select', '.pluginMarkets')
    await press('Select all', '.pluginMarkets')
    await press('Review selected (2)', '.pluginMarkets')
    await wait(has('2 selected · 0 skipped'))
    await screenshot('plugin-catalog-batch')
    await press('Import selected')
    await wait('!' + el('.modal'))
    const library = await studio('pluginPacks', 'list')
    assert.equal(library.length, baseline + 3)
    assert.equal((await studio('pluginPacks', 'language-servers'))[0].command, 'typescript-language-server')
    assert.equal(library.find((p) => p.catalog?.name === 'fixture-scope').instructions, 1)
    assert.deepEqual((await studio('connections')).rows, localApps)
    await set('', search)
    choose(path.join(dir, folder))
    await press('Sources', '.pluginMarkets')
    await press('Choose local source')
    await wait('!' + el('.modal'))
    await wait(el('.marketRow[data-plugin="fixture-scope"]'))
    assert.equal(traffic.length, 7)
    console.log(
      'Passed unified plugin search, source selection, offline logos, source removal, local detection, LSP and batch import.'
    )
  } finally {
    global.fetch = previous
  }
}

module.exports.install = install
