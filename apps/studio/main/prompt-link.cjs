// Prompt links carry text only. Never map URL arguments to Studio commands or permission settings.
function promptFromURL(raw) {
  if (typeof raw !== 'string' || raw.length > 100000) return
  try {
    const url = new URL(raw)
    if (url.username || url.password || url.port) return
    const native =
      url.protocol === 'openkey-studio:' && url.hostname === 'compose' && ['', '/'].includes(url.pathname)
    const imported = url.origin === 'https://app.t3.codes' && url.pathname === '/new'
    if (!native && !imported) return
    const text = url.searchParams.get('prompt')
    if (text?.trim() && text.length <= 8000 && !text.includes('\0')) return text
  } catch {}
}
function promptLink(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 8000 || text.includes('\0'))
    throw Error('Choose a prompt of up to 8,000 characters.')
  if (/(?:openkey_p1|ok_live_p1)\.[a-zA-Z0-9_-]+/.test(text))
    throw Error('Remove credentials before copying a link.')
  return 'openkey-studio://compose?prompt=' + encodeURIComponent(text)
}
module.exports = { promptFromURL, promptLink }
