import { CodeContext } from './code-context'
import { LanguageTools } from './language-tools'
import { ProjectDebug } from './project-debug'
import { ProjectReplace } from './project-replace'
import {
  BookOpen,
  Search,
  Braces,
  Bug,
  CodeXml,
  Replace,
  FlaskConical,
  Kanban,
  MessagesSquare,
  TriangleAlert,
} from 'lucide-react'
import { Modal } from './ui'
import { Knowledge } from './knowledge'
import { TaskBoard } from './task-board'
import { ProjectTools } from './project-tools'
import { ReviewNotes } from './review-notes'

const pages = [
  ['tasks', Kanban, 'Tasks', 'Plan work and run agents'],
  ['codebase', Search, 'Ask the codebase', 'Find and select source excerpts for your question'],
  ['knowledge', BookOpen, 'Knowledge', 'Project wiki, notes and playbooks'],
  ['symbols', Braces, 'Symbols', 'Jump to a declaration'],
  ['language', CodeXml, 'Language tools', 'Definitions, references and diagnostics'],
  ['replace', Replace, 'Replace in project', 'Preview and undo a batch of changes'],
  ['debug', Bug, 'Node debugger', 'Set breakpoints and step through JavaScript'],
  ['tests', FlaskConical, 'Tests & tasks', 'Run a test or project script'],
  ['problems', TriangleAlert, 'Problems', 'Inspect build and test failures'],
  ['review-notes', MessagesSquare, 'Review notes', 'Discuss changes and draft feedback'],
]
export function isProjectTool(name) {
  return name === 'project-tools' || pages.some(([id]) => id === name)
}

export function ProjectHub({ dialog, modal, models, preferred, open, languageTarget, ...props }) {
  if (dialog === 'codebase') return <CodeContext {...props} />
  if (dialog === 'language') return <LanguageTools {...props} initial={languageTarget} />
  if (dialog === 'debug') return <ProjectDebug {...props} />
  if (dialog === 'replace') return <ProjectReplace {...props} />
  if (dialog === 'tasks') return <TaskBoard {...props} {...{ models, preferred, open }} />
  if (dialog === 'knowledge') return <Knowledge {...props} />
  if (dialog === 'review-notes') return <ReviewNotes {...props} />
  if (dialog !== 'project-tools') return <ProjectTools {...props} initial={dialog} />
  return (
    <Modal title="Project tools" close={props.close}>
      <p className="sub">{props.project.name}</p>
      {pages.map(([id, Glyph, title, description]) => (
        <button key={id} className="row entry full left" onClick={() => modal(id)}>
          <Glyph />
          <span className="grow">
            <strong>{title}</strong>
            <small>{description}</small>
          </span>
          <kbd>/{id}</kbd>
        </button>
      ))}
    </Modal>
  )
}
