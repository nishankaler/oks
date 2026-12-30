import { useState } from 'react'
import { Modal } from './ui'
import { AccountConnections } from './account-connections'
import { OpenKeyAction, OpenKeyMark } from './keys'
import { ControlStatus } from './services'
import './setup.css'

export function StudioSetup({ finish, choose, notice, account, keys, updateKeys }) {
  const [step, setStep] = useState(0)
  const [chosen, setChosen] = useState('')
  return (
    <Modal title="Set up OpenKey Studio" close={() => finish('skip')}>
      <div className="studioSetup">
        <nav aria-label="Setup steps">
          {['Account', 'Browser & Mac'].map((label, i) => (
            <button key={label} aria-current={i === step ? 'step' : undefined} onClick={() => setStep(i)}>
              {i + 1} · {label}
            </button>
          ))}
        </nav>
        {step === 0 ? (
          <>
            {account.connected ? (
              <p className="row setupConnected">
                <OpenKeyMark /> Signed in with OpenKey
              </p>
            ) : (
              <div className="setupSignIn">
                <p>Sign in to sync your OpenKey models, wallet and membership.</p>
                <OpenKeyAction account={account} onClick={() => finish('key')} />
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
                setStep(1)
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
        <footer>
          <button className="button" onClick={() => finish('skip')}>
            Skip setup
          </button>
          <button
            className={step || account.connected ? 'button primary' : 'button'}
            onClick={() => (step ? finish('done') : setStep(1))}
          >
            {step ? 'Finish setup' : 'Continue'}
          </button>
        </footer>
      </div>
    </Modal>
  )
}
