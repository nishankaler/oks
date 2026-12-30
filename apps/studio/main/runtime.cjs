const { env } = require('./environment.cjs')
const { stripVTControlCharacters } = require('node:util')
const { localURL } = require('./control.cjs')

// Terminal text is untrusted. Offer only a loopback origin, never a query
// or login link. Only reviewed web actions opt in to opening a preview.
function serverOrigin(output) {
  const text = stripVTControlCharacters(output)
  const urls = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?=[/\s]|$)/gi)
  if (urls?.length) {
    try {
      return localURL(urls.at(-1)).origin
    } catch {}
  }
}

class Terminals {
  constructor(emit, built = () => {}) {
    this.emit = emit
    this.built = built
    this.tabs = new Map()
  }
  start(id, project, cols, rows, command, choice, watch, web = false) {
    if (this.tabs.has(id) || !/^term-[a-f0-9-]{36}$/.test(id)) throw Error('Invalid terminal.')
    if (this.tabs.size >= 12) throw Error('Close a terminal first.')
    if (watch && this.watcher(project.id)) throw Error('Close the existing automatic build first.')
    const shell = ['/bin/zsh', '/bin/bash', '/bin/sh'].includes(choice) ? choice : env.SHELL || '/bin/zsh'
    const tab = {
      id,
      project: project.id,
      root: project.root,
      command,
      shell,
      web,
      watch,
      cols: dimension(cols, 80),
      rows: dimension(rows, 24),
    }
    this.run(tab)
    this.tabs.set(id, tab)
  }
  run(tab) {
    // node-pty rewrites its own helper path from app.asar to app.asar.unpacked.
    // Require the JS through Electron's virtual path so that happens exactly once.
    if (process.platform !== 'darwin') throw Error('Studio’s terminal needs a Mac.')
    const pty = require('../build/runtime/lib/index.js')
    const { id, command, shell, cols, rows } = tab
    const proc = pty.spawn(command ? '/bin/zsh' : shell, command ? ['-lc', command] : ['-l'], {
      cwd: tab.root,
      name: 'xterm-256color',
      cols,
      rows,
      env: {
        ...env,
        // Supported dev servers should leave opening the page to Studio.
        ...(tab.web ? { BROWSER: 'none' } : {}),
        COLORTERM: 'truecolor',
        TERM_PROGRAM: 'OpenKey Studio',
      },
    })
    tab.proc = proc
    tab.exit = Promise.withResolvers()
    let tail = '',
      last
    proc.onData((data) => {
      const chunk = tail + data
      tail = chunk.slice(-256)
      const url = serverOrigin(chunk)
      const server = url !== last ? url : undefined
      if (url) last = url
      this.emit({ id, data, server })
    })
    proc.onExit(({ exitCode, signal }) => {
      clearTimeout(tab.killTimer)
      tab.proc = null
      tab.exit.resolve()
      const watching = !!tab.watch && !tab.closing
      if (!watching) this.tabs.delete(id)
      this.emit({ id, exitCode, signal, watching, pending: !!tab.pending })
      if (watching && tab.pending) this.schedule(tab)
      else if (command && !tab.closing && !signal && exitCode === 0) this.built(tab.project)
    })
  }
  watcher(project) {
    return [...this.tabs.values()].find((t) => t.project === project && t.watch && !t.closing)
  }
  changed(project) {
    const tab = this.watcher(project)
    if (!tab) return false
    tab.pending = true
    if (!tab.proc && !tab.checking) this.schedule(tab)
    return true
  }
  schedule(tab) {
    clearTimeout(tab.timer)
    tab.timer = setTimeout(async () => {
      tab.checking = true
      try {
        // Approval is scoped to the exact manifest, command, project and open tab.
        await tab.watch()
        if (tab.closing) return
        tab.pending = false
        this.run(tab)
        this.emit({ id: tab.id, running: true })
      } catch (error) {
        if (tab.closing) return
        this.tabs.delete(tab.id)
        this.emit({ id: tab.id, stopped: 'Automatic build stopped. ' + error.message })
      } finally {
        tab.checking = false
      }
    }, 300)
  }
  input(id, data) {
    if (typeof data === 'string' && data.length <= 1024 * 1024) this.tabs.get(id)?.proc?.write(data)
  }
  resize(id, cols, rows) {
    const tab = this.tabs.get(id)
    if (!tab) return
    tab.cols = dimension(cols, 80)
    tab.rows = dimension(rows, 24)
    tab.proc?.resize(tab.cols, tab.rows)
  }
  close(id) {
    const tab = this.tabs.get(id)
    if (!tab) return
    tab.closing = true
    clearTimeout(tab.timer)
    if (!tab.proc) {
      this.tabs.delete(id)
      this.emit({ id, stopped: 'Automatic build stopped.' })
      return
    }
    if (!tab.killTimer) {
      tab.killTimer = setTimeout(() => tab.proc?.kill('SIGKILL'), 1500)
      tab.proc.kill()
    }
    // The native exit callback must run before Electron tears down its Node environment.
    return tab.exit.promise
  }
  dispose(project) {
    const pending = []
    for (const [id, tab] of this.tabs) {
      if (!project || tab.project === project) pending.push(this.close(id))
    }
    return Promise.all(pending)
  }
}
function dimension(n, fallback) {
  return Number.isInteger(n) ? Math.max(2, Math.min(600, n)) : fallback
}
module.exports = { Terminals, serverOrigin }
