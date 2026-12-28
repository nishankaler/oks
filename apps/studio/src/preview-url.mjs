// The main process validates the final URL again before opening any site.
export function localAddress(value) {
  if (typeof value !== 'string') return
  const input = value.trim()
  if (!/^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])(?=[:/?#]|$)/i.test(input)) return
  const url = URL.parse(/^https?:\/\//i.test(input) ? input : 'http://' + input)
  if (url && !url.username && !url.password && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    return url.href
}
