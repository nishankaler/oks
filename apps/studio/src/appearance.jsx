import { useLayoutEffect, useState } from 'react'
import { Sun, Moon, Monitor, RotateCcw, Check } from 'lucide-react'
import { Icon } from './ui'
const modes = { system: Monitor, light: Sun, dark: Moon }
const grey = '#131313'
const palette = {
  light: ['#ffffff', '#f9f4ea', '#f4f1fc', '#edf5ff', '#eff7f0'],
  dark: ['#000000', grey, '#24212d', '#192435', '#192b27'],
}
const media = matchMedia('(prefers-color-scheme: dark)')
function storedTheme() {
  const value = localStorage.getItem('appearance')
  return Object.hasOwn(modes, value) ? value : 'system'
}
function storedColors() {
  return { light: localStorage.getItem('background-light'), dark: localStorage.getItem('background-dark') }
}
export function useAppearance() {
  const [theme, chooseTheme] = useState(storedTheme)
  const [dark, setDark] = useState(media.matches)
  const [colors, change] = useState(storedColors)
  const mode = theme === 'system' ? (dark ? 'dark' : 'light') : theme
  const isGrey = mode === 'dark' && colors.dark === 'grey'
  const color = isGrey ? grey : /^#[0-9a-f]{6}$/i.test(colors[mode]) ? colors[mode] : palette[mode][0]
  useLayoutEffect(() => {
    // Older builds saved the literal default on reset. Migrate it once so the
    // same charcoal can still be chosen deliberately as a custom color later.
    if (!localStorage.getItem('studio.blackDefault')) {
      if (localStorage.getItem('background-dark') === '#212121') {
        localStorage.removeItem('background-dark')
        change(storedColors())
      }
      localStorage.setItem('studio.blackDefault', '1')
    }
    // Earlier builds stored the charcoal preset as a hex value. Keep later custom choices literal.
    if (!localStorage.getItem('studio.greyPreset')) {
      if (localStorage.getItem('background-dark') === '#211f1d') {
        localStorage.setItem('background-dark', 'grey')
        change(storedColors())
      }
      localStorage.setItem('studio.greyPreset', '1')
    }
    const update = () => setDark(media.matches)
    function sync({ key }) {
      if (!key || key === 'appearance') chooseTheme(storedTheme())
      if (!key || key === 'background-light' || key === 'background-dark') change(storedColors())
    }
    media.addEventListener('change', update)
    window.addEventListener('storage', sync)
    update()
    return () => {
      media.removeEventListener('change', update)
      window.removeEventListener('storage', sync)
    }
  }, [])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme
    root.toggleAttribute('data-grey', isGrey)
    if (color === palette[mode][0]) {
      delete root.dataset.custom
      root.style.removeProperty('--bg')
      root.style.colorScheme = mode
    } else {
      root.style.setProperty('--bg', color)
      // Keep text and controls readable even for a custom color across the light/dark boundary.
      const [r, g, b] = color
        .slice(1)
        .match(/../g)
        .map((s) => parseInt(s, 16) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      root.dataset.custom = 'true'
      root.style.colorScheme = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? 'light' : 'dark'
    }
  }, [theme, mode, color, isGrey])
  function setTheme(value) {
    localStorage.setItem('appearance', value)
    chooseTheme(value)
  }
  function setColor(value) {
    const key = 'background-' + mode
    if (value === palette[mode][0]) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    change(storedColors())
  }
  return { theme, setTheme, mode, color, setColor, isGrey }
}
export function ThemeSwitch({ appearance: { theme, setTheme }, compact = false }) {
  return (
    <div className={'themeSwitch row' + (compact ? ' compact' : '')} role="group" aria-label="Theme">
      {Object.entries(modes).map(([id, Glyph]) => {
        const name = id[0].toUpperCase() + id.slice(1)
        return (
          <button
            key={id}
            type="button"
            title={id === 'system' ? 'Follow system appearance' : name + ' mode'}
            aria-label={name}
            aria-pressed={theme === id}
            onClick={() => setTheme(id)}
          >
            <Glyph />
            {!compact && name}
          </button>
        )
      })}
    </div>
  )
}
export function Appearance({ appearance }) {
  const { mode, color, setColor, isGrey } = appearance
  return (
    <div className="listing appearance">
      <div className="row entry">
        <span className="grow">Theme</span>
        <ThemeSwitch appearance={appearance} />
      </div>
      <div className="row entry">
        <div className="grow">
          Background<small>Saved for {mode} mode</small>
        </div>
        <div className="row swatches">
          {palette[mode].map((c, i) => (
            <button
              key={c}
              style={{ background: c }}
              title={['Default', mode === 'dark' ? 'Grey' : 'Sand', 'Iris', 'Sky', 'Mint'][i]}
              aria-pressed={c === grey ? isGrey : c === color}
              onClick={() => setColor(c === grey ? 'grey' : c)}
            >
              {(c === grey ? isGrey : c === color) && <Check />}
            </button>
          ))}
          <input
            type="color"
            aria-label="Custom background"
            title="Custom background"
            value={color}
            onChange={(e) => setColor(e.target.value)}
          />
          <Icon title="Reset background" onClick={() => setColor(palette[mode][0])}>
            <RotateCcw />
          </Icon>
        </div>
      </div>
    </div>
  )
}
