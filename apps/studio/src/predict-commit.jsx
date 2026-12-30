import { useEffect, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { unsafe } from '../main/shared/text-safety.cjs'
import { cancelLocal, runLocal, usePredictPrefs } from './predict'
import { call, Icon, Spinner } from './ui'

export function DraftCommit({ project, repo = '', files, disabled, edit, fail, compact }) {
  const prefs = usePredictPrefs()
  const [pending, setPending] = useState(false)
  const active = useRef(null)
  const enabled = prefs.enabled && prefs.commit
  useEffect(() => {
    setPending(false)
    return () => {
      if (!active.current) return
      active.current = null
      cancelLocal('commit')
    }
  }, [enabled, disabled, project, repo, files.join('\0')])
  if (!enabled) return null

  async function draft() {
    fail('')
    setPending(true)
    const request = Symbol()
    active.current = request
    try {
      // Use the index even for partially staged files. Spread the budget across several patches.
      const paths = files.slice(0, 5)
      const patches = await Promise.all(
        paths.map(async (path) => {
          const diff = await call('diff', project, path, 'staged', repo)
          const lines = diff
            .slice(0, 16000)
            .split('\n')
            .filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line) && !unsafe(line))
            .join('\n')
          return (path + '\n' + lines).slice(0, 1500 / paths.length)
        })
      )
      if (active.current !== request) return
      const context = patches.join('\n') + '\n' + files.slice(5).join('\n').slice(0, 250)
      const result = await runLocal('commit', { context, text: 'Draft a commit subject.' }, 'commit')
      if (active.current !== request) return
      const subject = result.text.trim().split('\n')[0]
      if (!subject || unsafe(subject) || subject === 'NO_SUGGESTION')
        throw Error('Could not draft a commit message. Review the staged files and try again.')
      edit((value) => value || subject)
    } catch (error) {
      if (active.current === request) fail(error.message)
    } finally {
      if (active.current === request) {
        active.current = null
        setPending(false)
      }
    }
  }
  const title = files.length
    ? 'Draft a commit message locally from staged changes'
    : 'Stage changes to draft a commit message locally'
  const props = { title, disabled: pending || disabled || !files.length, onClick: draft }
  const icon = pending ? <Spinner /> : <Sparkles />
  if (compact) return <Icon {...props}>{icon}</Icon>
  return (
    <button type="button" className="button" {...props}>
      {icon}
      {pending ? 'Drafting…' : 'Draft locally'}
    </button>
  )
}
