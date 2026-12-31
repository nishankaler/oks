import { useEffect, useId, useRef } from 'react'
import { Eye, Info, MessageCirclePlus, Minimize2, Shield, TriangleAlert } from 'lucide-react'
import { modelSpecs, specFields, specLine, compactNumber, compactAt } from '../main/shared/model-specs.cjs'
import './model-specs.css'

export const modelSummary = (model) => specLine(modelSpecs(model))
export function SpecLine({ model }) {
  const label = modelSummary(model)
  return (
    <small className="modelSpecLine" title={label}>
      {label}
    </small>
  )
}
function Fields({ specs }) {
  return (
    <dl className="modelFacts" aria-label="Model specifications">
      {specFields(specs).map(([name, value]) => (
        <div key={name} className={value.length > 29 || name === 'Source' ? 'wide' : undefined}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
export function ModelInfo({ model, caption }) {
  const specs = modelSpecs(model)
  return (
    <details className="modelInfo">
      <summary title="Show model specifications">{caption || specLine(specs)}</summary>
      <Fields specs={specs} />
    </details>
  )
}
function current(model, context) {
  return context?.model && context.model === model?.id && Number.isSafeInteger(context.used)
    ? context
    : null
}
function LimitlessIcon() {
  const maskId = 'limitless-' + useId().replaceAll(':', '')
  const jawMaskId = maskId + '-jaw'
  return (
    <svg className="limitlessIcon" viewBox="0 0.933333 24 24" aria-hidden="true">
      <defs>
        <mask id={maskId}>
          <rect width="24" height="24" fill="#fff" />
          <ellipse cx="9.3" cy="8.6" rx="2" ry="2.2" fill="#000" />
          <ellipse cx="14.7" cy="8.6" rx="2" ry="2.2" fill="#000" />
          <path d="M12 10.7l-1.1 1.9h2.2z" fill="#000" />
        </mask>
        <mask id={jawMaskId}>
          <rect width="24" height="24" fill="#fff" />
          <path d="M10.6 14v1.6M12 14v1.6M13.4 14v1.6" stroke="#000" strokeWidth=".7" />
        </mask>
      </defs>
      <g className="limitlessChatter">
        <g stroke="var(--limitless-red)" strokeWidth="2.2" strokeLinecap="round">
          <path d="M4.5 16.2 19.5 22M19.5 16.2 4.5 22" />
        </g>
        <g fill="var(--limitless-red)">
          <circle cx="3.6" cy="15" r="1.5" />
          <circle cx="4.4" cy="17.6" r="1.5" />
          <circle cx="20.4" cy="15" r="1.5" />
          <circle cx="19.6" cy="17.6" r="1.5" />
          <circle cx="3.6" cy="23" r="1.3" />
          <circle cx="20.4" cy="23" r="1.3" />
          <g mask={'url(#' + maskId + ')'}>
            <circle cx="12" cy="8.4" r="6.6" />
          </g>
          <g className="limitlessJaw">
            <g mask={'url(#' + jawMaskId + ')'}>
              <rect x="8.6" y="11" width="6.8" height="5.4" rx="1.6" />
            </g>
          </g>
        </g>
      </g>
    </svg>
  )
}
function percentage(used, size) {
  const n = (used * 100) / size
  if (n > 0 && n < 1) return '<1%'
  return Math.min(100, Math.round(n)) + '%'
}
const count = (n) => n.toLocaleString('en-US')
const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
export function ContextMeter({
  model,
  session,
  active,
  running,
  prefs,
  status,
  compact,
  fresh,
  permission,
  fullAccess,
  limitlessVisible,
}) {
  const permissionButton = useRef(null)
  const holdCircle = useRef(null)
  const holdStarted = useRef(null)
  const holdDuration = useRef(1500)
  const holdFill = useRef(0)
  const holdDrain = useRef(null)
  const holdFrame = useRef(0)
  const limitless = permission?.value === 'limitless'
  const showingLimitless = limitlessVisible ?? limitless
  const holdGradient = 'hold-' + useId().replaceAll(':', '')
  function paintHold(value) {
    holdFill.current = value
    if (!holdCircle.current) return
    holdCircle.current.style.strokeDashoffset = String(100 * (1 - value))
    holdCircle.current.style.opacity = value > 0 ? '1' : '0'
  }
  function animateHold(now) {
    if (holdDrain.current) {
      const { start, from } = holdDrain.current
      const progress = Math.max(0, 1 - (now - start) / 200)
      paintHold(from * progress)
      if (progress === 0) {
        holdDrain.current = null
        return
      }
    } else if (holdStarted.current !== null) {
      const progress = Math.min(1, (now - holdStarted.current) / holdDuration.current)
      const eased = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2
      paintHold(eased)
      if (progress === 1) return
    } else return
    holdFrame.current = requestAnimationFrame(animateHold)
  }
  function startHold() {
    holdStarted.current = performance.now()
    holdDuration.current = permission?.canLimitless && !showingLimitless ? 2000 : 1500
    holdDrain.current = null
    cancelAnimationFrame(holdFrame.current)
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      paintHold(1)
      return
    }
    paintHold(0)
    holdFrame.current = requestAnimationFrame(animateHold)
  }
  function drainHold() {
    if (holdStarted.current === null) return
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      holdDrain.current = null
      paintHold(0)
      return
    }
    holdDrain.current = { start: performance.now(), from: holdFill.current }
    holdFrame.current = requestAnimationFrame(animateHold)
  }
  useEffect(
    () => () => {
      cancelAnimationFrame(holdFrame.current)
    },
    []
  )
  useEffect(() => {
    const release = () => drainHold()
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    return () => {
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
    }
  }, [])
  useEffect(() => {
    const target = permissionButton.current
    if (!target || !permission) return
    const grant = () => permission.choose('full')
    const unlock = () => permission.choose('limitless')
    target.addEventListener('studio:full-hold', grant)
    target.addEventListener('studio:limitless-hold', unlock)
    return () => {
      target.removeEventListener('studio:full-hold', grant)
      target.removeEventListener('studio:limitless-hold', unlock)
    }
  }, [permission])
  const usage = session.compacted ? null : current(model, session.context)
  const size = usage?.size || modelSpecs(model).context
  const share = usage && size ? Math.min(1, usage.used / size) : 0
  const memoryOff = active ? active.memoryOff : prefs.memoryOff
  const enabled = !memoryOff && prefs.autoCompact
  const automatic = enabled && prefs.compactWhen === 'context'
  const warning = automatic ? (compactAt / 100) * 0.875 : compactAt / 100
  const level =
    !automatic && share >= 0.9 ? 'danger' : share >= warning ? 'warning' : share >= 0.5 ? 'normal' : 'quiet'
  const percent = usage && size ? percentage(usage.used, size) : ''
  const label = session.compacting
    ? 'Compacting context'
    : session.compacted
      ? 'Context compacted'
      : percent
        ? percent + ' context used'
        : usage
          ? compactNumber(usage.used) + ' tokens used'
          : size
            ? compactNumber(size) + ' context window'
            : 'Context window'
  const state = limitless ? 'Limitless' : fullAccess ? 'Full Access' : permission?.value === 'read' ? 'Read Only' : 'Default'
  const usageTitle =
    usage && size
      ? `${count(usage.used)} of ${count(size)} context tokens used${usage.reported ? '' : ' · Estimated'}`
      : label
  const toggleHint = fullAccess ? 'Click to return to Default' : 'Click to toggle Read Only and Default'
  const holdHint = permission?.hint || 'Hold the context ring for 1.5 seconds to enable Full Access'
  const permissionTitle = permission
    ? `Permissions: ${state} · ${usageTitle} · ${toggleHint}. ${holdHint}. Right-click or press Shift+F10 for context details.`
    : label
  const ready = session.turns - (active?.compactedThrough || 0) >= 3 && !session.compacted
  return (
    <>
      <button
        ref={permissionButton}
        type="button"
        className={'icon usageButton' + (permission ? ' contextRingButton' : '')}
        data-full-hold={permission && !fullAccess ? '' : undefined}
        data-limitless-hold={
          permission?.canLimitless && !showingLimitless ? '' : undefined
        }
        data-limitless={showingLimitless || undefined}
        aria-label={permission ? 'Permissions: ' + state : label}
        aria-pressed={fullAccess || undefined}
        aria-disabled={permission?.holdDisabled || undefined}
        title={permissionTitle}
        data-level={level}
        aria-busy={!!session.compacting}
        disabled={permission?.disabled}
        onPointerDown={() => {
          startHold()
          window.dispatchEvent(new Event('closeModelMenu'))
          document.getElementById('context-window')?.hidePopover()
        }}
        onPointerUp={drainHold}
        onPointerCancel={() => {
          drainHold()
          holdStarted.current = null
        }}
        onKeyDown={(event) => {
          if (['Enter', ' '].includes(event.key) && !event.repeat) {
            startHold()
            window.dispatchEvent(new Event('closeModelMenu'))
            document.getElementById('context-window')?.hidePopover()
          }
          if (event.key === 'Escape') {
            drainHold()
            holdStarted.current = null
          }
          if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
            event.preventDefault()
            document.getElementById('context-window')?.showPopover()
          }
        }}
        onKeyUp={drainHold}
        onBlur={() => {
          drainHold()
          holdStarted.current = null
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          document.getElementById('context-window')?.showPopover()
        }}
        onClick={() => {
          if (!permission) {
            document.getElementById('context-window')?.showPopover()
            return
          }
          const elapsed =
            holdStarted.current === null ? 0 : performance.now() - holdStarted.current
          const held = elapsed >= holdDuration.current
          const earlyRelease = elapsed > 200 && !held
          holdStarted.current = null
          if (held || earlyRelease) return
          permission.choose(fullAccess ? 'edit' : permission.value === 'read' ? 'edit' : 'read')
        }}
      >
        <svg
          className="contextMeterArc"
          viewBox="0 0 48 48"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          <circle cx="24" cy="24" r="21" stroke="var(--line)" />
          <circle
            cx="24"
            cy="24"
            r="21"
            pathLength="100"
            strokeDasharray={(session.compacting ? 28 : share * 100) + ' 100'}
            transform="rotate(-90 24 24)"
          />
          <defs>
            <linearGradient id={holdGradient}>
              <stop stopColor="#3a0000" />
              <stop offset="0.7" stopColor="#ff1a1a" />
              <stop offset="1" stopColor="#fff1f1" />
            </linearGradient>
          </defs>
          <circle
            ref={holdCircle}
            className="contextHoldProgress"
            cx="24"
            cy="24"
            r="21"
            pathLength="100"
            strokeDasharray="100 100"
            strokeDashoffset="100"
            strokeLinecap="round"
            stroke={showingLimitless ? 'url(#' + holdGradient + ')' : 'var(--red)'}
            transform="rotate(-90 24 24)"
          />
        </svg>
        {permission && (
          <span className="contextPermissionIcon" aria-hidden="true">
            {showingLimitless ? (
              <LimitlessIcon />
            ) : fullAccess ? (
              <TriangleAlert />
            ) : permission.value === 'read' ? (
              <Eye />
            ) : (
              <Shield />
            )}
          </span>
        )}
      </button>
      <div id="context-window" className="menu" popover="auto" aria-label="Context window">
        <div className="contextSummary" data-level={level}>
          <div className="row">
            <button
              className="contextStatus"
              popoverTarget="context-window"
              popoverTargetAction="hide"
              onClick={status}
              aria-label="Chat status"
              title="Chat status and exact token counts"
            >
              Context <Info />
            </button>
            {percent && <span className="contextPercent">{percent} full</span>}
          </div>
          {percent ? (
            <div>
              <div
                className="contextBar"
                role="meter"
                aria-label="Context used"
                aria-valuemin={0}
                aria-valuemax={size}
                aria-valuenow={Math.min(usage.used, size)}
                aria-valuetext={count(usage.used) + ' of ' + count(size) + ' tokens'}
              >
                {share > 0 && <span className="contextUsed" style={{ flexGrow: share }} />}
                {share < 1 && <span style={{ flexGrow: 1 - share }} />}
                <i style={{ left: compactAt + '%' }} title={compactAt + '% of context'} />
              </div>
              <p title={count(usage.used) + ' of ' + count(size) + ' tokens'}>
                {short.format(usage.used)} of {short.format(size)} tokens
              </p>
              <p>
                {count(Math.max(0, size - usage.used))} remaining{usage.reported ? '' : ' · Estimated'}
              </p>
            </div>
          ) : (
            <p>
              {session.compacted
                ? 'Context compacted. Usage updates with the next request.'
                : usage
                  ? count(usage.used) + ' tokens used · Window unknown'
                  : size
                    ? short.format(size) + ' tokens · No usage reported yet'
                    : 'Window size not reported'}
            </p>
          )}
          {session.compacting ? (
            <p role="status">Compacting context…</p>
          ) : memoryOff ? (
            <p>Chat memory is off.</p>
          ) : enabled ? (
            <p>
              {automatic
                ? size
                  ? 'Context compacts automatically at ' + compactAt + '%.'
                  : 'Auto-compact needs a known window size.'
                : 'Context compacts after 8 turns.'}
            </p>
          ) : share >= compactAt / 100 ? (
            <p>{ready ? 'Compact or start a new chat to make room.' : 'Start a new chat to make room.'}</p>
          ) : null}
        </div>
        {active && (
          <div className="contextActions">
            {model && !active.memoryOff && (
              <button
                disabled={running || session.compacting || !ready}
                title={
                  !ready ? 'Keep the last two turns. Earlier messages are needed to compact.' : undefined
                }
                popoverTarget="context-window"
                popoverTargetAction="hide"
                onClick={compact}
              >
                <Minimize2 />
                Compact now
              </button>
            )}
            <button popoverTarget="context-window" popoverTargetAction="hide" onClick={fresh}>
              <MessageCirclePlus />
              New chat
            </button>
          </div>
        )}
      </div>
    </>
  )
}
export function ChatModelDetails({ model, context }) {
  if (!model) return null
  const usage = current(model, context)
  const specs = modelSpecs(model)
  const size = usage?.size || specs.context
  if (usage?.reported && usage.size !== specs.context) {
    specs.context = usage.size
    if (specs.maxInput > size) specs.maxInput = undefined
    if (specs.maxOutput > size) specs.maxOutput = undefined
  }
  return (
    <section className="chatModelFacts" aria-label="Selected model">
      <strong>{model.model}</strong>
      {usage && (
        <div className="contextReport">
          {size ? (
            <>
              <div className="row">
                <span className="grow">Context used</span>
                <strong>{percentage(usage.used, size)}</strong>
              </div>
              <progress aria-label="Context used" value={Math.min(size, usage.used)} max={size} />
              <div>
                {count(usage.used)} of {count(size)} tokens · {count(Math.max(0, size - usage.used))}{' '}
                remaining
              </div>
              <small>
                {usage.reported
                  ? 'Window reported by the provider'
                  : 'Estimated against the model’s listed window'}{' '}
                · Last model request
              </small>
            </>
          ) : (
            <div>{count(usage.used)} tokens in the last model request · Window unknown</div>
          )}
          {usage.cost && (
            <small>
              {usage.cost.amount.toFixed(4)} {usage.cost.currency}
            </small>
          )}
        </div>
      )}
      <Fields specs={specs} />
    </section>
  )
}
