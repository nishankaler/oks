import { useState } from 'react'
import { Clipboard, MessageSquarePlus } from 'lucide-react'
import { Modal, call, useLoad } from './ui'

export function Triage({ close, insert, notice }) {
  const [symptom, describe] = useState(''),
    [steps, reproduce] = useState(''),
    [expected, expect] = useState('')
  const [include, toggle] = useState(false)
  const snapshot = useLoad(() => call('metrics'))
  const info = snapshot.data
  const summary = info
    ? [
        'OpenKey Studio ' + info.version + ' on macOS',
        include &&
          [
            'Running replies ' + info.running,
            'Pending approvals ' + info.approvals,
            'Terminals ' + info.terminals,
            'Memory ' + info.memoryMB + ' MB',
            'Uptime ' + info.uptime + ' seconds',
          ].join(' · '),
        include &&
          info.events.length &&
          'Recent activity, oldest first\n' +
            info.events
              .slice(-15)
              .map((row) => row.method)
              .join(' → '),
      ]
        .filter(Boolean)
        .join('\n')
    : 'OpenKey Studio on macOS'
  const report = [
    summary,
    symptom.trim() && 'Observed\n' + symptom.trim(),
    steps.trim() && 'Steps to reproduce\n' + steps.trim(),
    expected.trim() && 'Expected\n' + expected.trim(),
  ]
    .filter(Boolean)
    .join('\n\n')
  const prompt =
    'Help me troubleshoot OpenKey Studio. Identify what the evidence supports, give me a short way to reproduce it, and suggest the smallest safe fix. Ask before reading logs or making changes. Keep any issue report in this chat.\n\n' +
    report
  return (
    <Modal title="Troubleshoot Studio" close={close}>
      <label>
        What went wrong?
        <textarea
          autoFocus
          aria-label="Problem description"
          value={symptom}
          onChange={(e) => describe(e.target.value)}
          rows={3}
          maxLength={4000}
          placeholder="Describe what you saw or paste the error…"
        />
      </label>
      <label>
        Steps to reproduce
        <textarea
          value={steps}
          onChange={(e) => reproduce(e.target.value)}
          rows={2}
          maxLength={4000}
          placeholder="What did you do just before it happened?"
        />
      </label>
      <label>
        What did you expect?
        <input value={expected} onChange={(e) => expect(e.target.value)} maxLength={1200} />
      </label>
      <label className="row">
        <input
          type="checkbox"
          disabled={!info}
          checked={include}
          onChange={(e) => toggle(e.target.checked)}
        />
        Include app counters and recent event types
      </label>
      <small>{summary}</small>
      <p>
        Remove private details first. You can edit the draft before sending. Nothing is posted to GitHub.
      </p>
      <div className="row footer">
        <button
          className="button"
          disabled={!symptom.trim()}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(report)
              notice('Issue report copied.')
            } catch (e) {
              notice(e.message, true)
            }
          }}
        >
          <Clipboard />
          Copy Report
        </button>
        <button className="button primary" disabled={!symptom.trim()} onClick={() => insert(prompt)}>
          <MessageSquarePlus />
          Add to Draft
        </button>
      </div>
    </Modal>
  )
}
