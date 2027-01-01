// Run with Electron and an isolated profile. No network, Keychain or browser access.
const { app, shell, dialog, nativeTheme } = require('./fixtures/electron.cjs')
const { setTimeout: delay } = require('node:timers/promises')
const hover = require('./fixtures/hover.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const root = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const { SessionStore } = require(root + '/main/account-sync.cjs')
const { Vault } = require(root + '/main/openkey.cjs')
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-market-'))
process.env.STUDIO_DATA_DIR = data
process.env.HOME = data
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
const project = path.join(data, 'Demo')
fs.mkdirSync(project)
process.argv.push('--project=' + project)
const links = []
const signInScopes = []
shell.openExternal = async (url) => {
  if (url.startsWith('https://openkey.site/studio-login#')) {
    const params = new URLSearchParams(new URL(url).hash.slice(1))
    signInScopes.push(params.get('workspace'))
    assert.equal(params.get(lockedSession ? 'switch' : 'wallet'), '1')
    const grant = lockedSession ? 's' : 'g'
    app.emit(
      'open-url',
      { preventDefault() {} },
      'openkey-studio://signin#state=' + params.get('state') + '&grant=' + grant.repeat(130)
    )
    return
  }
  links.push(url)
}
dialog.showErrorBox = (title, message) => {
  throw Error(title + ' ' + message)
}
require(root + '/main/library.cjs').gh = async () => 'fixture'
let signedIn = true
let tier = 'lite'
let access = false
let lockedSession = false
SessionStore.prototype.exists = () => signedIn
SessionStore.prototype.clear = () => {
  signedIn = false
}
let approved = false,
  prompts = 0
dialog.showMessageBox = async (_win, opts) => {
  if (opts.message.startsWith('Buy ')) {
    prompts++
    assert.match(opts.message, /Buy \$20.00 of credit for google\/gemini-2.5-pro/)
    assert.match(opts.detail, /\$64.25 to \$44.25/)
    assert.equal(opts.defaultId, 0)
    return { response: approved ? 1 : 0 }
  }
  return { response: opts.message === 'Sign out of OpenKey?' ? 1 : 0 }
}
let token = 'oks1.' + 'x'.repeat(144)
SessionStore.prototype.read = () => {
  if (lockedSession) throw Error('Keychain unavailable')
  return token
}
SessionStore.prototype.save = (value) => {
  token = value
  lockedSession = false
}
const ids = [
  ['gpt-6.3-astra', 'GPT 6.3 Astra', 'OpenAI'],
  ['claude-sonnet-4', 'Claude Sonnet 4', 'Anthropic'],
  ['google/gemini-2.5-pro', 'Gemini 2.5 Pro', 'Google'],
  ['deepseek-r1', 'DeepSeek R1', 'DeepSeek'],
  ['qwen-3-abliterated', 'Qwen 3 Abliterated', 'Alibaba'],
]
const list = Vault.prototype.list
Vault.prototype.list = function () {
  return signedIn
    ? [
        ...ids.slice(0, 2).map(([model], i) => ({ id: 'key-' + i, model, label: 'Prepaid' })),
        ...list.call(this),
      ]
    : []
}
Vault.prototype.purchase = (purchase, key, model) => ({
  purchase,
  id: 'key-new',
  model,
  secret: 'fixture',
  label: 'New key',
})
const models = ids.map(([id, name, brand]) => ({
  id,
  name,
  brand,
  status: 'Listed',
  type: 'Text',
  input: 4,
  output: 12,
  context: 128000,
}))
// Exercise both a full specification and models with undisclosed parameters.
Object.assign(models[4], {
  parameters: 32_000_000_000,
  activeParameters: 3_000_000_000,
  maxInput: 120_000,
  maxOutput: 8192,
  extendedOutput: 16384,
  inputs: ['text', 'image'],
  outputs: ['text'],
  options: ['temperature', 'top_p'],
})
const checkedAt = new Date().toISOString()
const quotes = Object.fromEntries(
  models.map(({ id }, i) => [
    id,
    {
      unit: 'per_1m_tokens',
      input: 0.2 + i * 0.1,
      output: 1 + i,
      cached: 0.01,
      quotedAt: checkedAt,
    },
  ])
)
const metrics = Object.fromEntries(
  models.map(({ id }, i) => [
    id,
    {
      lastSampleAt: checkedAt,
      calls24h: 4220 - i * 416,
      tokensPerSecond: 120 + i * 5,
      success24h: 96 + i,
      latencyMs: 720 + i * 28,
      routes: 1,
    },
  ])
)
let walletCents = 3425
const api = 'https://openkey.site/api/openkey/'
const calls = []
const discovery = []
const orders = []
const key = 'ok_live_p1.' + 'k'.repeat(80)
let checkoutId
global.fetch = async (url, options) => {
  calls.push(url)
  if (url === api + 'workspace/hello') {
    discovery.push(options)
    return Response.json({ capabilities: [] })
  }
  if (url === api + 'studio/purchase') {
    const order = JSON.parse(options.body)
    assert.ok(approved)
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, 'Bearer ' + token)
    assert.equal(order.amountCents, 2000)
    assert.equal(order.modelId, ids[2][0])
    assert.equal(order.acceptedTermsVersion, '2026-12-27-v23')
    assert.equal(order.mode, undefined)
    orders.push(order)
    walletCents -= order.amountCents
    checkoutId = 'reload:' + order.requestId
    return Response.json({ checkoutId })
  }
  if (url === api + 'studio/delivery') {
    assert.deepEqual(JSON.parse(options.body), { checkoutId })
    return Response.json({ state: 'ready', key })
  }
  assert.equal(options.method || 'GET', 'GET')
  if (url === api + 'studio/models')
    return Response.json({
      walletCents,
      canPurchase: options.headers.Authorization.endsWith('g'.repeat(130)),
      policyVersion: '2026-12-27-v23',
      autoReload: {
        activePlan: {
          id: tier,
          status: 'active',
          billingInterval: 'year',
          renewalAt: new Date(Date.now() + 86400000 * 30).toISOString(),
          monthlyCreditCents: 1500,
        },
      },
      payments: checkoutId
        ? [
            {
              checkout_id: checkoutId,
              livemode: true,
              amount_micros: 20000000,
              refunded_micros: 0,
              model_id: ids[2][0],
            },
          ]
        : [],
      proxyKeys: checkoutId
        ? [
            {
              checkout_id: checkoutId,
              state: 'active',
              delivery_state: 'ready',
              key_prefix: key.slice(0, 19),
            },
          ]
        : [],
      hasMaxAccess: access,
    })
  assert.equal(options.headers.Authorization, undefined)
  if (url === api + 'prices?view=browse') return Response.json({ models, quotes, metrics, checkedAt })
  if (url.startsWith(api + 'model-stats?model=')) {
    const id = new URL(url).searchParams.get('model')
    return Response.json({
      model: id,
      quote: quotes[id],
      routeMetrics: metrics[id],
      priceHistory: [],
      listings: [
        { provider: 'Supplier 123', route: 'Route A', quoted: true, quote: quotes[id], ...metrics[id] },
      ],
    })
  }
  throw Error('Unexpected network request')
}
const errors = []
const ready = Promise.withResolvers()
app.once('browser-window-created', (_e, win) => {
  win.show = win.showInactive = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message)
  })
  win.webContents.once('did-finish-load', () => ready.resolve(win))
})
app.once('quit', () => fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 }))
const timer = setTimeout(() => app.exit(1), 45000)
async function run() {
  const win = await ready.promise
  nativeTheme.themeSource = 'light'
  win.setSize(1350, 920)
  const evaluate = (code) => win.webContents.executeJavaScript(code)
  const wait = async (code) => {
    for (let i = 0; i < 120; i++) {
      if (await evaluate(code)) return
      await delay(50)
    }
    throw Error(
      'Timed out on ' + code + '\n' + (await evaluate('document.body.innerText')) + '\n' + errors.join('\n')
    )
  }
  const click = async (selector) => {
    const el = 'document.querySelector(' + JSON.stringify(selector) + ')'
    await wait('!!' + el)
    await evaluate(el + '.click()')
  }
  const checkCategories = async (size) => {
    const active = '.mk-categories button[aria-current]'
    const other = '.mk-categories button:not([aria-current])'
    const fill = () =>
      evaluate("getComputedStyle(document.querySelector('.mk-categories button:hover')).backgroundColor")
    await hover(win, active, size + 'Selected')
    assert.equal(await fill(), 'rgba(0, 0, 0, 0)')
    await hover(win, other, size + 'Hover')
    assert.notEqual(await fill(), 'rgba(0, 0, 0, 0)')
    assert.ok(
      await evaluate(`(() => {
      const nav = document.querySelector('.mk-categories')
      return nav.scrollWidth <= nav.clientWidth && [...nav.children].every(button => {
        const css = getComputedStyle(button)
        return button.scrollWidth <= button.clientWidth &&
          parseFloat(css.paddingLeft) >= 8 && parseFloat(css.paddingRight) >= 8
      })
    })()`)
    )
  }
  const checkSummaries = async () => {
    const summaries = await evaluate(`Array.from(
      document.querySelectorAll('.mk-market tbody tr, .mk-slide, .mk-leader'), row => {
        const line = row.querySelector('.mk-spec-line')
        const button = row.querySelector('.mk-name, .mk-explore')
        if (button && button.getAttribute('aria-describedby') !== line?.id) return ''
        return line?.offsetHeight && line.scrollWidth <= line.clientWidth + 1 ? line.innerText : ''
      })`)
    assert.ok(summaries.length > models.length)
    for (const summary of summaries) assert.match(summary, /128K context/)
  }
  const specValues = () =>
    evaluate(`Object.fromEntries(Array.from(document.querySelectorAll('.model-details .mk-specs > div'),
      row => [row.querySelector('dt').textContent, row.querySelector('dd').textContent]))`)
  const shot = async (name) => {
    if (!process.env.STUDIO_SHOTS) return
    await delay(800)
    fs.writeFileSync(
      path.join(process.env.STUDIO_SHOTS, name + '.png'),
      (await win.webContents.capturePage()).resize({ width: Math.min(win.getSize()[0], 1200) }).toPNG()
    )
  }
  await wait("window.studio.call('accountStatus').then(a => a.profile?.membership?.id === 'lite')")
  tier = 'ultra'
  access = undefined // Older responses with a verified plan omit the access flag.
  const market =
    '[...document.querySelectorAll(".side nav button")].find(b => b.innerText.trim() === "Marketplace")'
  assert.equal(await evaluate(market + '.previousElementSibling.innerText'), 'Plugins')
  await evaluate(market + '.click()')
  await wait('document.querySelector(".marketHeader .planLabel")?.innerText.includes("Ultra membership")')
  await wait('!!document.querySelector(\'.side nav button.chosen[aria-current="page"]\')')
  const restrictedBuy = '[aria-label="Buy Qwen 3"]'
  await wait(`!!document.querySelector('${restrictedBuy}:enabled')`)
  assert.doesNotMatch(await evaluate('document.querySelector(".studioMarket").innerText'), /Pro or higher/)
  await shot('Ultra')
  await checkCategories('Wide')
  await click('.mk-categories button:nth-child(2)')
  await checkCategories('AllModels')
  assert.equal(await evaluate('!!document.querySelector(".mk-locked-models")'), false)
  await click('[aria-label="More info about Qwen 3"]')
  await wait(`!!document.querySelector('dialog ${restrictedBuy}:enabled')`)
  await click('dialog ' + restrictedBuy)
  await wait('document.querySelector(".walletPurchase")?.innerText.includes("Connect wallet")')
  await click('[aria-label="Close purchase"]')
  await click('[aria-label="Close model details"]')
  access = false
  await evaluate("window.studio.call('refreshAccount')")
  await wait('!!document.querySelector(".mk-actions button[aria-label$=unverified]:disabled")')
  assert.equal(await evaluate('!!document.querySelector(".mk-locked-models")'), false)
  lockedSession = true
  await evaluate("window.studio.call('refreshAccount').catch(() => {})")
  await wait('document.querySelector(".marketHeader")?.innerText.includes("Reconnect OpenKey")')
  assert.equal(await evaluate('!!document.querySelector(".planLabel, .mk-locked-models")'), false)
  tier = 'max'
  access = true
  await click('.marketHeader button:last-child')
  await wait('document.querySelector(".marketHeader .planLabel")?.innerText.includes("Max membership")')
  await wait('document.querySelector(".modal")?.innerText.includes("No available models")')
  await click('.modal .footer button')
  await wait(`!!document.querySelector('${restrictedBuy}:enabled')`)
  assert.equal(lockedSession, false)
  tier = 'lite'
  access = false
  await evaluate("window.studio.call('refreshAccount')")
  await wait('!!document.querySelector(".mk-locked-models")')
  await click('[title="Back"]')
  await wait('!!document.querySelector(".modelLabel")')
  await click('.bottomnav button')
  await wait('document.body.innerText.includes("$34.25")')
  assert.match(await evaluate('document.querySelector(".accountProfile").innerText'), /Lite membership/)
  await shot('Profile')
  await click('.accountProfile .button')
  assert.deepEqual(links, ['https://openkey.site/wallet/fund'])
  walletCents = 6425
  await evaluate("window.dispatchEvent(new Event('focus'))")
  await wait('document.body.innerText.includes("$64.25")')
  await click('.accountHeading .button')
  await wait('document.querySelectorAll(".mk-market tbody tr").length===5')
  await checkSummaries()
  await shot('Marketplace')
  const carousel = 'document.querySelector(\'[aria-label="Featured models"]\')'
  const height = await evaluate(carousel + '.offsetHeight')
  for (let index = 0; index < 5; index++) {
    const label = await evaluate(carousel + '.innerText')
    assert.doesNotMatch(label, /Trending|Best value/i)
    assert.equal(await evaluate(carousel + '.offsetHeight'), height)
    assert.match(label, /128K context/)
    if (label.includes('Qwen')) {
      assert.match(label, /Locked · Pro or higher/)
      assert.match(label, /32B params/)
    } else assert.equal(await evaluate(carousel + '.querySelector(".mk-trend-meta") === null'), true)
    await click('[aria-label="Next featured model"]')
  }
  assert.match(await evaluate('document.querySelector(".mk-catalog").innerText'), /Best value/)
  await evaluate('document.querySelector(".mk-catalog").scrollIntoView()')
  await shot('Models')
  const sortModels = async (name)=>{
    await click('button[aria-label="Sort models"]')
    await wait('!!document.querySelector(\'[role=listbox][aria-label="Sort models"]\')')
    await evaluate('[...document.querySelectorAll(\'[role=listbox][aria-label="Sort models"] [role=option]\')].find(o=>o.innerText.trim()==='+JSON.stringify(name)+').click()')
  }
  await sortModels('Most parameters')
  await wait('document.querySelector(".mk-market tbody tr .mk-spec-line").innerText.includes("671B")')
  assert.match(await evaluate('document.querySelectorAll(".mk-market tbody tr .mk-spec-line")[1].innerText'),/32B/)
  await sortModels('Largest output limit')
  await wait('document.querySelector(".mk-market tbody tr .mk-spec-line").innerText.includes("128K output")')
  await sortModels('Featured')
  await click('button[aria-label="Filters"]')
  const setLimit=async (name,value)=>{
    await evaluate(`(() => {
      const field=document.querySelector('input[aria-label="'+${JSON.stringify(name)}+'"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)})
      field.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
  }
  await setLimit('Min parameters','30')
  await wait('document.querySelectorAll(".mk-market tbody tr").length===2')
  assert.match(await evaluate('document.querySelector(".mk-market tbody").innerText'),/32B params/)
  await setLimit('Min output limit','9000')
  await wait('!document.querySelector(".mk-market tbody tr")')
  await setLimit('Min output limit','')
  await setLimit('Min parameters','')
  await click('button[aria-label="Filters"]')
  await wait('document.querySelectorAll(".mk-market tbody tr").length===5')
  await evaluate(`(() => {
    const field=document.querySelector('[aria-label="Search marketplace"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'Gemini')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  await wait('document.querySelectorAll(".mk-market tbody tr").length===1')
  await click('[aria-label="Clear search"]')
  await click('.mk-categories button:nth-child(2)')
  await wait('!!document.querySelector(".mk-locked-models")')
  assert.doesNotMatch(await evaluate('document.querySelector(".mk-table").innerText'), /Claude/)
  assert.match(
    await evaluate('document.querySelector(".mk-catalog .mk-spec-line").innerText'),
    /32B params · 128K context · [\d.]+K output/
  )
  await click('.mk-catalog .mk-name')
  await wait('!!document.querySelector(".model-details .mk-specs")')
  const specs = await specValues()
  assert.equal(specs.Parameters, '32B total · 3B active')
  assert.equal(specs['Context window'], '128,000 tokens')
  assert.equal(specs['Max input'], '120,000 tokens')
  assert.equal(specs['Max output'], '8,192 tokens')
  assert.match(specs['Extended output'], /16,384 tokens/)
  assert.equal(specs.Input, 'Text, Image')
  assert.equal(specs.Output, 'Text')
  assert.equal(specs['Supported settings'], 'temperature, top_p')
  await shot('ModelSpecs')
  await click('[aria-label="Close model details"]')
  await click('.mk-categories button:first-child')
  await wait('document.querySelectorAll(".mk-market tbody tr").length===5')
  assert.equal(await evaluate('document.querySelectorAll(".mk-max-access:disabled").length'), 1)
  assert.doesNotMatch(
    await evaluate('document.querySelector(".studioMarket").innerText'),
    /Checkout|Stripe/
  )
  await click('[aria-label="More info about Gemini 2.5 Pro"]')
  await wait('document.querySelector("dialog")?.innerText.includes("Supplier 123")')
  const partial = await specValues()
  assert.equal(partial.Parameters, 'Not reported')
  assert.equal(partial['Context window'], '128,000 tokens')
  await shot('Details')
  await click('.mk-detail-tabs button:nth-child(2)')
  await wait('document.querySelector(".mk-routes")?.innerText.includes("Route A")')
  assert.deepEqual(await specValues(), partial)
  await shot('Routes')
  await click('dialog .detail-actions .primary')
  await wait('document.querySelector(".walletPurchase")?.innerText.includes("Connect wallet")')
  await click('.walletPurchase .primary')
  await wait('document.querySelector(".walletPurchase")?.innerText.includes("$44.25")')
  assert.equal(orders.length, 0)
  await click('.walletPurchase .primary')
  await wait('!!document.querySelector("#walletAmount")')
  assert.equal(prompts, 1)
  assert.equal(orders.length, 0)
  await click('[aria-label="Close purchase"]')
  await click('[aria-label="Close model details"]')
  await click('[aria-label="Buy Gemini 2.5 Pro"]')
  await wait('!!document.querySelector("#walletAmount")')
  assert.match(
    await evaluate('document.querySelector(".walletPurchase .mk-spec-line").innerText'),
    /128K context/
  )
  await shot('Purchase')
  const enterAmount = (value) =>
    evaluate(`(() => {
    const field=document.querySelector('#walletAmount')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)})
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  await enterAmount('70.00')
  await wait('!!document.querySelector(".walletPurchase .primary:disabled")')
  await click('.walletPurchase p[role=status] .link')
  assert.equal(links.at(-1), 'https://openkey.site/wallet/fund')
  await enterAmount('0.25')
  await wait('document.querySelector(".walletPurchase").innerText.includes("minimum")')
  await click('.walletPresets button:nth-child(3)')
  await wait('!!document.querySelector(".walletPurchase .primary:enabled")')
  approved = true
  await click('.walletPurchase .primary')
  await wait('document.querySelector(".walletPurchase")?.innerText.includes("Your key is ready")')
  assert.equal(orders.length, 1)
  assert.equal(prompts, 2)
  await shot('Purchased')
  await click('.walletPurchase .primary')
  await wait('document.querySelector(".modelLabel")?.dataset.value==="key-new"')
  await evaluate(market + '.click()')
  await wait('!!document.querySelector(\'[aria-label="Use Gemini 2.5 Pro in chat"]\')')
  await click('[aria-label="Grid view"]')
  await wait('!!document.querySelector(".mk-grid")')
  await checkSummaries()
  await click('[aria-label="Favorite Claude Sonnet 4"]')
  await click('[aria-label="Favorites only"]')
  await wait('document.querySelectorAll(".mk-grid tr").length===2')
  await click('[aria-label="Favorites only"]')
  await click('[aria-label="List view"]')
  win.setSize(880, 780)
  nativeTheme.themeSource = 'dark'
  await delay(160)
  await evaluate('document.querySelector(".studioMarket").scrollTop=0')
  await shot('Compact')
  await checkCategories('Compact')
  win.setSize(768, 780)
  await wait('innerWidth === 768')
  await evaluate('document.querySelector(".side").style.flexBasis = "48%"')
  await checkCategories('Narrow')
  win.setSize(520, 680)
  await wait('innerWidth === 520 && !document.querySelector(".side")')
  await checkCategories('Minimum')
  win.setSize(880, 780)
  await wait('innerWidth === 880 && !!document.querySelector(".side")')
  await evaluate('document.querySelector(".mk-catalog").scrollIntoView()')
  await checkSummaries()
  await shot('CompactModels')
  assert.ok(
    await evaluate(
      'document.querySelector(".studioMarket").scrollWidth <= document.querySelector(".studioMarket").clientWidth'
    )
  )
  await click('[aria-label="Use Claude Sonnet 4 in chat"]')
  await wait('document.querySelector(".modelLabel")?.dataset.value==="key-1"')
  await evaluate(market + '.click()')
  await wait('document.querySelectorAll(".mk-market tbody tr").length===5')
  await click('[title="Back"]')
  await wait('!!document.querySelector(".modelLabel")')
  await click('.bottomnav button')
  await wait('document.body.innerText.includes("$44.25")')
  walletCents = 0
  await evaluate("window.dispatchEvent(new Event('focus'))")
  await wait('document.body.innerText.includes("$0.00")')
  await click('.accountHeading .button')
  await click('[aria-label="Buy DeepSeek R1"]')
  await wait('document.querySelector(".walletPurchase")?.innerText.includes("Top up on web")')
  assert.equal(await evaluate('!!document.querySelector("#walletAmount")'), false)
  await shot('EmptyWallet')
  await click('[aria-label="Close purchase"]')
  await click('[title="Back"]')
  await wait('!!document.querySelector(".accountProfile")')
  await click('[title="Sign out"]')
  await wait('document.querySelector(".syncRow .openKeySignIn")?.innerText.includes("Sign in with OpenKey")')
  assert.equal(await evaluate('!!document.querySelector(".accountProfile")'), false)
  assert.equal(await evaluate('!!document.querySelector(".accountConnections[aria-label=Accounts]")'), true)
  assert.doesNotMatch(await evaluate('document.body.innerText'), /Lite membership|\$64\.25/)
  await click('.accountHeading .button')
  await wait('document.querySelectorAll(".mk-market tbody tr").length===5')
  assert.equal(await evaluate('document.querySelectorAll(".mk-actions [aria-label^=Use]").length'), 0)
  // Discovering account sync is an anonymous GET, including while signed in.
  // Check the requests outside the handler so a fallback cannot hide a failure.
  // New sign-ins request workspace access even without a discovery round trip.
  assert.ok(signInScopes.length > 0)
  assert.ok(signInScopes.every(scope => scope === '1'))
  for (const options of discovery) {
    assert.equal(options.method ?? 'GET', 'GET')
    assert.equal(options.body, undefined)
    assert.equal(new Headers(options.headers).has('Authorization'), false)
    assert.equal(options.redirect, 'error')
  }
  assert.ok(
    calls.every(
      (url) =>
        url === api + 'workspace/hello' ||
        url === api + 'studio/models' ||
        url === api + 'studio/purchase' ||
        url === api + 'studio/delivery' ||
        url === api + 'prices?view=browse' ||
        url.startsWith(api + 'model-stats?model=')
    )
  )
  assert.deepEqual(errors, [])
  console.log(
    'Profile, model specs, marketplace, wallet authorization, purchase, delivery, chat and top-up passed'
  )
}
require(root + '/main/index.cjs')
run().then(
  () => {
    clearTimeout(timer)
    app.exit(0)
  },
  (e) => {
    console.error(e)
    app.exit(1)
  }
)
