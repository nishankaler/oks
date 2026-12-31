import { useEffect, useRef, useState } from 'react'
import {
  Box,
  Keyboard,
  Move3d,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Terminal,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { call, Icon, Modal, Spinner } from './ui'
import { Transform, TransformTools } from './game-transform'
import { cameraEye, useGameControls } from './game-controls.mjs'
import { useStudioVideo, videoStyle, VideoRate } from './game-video'

export function Viewport({
  tool,
  play,
  playFocus,
  review,
  paused,
  suspended,
  stream,
  pointer,
  setCamera,
  camera,
  aim,
  expand,
  full,
  choose,
  notice,
  explore,
  move,
  sidebar,
  record,
  run,
  trail,
  revision,
}) {
  const [placing, place] = useState(false)
  const [live, follow] = useState(true)
  const [frame, set] = useState()
  const [error, fail] = useState('')
  const [tick, refresh] = useState(0)
  const [log, write] = useState('')
  const [output, open] = useState(true)
  const [mode, transform] = useState(null)
  const [snap, toggle] = useState(true)
  const [help, shortcuts] = useState(false)
  const surface = useRef()
  const drag = useRef()
  const logRef = useRef()
  const model = play ? 'Client' : 'Edit'
  const { video, region, problem, visible } = useStudioVideo({
    model,
    stream,
    tool,
    enabled: live && !suspended,
    tick,
  })
  const snapshot = frame?.model === model && (problem || !live) ? frame : null
  const disabled = !!(paused || help || suspended || !visible || !live || (!region && !snapshot))
  const { controls, moved, still, navigating } = useGameControls({
    play,
    streaming: !!region,
    tool,
    explore,
    pointer,
    setCamera,
    notice,
    disabled,
    camera,
    aim,
  })
  useEffect(() => {
    drag.current = null
    place(false)
    transform(null)
    fail('')
    set(null)
  }, [model])
  useEffect(() => {
    if (!play || !playFocus.current || disabled) return
    playFocus.current = false
    if (document.activeElement === document.body || document.activeElement?.matches('.gdHeader button'))
      surface.current.focus({ preventScroll: true })
  }, [play, playFocus, disabled])
  useEffect(() => {
    if (!placing && !mode) return
    const escape = (e) => {
      if (e.key === 'Escape') {
        place(false)
        transform(null)
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [placing, mode])
  useEffect(() => {
    if (!region) transform(null)
  }, [region])

  // The slower MCP preview remains usable without macOS Screen Recording access.
  const capturing = useRef(false)
  useEffect(() => {
    if (!problem || !live || !visible || suspended) return
    let active = true
    let timer
    async function capture() {
      if (!active) return
      if (capturing.current) {
        timer = setTimeout(capture, 100)
        return
      }
      const pose = still.current
      const eye = pose && cameraEye(pose)
      capturing.current = true
      try {
        const result = await tool('screen_capture', {
          datamodel_type: model,
          capture_id: 'OpenKeyViewport',
          ...(eye && { camera_position: eye, look_at_position: pose.center }),
        })
        if (!active) return
        if (!result.images[0]) throw Error(result.text || 'No viewport returned.')
        const image = new Image()
        image.src = result.images[0]
        await image.decode()
        if (!active) return
        set({
          image: image.src,
          width: image.naturalWidth,
          height: image.naturalHeight,
          model,
          eye,
          center: pose?.center,
        })
        fail('')
        timer = setTimeout(capture, still.current === pose ? 650 : 0)
      } catch (e) {
        if (active) fail(e.message)
      } finally {
        capturing.current = false
      }
    }
    capture()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [model, still, problem, visible, live, suspended, tick])
  useEffect(() => {
    if (!output || full || !visible || suspended) return
    let active = true
    let timer
    async function read() {
      try {
        const result = await tool('get_console_output')
        if (active) write(result.text.slice(-24000))
      } catch (e) {
        if (active) write(e.message)
      }
      if (active) timer = setTimeout(read, 3000)
    }
    read()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [model, output, full, visible, suspended])
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [log])

  const size = region?.size || snapshot
  function pause() {
    const node = video.current
    if (live && region && node.videoWidth) {
      const canvas = document.createElement('canvas')
      const sx = node.videoWidth / region.width,
        sy = node.videoHeight / region.height
      canvas.width = Math.round(size.width * sx)
      canvas.height = Math.round(size.height * sy)
      canvas
        .getContext('2d')
        .drawImage(
          node,
          region.crop.x * sx,
          region.crop.y * sy,
          canvas.width,
          canvas.height,
          0,
          0,
          canvas.width,
          canvas.height
        )
      set({ image: canvas.toDataURL('image/jpeg', 0.91), width: size.width, height: size.height, model })
    }
    place(false)
    follow(!live)
  }
  function retry() {
    set(null)
    fail('')
    follow(true)
    refresh((n) => n + 1)
  }
  const needsAccess = problem.includes('Screen Recording')
  function enable() {
    if (!needsAccess) return retry()
    review({
      title: 'Live Roblox video',
      detail:
        'Allow Screen Recording for OpenKey Studio in System Settings. GameDev shows the selected Roblox Studio window locally, with no audio. It does not save the video or send it to chat.\n\nReopen OpenKey Studio if macOS asks, then retry video.',
      button: 'Allow Screen Recording',
      apply: () =>
        run('Checking access…', async () => {
          const status = await call('computerStatus', 'screen')
          if (status.screen) retry()
          else notice('Enable OpenKey Studio in Screen Recording, then retry video.')
        }),
    })
  }
  function point(e) {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    }
  }
  function pick(p) {
    run(placing ? 'Placing…' : 'Selecting…', async () => {
      const hit = await explore({
        action: placing ? 'place' : 'pick',
        ...p,
        eye: snapshot?.eye,
        center: snapshot?.center,
      })
      if (hit.miss) return notice('Click a surface in the scene.')
      if (placing) {
        place(false)
        record({
          label: 'Placed part',
          placed: true,
          path: hit.path,
          keys: hit.trail.map((item) => item.key),
        })
      }
      move(hit.trail)
      sidebar(true)
      if (placing) expand(false)
    })
  }
  function pointerDown(e) {
    if (disabled || !e.isPrimary || ![0, 1, 2].includes(e.button)) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, button: e.button, moving: false }
    if (play) controls.button(point(e), e.button, true)
  }
  function pointerMove(e) {
    if (disabled) return
    if (play) {
      if (e.currentTarget === document.activeElement) controls.hover(point(e))
      return
    }
    const prev = drag.current
    if (!prev) return
    const x = e.clientX - prev.x,
      y = e.clientY - prev.y
    if (!prev.moving && Math.abs(x) + Math.abs(y) <= 3) return
    prev.moving = true
    prev.x = e.clientX
    prev.y = e.clientY
    if (e.shiftKey || prev.button === 1) controls.pan(x, y, e.currentTarget.clientHeight)
    else controls.orbit(-x * 0.32, y * 0.32, 1, prev.button === 2)
  }
  function pointerUp(e) {
    const prev = drag.current
    if (!prev) return
    if (!play) pointerMove(e)
    drag.current = null
    if (disabled) return controls.release()
    if (play) return controls.button(point(e), prev.button, false)
    if (!prev.moving && prev.button === 0) pick(point(e))
  }
  function leave() {
    drag.current = null
    controls.release()
  }
  const hint = play
    ? 'Click to play · WASD to move · Space to jump · Esc to release'
    : 'Click to inspect · Drag to orbit · Right-drag to look · Shift-drag to pan · Scroll to zoom · WASD to fly · Q/E down/up'
  return (
    <section className="gdView" aria-label="Roblox viewport">
      <div className="row gdPaneTitle">
        <strong className="grow">Viewport</strong>
        {!live ? (
          <small>Paused</small>
        ) : region ? (
          <VideoRate video={video} />
        ) : problem ? (
          <button className="link" title={problem} onClick={enable}>
            Snapshots · {needsAccess ? 'Enable live' : 'Retry video'}
          </button>
        ) : (
          <small>Connecting…</small>
        )}
        <Icon title="Viewport controls" onClick={() => shortcuts(true)}>
          <Keyboard />
        </Icon>
        <Icon title={live ? 'Pause preview' : 'Resume preview'} onClick={pause}>
          {live ? <Pause /> : <Play />}
        </Icon>
        <Icon title="Refresh viewport" onClick={retry}>
          <RefreshCw />
        </Icon>
      </div>
      <div className="gdFrame" data-play={play || placing}>
        {placing && <span className="gdHint">Click a surface to place an anchored part</span>}
        <div
          ref={surface}
          className="gdSurface"
          role="application"
          aria-label="Roblox Studio viewport"
          style={size ? { '--aspect': size.width / size.height } : { visibility: 'hidden' }}
          tabIndex={disabled ? -1 : 0}
          aria-description={placing ? 'Place part · Esc to cancel' : hint}
          onContextMenu={(e) => e.preventDefault()}
          onDoubleClick={() => {
            if (!play && !placing && !mode) expand(!full)
          }}
          onWheel={(e) => {
            if (disabled || !e.deltaY) return
            if (play) controls.wheel(point(e), e.deltaY)
            else controls.orbit(0, 0, Math.exp(Math.max(-0.25, Math.min(0.25, e.deltaY / 480))))
          }}
          onKeyDown={(e) => {
            if (!disabled) controls.keyboard(e, true)
          }}
          onKeyUp={(e) => controls.keyboard(e, false)}
          onBlur={leave}
          onPointerCancel={leave}
          onLostPointerCapture={() => {
            if (drag.current) leave()
          }}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerUp}
        >
          <video
            ref={video}
            muted
            autoPlay
            playsInline
            style={videoStyle(region)}
            disablePictureInPicture
            aria-hidden="true"
          />
          {snapshot && <img src={snapshot.image} alt="Roblox viewport snapshot" draggable={false} />}
          {mode &&
            region &&
            !disabled &&
            !navigating &&
            (trail.length ? (
              <Transform
                key={mode + trail.at(-1).key}
                trail={trail}
                mode={mode}
                snap={snap}
                revision={revision}
                explore={explore}
                record={record}
                run={run}
              />
            ) : (
              <span className="gdHint">Click a part to show handles</span>
            ))}
        </div>
        {!size && !error && live && (
          <div className="waiting">
            <Spinner />
            Loading viewport…
          </div>
        )}
        {error && !region && (
          <div className="error">
            {error}
            <button onClick={retry}>Retry</button>
          </div>
        )}
      </div>
      <div className="row gdCamera gdWrap">
        {play ? (
          ['W', 'A', 'S', 'D', 'Space'].map((key) => (
            <button
              className="button"
              key={key}
              disabled={disabled}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                controls.key(key, true)
              }}
              onLostPointerCapture={() => controls.key(key, false)}
              onClick={(e) => {
                if (!e.detail) controls.tap(key)
              }}
            >
              {key === 'Space' ? 'Jump' : key}
            </button>
          ))
        ) : mode ? (
          <TransformTools mode={mode} change={transform} snap={snap} toggle={toggle} disabled={disabled} />
        ) : (
          <>
            <button
              className="button"
              aria-pressed={placing}
              disabled={disabled}
              onClick={() => place(!placing)}
            >
              <Box />
              {placing ? 'Cancel' : 'Place part'}
            </button>
            {region && (
              <button
                className="button"
                title="Transform part"
                aria-label="Transform part"
                disabled={disabled}
                onClick={() => {
                  place(false)
                  transform('Position')
                }}
              >
                <Move3d />
                <span className="gdTransformLabel">Transform</span>
              </button>
            )}
            <Icon title="Orbit left" disabled={disabled} onClick={() => controls.orbit(-30)}>
              <RotateCcw />
            </Icon>
            <Icon title="Orbit right" disabled={disabled} onClick={() => controls.orbit(30)}>
              <RotateCw />
            </Icon>
            <Icon title="Zoom in" disabled={disabled} onClick={() => controls.orbit(0, 0, 0.72)}>
              <ZoomIn />
            </Icon>
            <Icon title="Zoom out" disabled={disabled} onClick={() => controls.orbit(0, 0, 1.4)}>
              <ZoomOut />
            </Icon>
            <button className="button" disabled={disabled} onClick={() => controls.orbit(0, 180)}>
              Top
            </button>
            <button className="button" disabled={!moved || disabled} onClick={controls.reset}>
              Studio camera
            </button>
          </>
        )}
      </div>
      {help && (
        <Modal title="Viewport controls" close={() => shortcuts(false)}>
          <p className="sub">
            Click the viewport to use these controls. Switching to chat releases held keys and mouse
            buttons.
          </p>
          <div className="listing gdKeys">
            {(play
              ? [
                  ['Move', 'W A S D'],
                  ['Jump', 'Space'],
                  ['Look around', 'Right-drag'],
                  ['Zoom', 'Scroll'],
                  ['Interact', 'Click'],
                ]
              : [
                  ['Inspect a part', 'Click'],
                  ['Move, resize, rotate', 'Transform → drag an axis'],
                  ['Fine adjustment', 'Option + drag'],
                  ['Orbit', 'Drag'],
                  ['Look around', 'Right-drag'],
                  ['Pan', 'Shift + drag'],
                  ['Zoom', 'Scroll'],
                  ['Fly', 'W A S D'],
                  ['Down / up', 'Q / E'],
                  ['Fly faster', 'Shift'],
                  ['Expand / restore', 'Double-click'],
                ]
            )
              .concat([['Release controls', 'Esc']])
              .map(([label, key]) => (
                <div className="row entry" key={label}>
                  <span className="grow">{label}</span>
                  <kbd>{key}</kbd>
                </div>
              ))}
          </div>
          <div className="row footer">
            <button className="button primary" onClick={() => shortcuts(false)}>
              Done
            </button>
          </div>
        </Modal>
      )}
      {!full && (
        <>
          <div className="row gdPaneTitle">
            <Terminal />
            <button className="grow" onClick={() => open(!output)}>
              {output ? 'Output' : 'Show output'}
            </button>
            <button className="link" onClick={() => choose('Playtest')}>
              Console
            </button>
          </div>
          {output && (
            <pre className="gdLog scroll" ref={logRef}>
              {log || 'No output yet.'}
            </pre>
          )}
        </>
      )}
    </section>
  )
}
