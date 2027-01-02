const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const buildSync = (options) => require('esbuild').buildSync({ tsconfig: 'tsconfig.json', ...options })
const { Resvg } = require('@resvg/resvg-js')
fs.mkdirSync('build', { recursive: true })
fs.copyFileSync('src/index.html', 'build/index.html')
const dots = require('../src/logo/motion.mjs')
  .resting.map((d) => `<circle cx="${d.x}" cy="${d.y}" r="${d.r}" opacity="${d.opacity}"/>`)
  .join('')
fs.writeFileSync(
  'build/agents-mark.svg',
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-312 -312 624 624">${dots}</svg>`
)
// Client code can select only a bundled filename from this index. Do not load
// arbitrary logo URLs, contact analytics hosts or include plugin assets in HTML.
fs.mkdirSync('build/connectors', { recursive: true })
fs.writeFileSync('build/phone-art.json', JSON.stringify(require('./phone-art.cjs').phoneArt()))
for (const file of new Set([
  ...Object.values(require('../assets/connector-art.json')).map((row) => row.file),
  ...Object.values(require('../assets/app-art.json')),
])) {
  if (!/^[a-z0-9-]+\.(svg|png)$/.test(file)) throw Error('Invalid connector asset name')
  fs.copyFileSync('assets/connectors/' + file, 'build/connectors/' + file)
}

fs.writeFileSync('build/icon.png', new Resvg(fs.readFileSync('assets/icon.svg')).render().asPng())
for (const [suffix, width] of [
  ['', 18],
  ['@2x', 36],
])
  fs.writeFileSync(
    'build/trayTemplate' + suffix + '.png',
    new Resvg(fs.readFileSync('assets/mark.svg'), { fitTo: { mode: 'width', value: width } }).render().asPng()
  )
buildSync({
  entryPoints: ['src/app.jsx'],
  loader: { '.svg': 'dataurl', '.png': 'dataurl' },
  bundle: true,
  outfile: 'build/app.js',
  minify: true,
  jsx: 'automatic',
  target: 'chrome130',
  define: { 'process.env.NODE_ENV': '"production"' },
})
// Keep the packaged app self-contained without shipping node_modules.
buildSync({
  entryPoints: ['main/ai-sdk.mjs'],
  platform: 'node',
  target: 'node22',
  bundle: true,
  outfile: 'build/ai-sdk.cjs',
  minify: true,
})
buildSync({
  entryPoints: [require.resolve('puppeteer-core')],
  platform: 'node',
  target: 'node22',
  bundle: true,
  outfile: 'build/chrome.cjs',
  minify: true,
})
buildSync({
  entryPoints: ['main/mcp-sdk.cjs'],
  platform: 'node',
  target: 'node22',
  bundle: true,
  outfile: 'build/mcp.cjs',
  minify: true,
})
if (process.platform === 'darwin') {
  execFileSync(
    'xcrun',
    [
      'clang',
      '-O2',
      '-bundle',
      '-undefined',
      'dynamic_lookup',
      '-framework',
      'Security',
      '-framework',
      'CoreFoundation',
      '-I',
      require('node-api-headers').include_dir,
      '-Wno-deprecated-declarations',
      'native/Keychain.c',
      '-o',
      'build/keychain.node',
    ],
    { stdio: 'inherit' }
  )
  const source = 'native/Control.swift',
    binary = 'build/StudioControl'
  if (!fs.existsSync(binary) || fs.statSync(binary).mtimeMs < fs.statSync(source).mtimeMs)
    execFileSync('xcrun', ['swiftc', '-O', source, '-o', binary], { stdio: 'inherit' })
  const writing = 'build/StudioWriting'
  if (!fs.existsSync(writing) || fs.statSync(writing).mtimeMs < fs.statSync('native/Writing.swift').mtimeMs)
    execFileSync('xcrun', ['swiftc', '-O', '-parse-as-library', '-j', '2', 'native/Writing.swift', '-o', writing], {
      stdio: 'inherit',
    })
  const voice = 'build/StudioDictation'
  if (!fs.existsSync(voice) || fs.statSync(voice).mtimeMs < fs.statSync('native/Dictation.swift').mtimeMs)
    execFileSync('xcrun', ['swiftc', '-O', '-parse-as-library', 'native/Dictation.swift', '-o', voice], {
      stdio: 'inherit',
    })
}

// Retire the earlier ACP-only runtime. The engine is packaged next to the app archive.
for (const stale of ['build/acp.cjs', 'build/runtime/opencode', 'build/licenses/ACP.txt'])
  fs.rmSync(stale, { force: true })
buildSync({
  entryPoints: ['main/format.cjs'],
  platform: 'node',
  target: 'node22',
  bundle: true,
  outfile: 'build/format.cjs',
  minify: true,
})
fs.cpSync('licenses', 'build/licenses', { recursive: true })
const attribution = 'build/licenses/preemptive-prompter'
if (fs.existsSync('.prompter/prompter.js')) {
  fs.mkdirSync(attribution, { recursive: true })
  for (const file of ['LICENSE', 'NOTICE']) fs.copyFileSync('.prompter/' + file, attribution + '/' + file)
  fs.copyFileSync('.prompter/prompter.js', 'build/prompter.js')
} else {
  fs.rmSync(attribution, { recursive: true, force: true })
  fs.rmSync('build/prompter.js', { force: true })
}
if (process.platform === 'darwin') {
  const arch = 'darwin-' + process.arch
  const runtime = 'build/runtime'
  fs.cpSync('node_modules/node-pty/lib', runtime + '/lib', { recursive: true })
  const native = 'prebuilds/' + arch
  fs.cpSync('node_modules/node-pty/' + native, runtime + '/' + native, { recursive: true })
  fs.chmodSync(runtime + '/' + native + '/spawn-helper', 0o755)
}
buildSync({
  entryPoints: ['main/worker.cjs'],
  platform: 'node',
  target: 'node22',
  bundle: true,
  outfile: 'build/worker.cjs',
  minify: true,
})
fs.writeFileSync(
  'build/guide.md',
  ['README.md', 'IDE-FEATURES.md'].map((file) => fs.readFileSync(file, 'utf8')).join('\n\n')
)

buildSync({
  entryPoints: ['main/pattern.cjs', 'main/file-scan.cjs'],
  platform: 'node',
  target: 'node22',
  bundle: true,
  outdir: 'build',
  outExtension: { '.js': '.cjs' },
  minify: true,
})
