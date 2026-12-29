import { useState } from 'react'
import { Modal } from './ui'
import { ChatGPTPanel } from './chatgpt-account'
import { ControlStatus } from './services'
import './setup.css'

export function StudioSetup({ finish, choose, notice, saved, start }) {
  const [step, setStep] = useState(start)
  const [chosen, setChosen] = useState(false)
  return (
    <Modal title="Set up OpenKey Studio" close={() => finish('skip')}>
      <div className="studioSetup">
        <nav aria-label="Setup steps">
          {['Model', 'Browser & Mac'].map((label, i) => (
            <button key={label} aria-current={i === step ? 'step' : undefined} onClick={() => setStep(i)}>
              {i + 1} · {label}
            </button>
          ))}
        </nav>
        {step === 0 ? (
          <>
            <p>
              {saved
                ? 'Keep your current model or connect another one.'
                : 'Choose how to connect. You can also do this later in Settings → Account.'}
            </p>
            <ChatGPTPanel
              onChoose={(id) => {
                choose(id)
                setChosen(true)
                setStep(1)
              }}
            />
            <button className="button full" onClick={() => finish('key')}>
              Connect an OpenKey account
            </button>
          </>
        ) : (
          <>
            {chosen && <p role="status">ChatGPT selected for chat.</p>}
            <p>
              Browsing works without Mac access. Both permissions below are optional. Turn on only the
              features you want.
            </p>
            <ControlStatus notice={notice} />
            <small>
              Use /browser for a website or /computer for this Mac. Review each action before allowing it.
              If macOS asks you to reopen Studio, session-only sign-in will end.
            </small>
          </>
        )}
        <footer>
          <button className="button" onClick={() => finish('skip')}>
            Skip setup
          </button>
          <button className="button primary" onClick={() => (step ? finish('done') : setStep(1))}>
            {step ? 'Finish setup' : 'Continue'}
          </button>
        </footer>
      </div>
    </Modal>
  )
}
