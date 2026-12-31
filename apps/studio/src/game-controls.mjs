import { useEffect, useMemo, useRef, useState } from 'react'

// Studio takes several render frames to acknowledge an MCP call. Keep a bounded
// number in flight and replace queued motion instead of replaying a stale path.
function motion(apply, limit, fail) {
  let active = 0
  let pending
  let next
  function pump() {
    next = undefined
    if (!pending || active >= limit) return
    const value = pending
    pending = undefined
    active++
    apply(value)
      .catch((error) => {
        cancel()
        fail(error)
      })
      .finally(() => {
        active--
        if (pending && !next) next = requestAnimationFrame(pump)
      })
  }
  function cancel() {
    pending = undefined
    if (next) cancelAnimationFrame(next)
    next = undefined
  }
  return {
    send(value) {
      pending = value
      if (!active && !next) return pump()
      if (!next) next = requestAnimationFrame(pump)
    },
    cancel,
  }
}

export function cameraEye(cam) {
  const yaw = (cam.yaw * Math.PI) / 180
  const pitch = (cam.pitch * Math.PI) / 180
  const length = cam.distance * Math.cos(pitch)
  return [
    cam.center[0] + length * Math.sin(yaw),
    cam.center[1] + cam.distance * Math.sin(pitch),
    cam.center[2] + length * Math.cos(yaw),
  ]
}

function shift(cam, right, up, forward, lift = 0) {
  const yaw = (cam.yaw * Math.PI) / 180
  const pitch = (cam.pitch * Math.PI) / 180
  const [x, y, z] = cam.center
  return {
    ...cam,
    center: [
      x + right * Math.cos(yaw) - (forward * Math.cos(pitch) + up * Math.sin(pitch)) * Math.sin(yaw),
      y + up * Math.cos(pitch) - forward * Math.sin(pitch) + lift,
      z - right * Math.sin(yaw) - (forward * Math.cos(pitch) + up * Math.sin(pitch)) * Math.cos(yaw),
    ],
  }
}

const keys = {
  Space: 'Space',
  ShiftLeft: 'LeftShift',
  ShiftRight: 'RightShift',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Digit0: 'Zero',
  Digit1: 'One',
  Digit2: 'Two',
  Digit3: 'Three',
  Digit4: 'Four',
  Digit5: 'Five',
  Digit6: 'Six',
  Digit7: 'Seven',
  Digit8: 'Eight',
  Digit9: 'Nine',
}
const editKeys = new Set(['W', 'A', 'S', 'D', 'Q', 'E', 'LeftShift', 'RightShift'])

export function useGameControls({
  play,
  streaming,
  tool,
  explore,
  pointer,
  setCamera,
  notice,
  disabled,
  camera,
  aim,
}) {
  const [moved, mark] = useState(false)
  const still = useRef(null)
  const [navigating, navigate] = useState(false)
  const controls = useMemo(() => {
    const held = new Set()
    const pressed = new Set()
    const clicks = []
    let sending = false
    let settle
    let cursor
    let fly
    let base
    let pose
    let waiting
    let pending
    function fail(error) {
      release()
      base = undefined
      pose = undefined
      mark(false)
      notice(error.message)
    }
    const cameraMotion = motion((value) => setCamera(cameraEye(value), value.center), 5, fail)
    const mouseMotion = motion(
      (point) => {
        const previous = cursor || point
        cursor = point
        return pointer({ ...point, dx: point.x - previous.x, dy: point.y - previous.y })
      },
      4,
      fail
    )
    function keyActions(actions) {
      tool('user_keyboard_input', { datamodel_type: 'Client', actions }).catch(fail)
    }
    async function mouse(point, event) {
      mouseMotion.cancel()
      cursor = point
      if (!event.button) return pointer({ ...point, ...event }).catch(fail)
      // Keep button order even when a press and release arrive in one frame.
      // Batch events received during a round trip so rapid taps don't trail behind.
      clicks.push({ ...point, ...event })
      if (sending) return
      sending = true
      while (clicks.length) await pointer({ buttons: clicks.splice(0) }).catch(fail)
      sending = false
    }
    function release() {
      if (fly) cancelAnimationFrame(fly)
      fly = undefined
      mouseMotion.cancel()
      const keyboard = [...held].map((key_code) => ({ action: 'keyUp', key_code }))
      held.clear()
      const buttons = [...pressed]
      pressed.clear()
      if (play && keyboard.length) keyActions(keyboard)
      if (play) buttons.forEach((button) => mouse(cursor, { button, down: false }))
      cursor = undefined
    }
    function prepare() {
      if (play || pose || waiting) return
      const request = explore({ action: 'camera' })
      waiting = request
      request.then(
        (value) => {
          if (waiting !== request) return
          waiting = null
          base = pose = value
          if (pending) change(pending)
          pending = null
        },
        (error) => {
          if (waiting !== request) return
          waiting = null
          if (pending) fail(error)
          pending = null
        }
      )
    }
    function change(fn) {
      if (!pose) {
        const earlier = pending
        pending = earlier ? (value) => fn(earlier(value)) : fn
        prepare()
        return
      }
      pose = fn(pose)
      mark(pose !== base)
      if (streaming) {
        navigate(true)
        clearTimeout(settle)
        settle = setTimeout(() => navigate(false), 180)
        cameraMotion.send(pose)
      } else still.current = pose === base ? null : pose
    }
    function orbit(dx, dy = 0, zoom = 1, look = false) {
      change((cam) => {
        const next = {
          ...cam,
          yaw: cam.yaw + dx,
          pitch: Math.max(-89, Math.min(89, cam.pitch + dy)),
          distance: Math.max(1, Math.min(10000, cam.distance * zoom)),
        }
        if (!look) return next
        const eye = cameraEye(cam)
        const end = cameraEye(next)
        return { ...next, center: cam.center.map((v, i) => v + eye[i] - end[i]) }
      })
    }
    function pan(x, y, height) {
      change((cam) => shift(cam, (-x * cam.distance * 1.4) / height, (y * cam.distance * 1.4) / height, 0))
    }
    function start() {
      let last = performance.now()
      function advance(now) {
        const dt = Math.min(0.06, (now - last) / 1000)
        last = now
        const axis = (a, b) => Number(held.has(a)) - Number(held.has(b))
        const right = axis('D', 'A'),
          up = axis('E', 'Q'),
          forward = axis('W', 'S')
        const velocity =
          ((held.has('LeftShift') || held.has('RightShift') ? 64 : 20) * dt) /
          Math.max(1, Math.hypot(right, up, forward))
        if (right || up || forward)
          change((cam) => shift(cam, right * velocity, 0, forward * velocity, up * velocity))
        fly = held.size ? requestAnimationFrame(advance) : undefined
      }
      fly = requestAnimationFrame(advance)
    }
    function key(code, down) {
      if (!code || (!play && !editKeys.has(code))) return false
      if (held.has(code) === down) return true
      if (down) held.add(code)
      else held.delete(code)
      if (play) keyActions([{ action: down ? 'keyDown' : 'keyUp', key_code: code }])
      else if (!fly && down) start()
      return true
    }
    function keyboard(event, down) {
      if (event.key === 'Escape') {
        release()
        event.currentTarget.blur()
        return
      }
      if (down && (event.metaKey || event.ctrlKey || event.altKey || event.isComposing)) return
      const code = keys[event.code] || (/^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : undefined)
      if (key(code, down)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    return {
      orbit,
      pan,
      key,
      tap(key_code) {
        keyActions([{ action: 'keyPress', key_code }])
      },
      keyboard,
      release,
      prepare,
      sync() {
        if (play || !streaming || waiting) return
        pose = base = undefined
        mark(false)
        prepare()
      },
      reset() {
        if (base) change(() => base)
        pose = undefined
        base = undefined
        waiting = null
        pending = null
      },
      focus(value) {
        change(() => value)
      },
      button(point, button, down) {
        const name = ['MouseButton1', 'MouseButton3', 'MouseButton2'][button]
        if (down) pressed.add(name)
        else if (!pressed.delete(name)) return
        mouse(point, { button: name, down })
      },
      wheel(point, delta) {
        mouse(point, { wheel: Math.max(-3, Math.min(3, -delta / 100)) })
      },
      hover: mouseMotion.send,
      dispose() {
        release()
        clearTimeout(settle)
        cameraMotion.cancel()
        waiting = null
      },
    }
  }, [play, streaming])
  useEffect(() => {
    mark(false)
    still.current = null
    navigate(false)
    if (streaming) controls.prepare()
    const blur = () => controls.release()
    window.addEventListener('blur', blur)
    window.addEventListener('focus', controls.sync)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('focus', controls.sync)
      controls.dispose()
    }
  }, [controls])
  useEffect(() => {
    if (disabled) controls.release()
  }, [controls, disabled])
  useEffect(() => {
    if (!camera || play || disabled) return
    controls.focus(camera)
    aim(null)
  }, [camera, controls, play, disabled])
  return { controls, moved, still, navigating }
}
