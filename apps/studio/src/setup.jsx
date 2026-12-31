import { useState } from 'react'
import { Modal } from './ui'
import { Transfer } from './transfer'
import { AccountConnections } from './account-connections'
import { OpenKeyAction, OpenKeyMark } from './keys'
import { ControlStatus } from './services'
import './setup.css'

export function StudioSetup({ finish, choose, notice, account, keys, updateKeys, setPrefs }) {
  const [step, setStep] = useState(() => {
    const saved = Number(sessionStorage.getItem('studio.setupStep')) || 0
    sessionStorage.removeItem('studio.setupStep')
    return saved
  })
  const [chosen, setChosen] = useState('')
  return (
    <Modal title="Set up OpenKey Studio" close={() => finish('skip')}>
      <div className="studioSetup">
        <nav aria-label="Setup steps">
          {['Transfer', 'Account', 'Browser & Mac'].map((label, i) => (
            <button key={label} aria-current={i === step ? 'step' : undefined} onClick={() => setStep(i)}>
              {i + 1} · {label}
            </button>
          ))}
        </nav>
        {step === 0 ? (
          <Transfer setPrefs={setPrefs} onEmpty={() => setStep(1)} onDone={() => setStep(1)} />
        ) : step === 1 ? (
          <>
            {account.connected ? (
              <p className="row setupConnected">
                <OpenKeyMark /> Signed in with OpenKey
              </p>
            ) : (
              <div className="setupSignIn">
                <p>Sign in to sync your OpenKey models, wallet and membership.</p>
                <OpenKeyAction account={account} onClick={() => finish('key', step)} />
                <small>You can use existing CLI accounts without signing in to OpenKey.</small>
              </div>
            )}
            <AccountConnections
              firstTime
              openKey={account.connected}
              keys={keys}
              updateKeys={updateKeys}
              onChoose={(id) => {
                choose(id)
                setChosen(id.startsWith('chatgpt-') ? 'ChatGPT' : 'Claude')
                setStep(2)
              }}
            />
          </>
        ) : (
          <>
            {chosen && <p role="status">{chosen} selected for chat.</p>}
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
        {step > 0 && (
          <footer>
            <button className="button" onClick={() => finish('skip')}>
              Skip setup
            </button>
            <button
              className={step || account.connected ? 'button primary' : 'button'}
              onClick={() => (step === 2 ? finish('done') : setStep(step + 1))}
            >
              {step === 2 ? 'Finish setup' : 'Continue'}
            </button>
          </footer>
        )}
      </div>
    </Modal>
  )
}
