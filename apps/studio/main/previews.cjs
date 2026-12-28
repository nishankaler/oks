const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { Browsers, emulate, sizes, localURL } = require('./control.cjs')
const { sites, serve } = require('./site-files.cjs')

// Interactive windows are separate from both the chat browser and Full access.
// These pop-out windows are independent of the automatic pane beside chat.
class Previews extends Browsers {
  async options(project) {
    const folders = project ? await sites(project) : []
    const open = []
    for (const [id, tab] of this.windows) {
      if (tab.project === project?.id && tab.ready)
        open.push({ id, label: tab.label, size: tab.size, automatic: tab.automatic })
    }
    const { dev, build, desktop } = project ? await require('./launchers.cjs').launchers(project) : {}
    const auto = dev || (!desktop && build && { ...build, watch: true })
    return { folders, open, auto, desktop }
  }
  title(tab) {
    const [width, height] = sizes[tab.size]
    tab.win.setTitle(`Studio · ${tab.label} · ${width} × ${height}` + (tab.automatic ? '' : ' · Manual'))
  }
  control(project, id, action) {
    const tab = this.windows.get(id)
    if (!tab || tab.project !== project?.id || !tab.ready) throw Error('Preview was closed.')
    if (action === 'close') return tab.win.destroy()
    if (action === 'show') {
      if (tab.win.isMinimized()) tab.win.restore()
      tab.win.show()
    } else if (Object.hasOwn(sizes, action)) {
      tab.size = action
      emulate(tab.win, action)
      this.title(tab)
    } else if (action === 'toggle' && project) {
      tab.automatic = !tab.automatic
      this.title(tab)
    } else if (action === 'reload') this.reload(tab)
    else throw Error('Unknown preview action.')
  }
  reload(tab) {
    clearTimeout(tab.timer)
    clearTimeout(tab.retry)
    if (tab.win.isDestroyed()) return
    const wc = tab.win.webContents
    // Reload in place to retain navigation history, cookies and scroll position.
    // A temporarily unavailable dev server gets a bounded number of retries.
    tab.retries = 3
    wc.reloadIgnoringCache()
  }
  changed(project) {
    for (const tab of this.windows.values()) {
      if (tab.project !== project || !tab.automatic) continue
      clearTimeout(tab.timer)
      tab.timer = setTimeout(() => {
        if (tab.automatic && tab.ready) this.reload(tab)
      }, 350)
    }
  }
  closeProject(project) {
    for (const [id, tab] of this.windows) if (tab.project === project) this.close(id)
  }
  async open(project, raw, size = 'desktop', automatic = true, folder) {
    if (!Object.hasOwn(sizes, size)) throw Error('Choose phone, tablet or desktop.')
    const staticSite = folder !== undefined
    if (staticSite && (!project || !(await sites(project)).includes(folder)))
      throw Error('Build the site first or choose another index.html.')
    const url = staticSite ? new URL('studio-site://preview/') : localURL(raw)
    const key = JSON.stringify([project?.id, url.href, folder])
    for (const [id, tab] of this.windows) {
      if (tab.key !== key || tab.size !== size) continue
      if (!tab.ready) throw Error('This preview is already opening.')
      tab.automatic = !!project && automatic !== false
      this.title(tab)
      this.control(project, id, 'show')
      this.reload(tab)
      return
    }
    if (this.windows.size >= 6) throw Error('Close a preview window first.')
    const id = randomUUID()
    const tab = this.create(id, url, false)
    const { win } = tab
    const wc = win.webContents
    Object.assign(tab, {
      key,
      size,
      project: project?.id,
      automatic: !!project && automatic !== false,
      label: staticSite ? (folder || project.name) + '/index.html' : url.origin,
    })
    const session = wc.session
    const timeout = setTimeout(() => this.close(id), 15000)
    win.once('closed', () => {
      clearTimeout(tab.timer)
      clearTimeout(tab.retry)
      if (staticSite) session.protocol.unhandle('studio-site')
    })
    try {
      if (staticSite) session.protocol.handle('studio-site', (request) => serve(project, folder, request))
      await wc.loadURL('about:blank')
      emulate(win, size)
      this.title(tab)
      win.on('resize', () => {
        if (!win.isDestroyed() && !win.isMinimized()) emulate(win, tab.size, false)
      })
      // Let a newly launched dev server bind its port before giving up.
      for (let attempt = 0; ; attempt++) {
        try {
          await wc.loadURL(url.href)
          break
        } catch (error) {
          if (attempt >= 5 || win.isDestroyed() || !retryable(error.code)) throw error
          await delay(250 * (attempt + 1))
        }
      }
      wc.on('did-fail-load', (_event, code, reason, _url, main) => {
        if (!main || !(retryable(reason) || [-100, -101, -102, -324].includes(code)) || !tab.retries) return
        clearTimeout(tab.retry)
        tab.retry = setTimeout(() => {
          if (!win.isDestroyed() && tab.retries > 0) {
            tab.retries--
            wc.reloadIgnoringCache()
          }
        }, 800)
      })
      // Chromium also finishes loading its own error document on connection
      // refusal. Only a successful navigation should cancel a pending retry.
      wc.on('did-navigate', (_event, _url, status) => {
        if (status > 0) {
          clearTimeout(tab.retry)
          tab.retries = 0
        }
      })
      wc.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && (input.meta || input.control) && input.code === 'KeyR') {
          event.preventDefault()
          this.reload(tab)
        }
      })
      wc.on('context-menu', () => {
        const { Menu } = require('electron')
        Menu.buildFromTemplate([
          { label: 'Reload preview', click: () => this.reload(tab) },
          {
            label: 'Refresh after project edits',
            type: 'checkbox',
            checked: tab.automatic,
            enabled: !!project,
            click: () => this.control(project, id, 'toggle'),
          },
          { type: 'separator' },
          ...Object.entries(sizes).map(([device, [width, height]]) => ({
            type: 'radio',
            label: `${device} · ${width} × ${height}`,
            checked: device === tab.size,
            click: () => this.control(project, id, device),
          })),
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
        ]).popup({ window: win })
      })
      tab.ready = true
      win.show()
    } catch {
      this.close(id)
      throw Error(
        staticSite
          ? 'Could not open this site.'
          : 'Could not connect. Check the local server and port, then try again.'
      )
    } finally {
      clearTimeout(timeout)
    }
  }
}
function retryable(code) {
  return [
    'ERR_CONNECTION_REFUSED',
    'ERR_CONNECTION_RESET',
    'ERR_EMPTY_RESPONSE',
    'ERR_CONNECTION_CLOSED',
  ].includes(code)
}
module.exports = { Previews }
