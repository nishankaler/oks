import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Braces } from 'lucide-react'
import { call } from './ui'
import { adjacentPair, lexCode, paintRuns } from './editor-syntax.mjs'

const supportedColors = matchMedia('screen and (forced-colors: none) and (prefers-contrast: no-preference)')
function colorMode() {
  if (!supportedColors.matches) return 'Native text for contrast settings'
  if (document.documentElement.matches('[data-editor-palette], [data-custom]'))
    return 'Native text for custom colors'
  return ''
}

export function useHighlighting(path, text, start, end) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem('studio.syntax') !== 'off')
  const [composing, compose] = useState(false)
  const [accessible, setAccessible] = useState(true)
  const [colorReason, setColorReason] = useState(colorMode)
  useEffect(() => {
    let live = true
    const check = () => {
      call('editorAccessibility').then(
        (value) => {
          if (live) setAccessible(Boolean(value))
        },
        () => {
          if (live) setAccessible(true)
        }
      )
    }
    check()
    window.addEventListener('focus', check)
    const update = () => setColorReason(colorMode())
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributeFilter: ['data-editor-palette', 'data-custom'] })
    supportedColors.addEventListener('change', update)
    update()
    return () => {
      live = false
      observer.disconnect()
      window.removeEventListener('focus', check)
      supportedColors.removeEventListener('change', update)
    }
  }, [])

  const plain = colorReason || (accessible ? 'Native text for accessibility' : '')
  const syntax = useMemo(
    () => (enabled && !plain && !composing ? lexCode(path, text) : null),
    [path, text, enabled, plain, composing]
  )
  const reason = plain || syntax?.reason
  const active = !!syntax?.tokens
  const pair = adjacentPair(syntax, start, end)
  function toggle() {
    localStorage.setItem('studio.syntax', enabled ? 'off' : 'on')
    setEnabled(!enabled)
  }
  const control = (
    <button
      type="button"
      className="syntaxToggle"
      aria-label="Syntax highlighting"
      aria-pressed={active}
      disabled={!!reason}
      title={reason || (active ? 'Switch to plain text' : 'Enable syntax highlighting')}
      onClick={toggle}
    >
      <Braces /> {active ? syntax.language : 'Plain text'}
    </button>
  )
  return { syntax: active ? syntax : null, pair, compose, control }
}

// The accessible, editable control is always the same native textarea. Only paint its
// colors after checking that both layers contain the very same text.
export function HighlightLayer({ area, text, syntax, pair, tabSize }) {
  const view = useRef()
  const content = useRef()
  const [first, second] = pair || []
  const children = useMemo(
    () =>
      paintRuns(text, syntax, first, second).map((run) =>
        run.kind ? (
          <span key={run.start} className={'syntax-' + run.kind}>
            {run.text}
          </span>
        ) : (
          run.text
        )
      ),
    [text, syntax, first, second]
  )
  useLayoutEffect(() => {
    const box = area.current
    const viewport = view.current
    const layer = content.current
    const parent = viewport.parentElement
    const sync = () => {
      layer.style.transform = 'translate(' + -box.scrollLeft + 'px,' + -box.scrollTop + 'px)'
    }
    const resize = () => {
      viewport.style.width = box.clientWidth + 'px'
      viewport.style.height = box.clientHeight + 'px'
      sync()
    }
    const input = () => {
      if (box.value !== layer.textContent) parent.removeAttribute('data-painted')
    }
    const observer = new ResizeObserver(resize)
    observer.observe(box)
    box.addEventListener('scroll', sync)
    box.addEventListener('input', input)
    resize()
    return () => {
      parent.removeAttribute('data-painted')
      observer.disconnect()
      box.removeEventListener('scroll', sync)
      box.removeEventListener('input', input)
    }
  }, [])
  useLayoutEffect(() => {
    const box = area.current
    const layer = content.current
    layer.style.transform = 'translate(' + -box.scrollLeft + 'px,' + -box.scrollTop + 'px)'
    view.current.parentElement.toggleAttribute(
      'data-painted',
      box.value === text && layer.textContent === text
    )
  }, [text, children, tabSize])
  return (
    <div className="editHighlight" ref={view} aria-hidden="true" inert>
      <div ref={content} className="editRuns" style={{ tabSize }}>
        {children}
      </div>
    </div>
  )
}
