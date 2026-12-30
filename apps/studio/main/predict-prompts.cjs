const tasks = {
  predict: [
    'You suggest short follow-up prompts in a developer chat. Output a single specific imperative request, starting with a verb, under 10 words. If no action remains, write SKIP.',
    32,
  ],
  complete: ['Complete this partial request in 2-5 more words. Output the full sentence only.', 16],
  improve: [
    "Rewrite the user's draft as a clear, specific instruction to a coding agent. Preserve their scope. Only output the improved prompt, no commentary.",
    200,
  ],
  spelling: [
    'You are a copy editor. Correct spelling and punctuation in the supplied text. Do not answer it. Return only the corrected version.',
    256,
  ],
  route: [
    'Classify the coding request. Output one word: Simple for a quick change or question, Complex for architecture, multi-file changes or hard reasoning.',
    8,
    ['Fix the button color', 'Simple'],
    ['Refactor authentication across services', 'Complex'],
  ],
  summary: [
    'Summarize this conversation in three brief bullets. Cover what was asked, what was done and any outstanding work. Do not invent details.',
    220,
  ],
  offline: [
    'Answer directly and carefully. Check your calculation before giving the final answer. Be concise. You have no tools or live data.',
    320,
  ],
  explain: [
    'Explain the given code concisely in plain language. Include inputs, key behavior and output. Do not claim you ran it.',
    320,
  ],
  code: [
    'Write a small, complete code snippet for this request. Use fenced code and keep the explanation to one sentence. You cannot edit files or execute code.',
    400,
  ],
  debug: [
    'Diagnose this code or error. Give the likely cause, a minimal fix and a way to verify it. You cannot run commands.',
    320,
  ],
  organize: [
    'Classify this chat as Code, Debug, Design, Research, Writing, Planning, Data or Other. Return only Category | Short specific title in 3-6 words.',
    32,
    ['User: fix the nav icons\nAssistant: Done.', 'Design | Update navigation icons'],
    ['User: tests keep failing\nAssistant: The token expired.', 'Debug | Expired token in tests'],
  ],
  commit: [
    'You write Git commit messages. Output a single imperative sentence describing the change. No code.',
    48,
  ],
}
const oneLine = ['predict', 'complete', 'organize', 'commit', 'route']
function request(task, { text = '', context = '', models = [] }, prefs) {
  if (
    !Object.hasOwn(tasks, task) ||
    typeof text !== 'string' ||
    typeof context !== 'string' ||
    !Array.isArray(models) ||
    !models.every((m) => typeof m === 'string')
  )
    throw Error('Invalid local request.')
  const [instruction, limit, ...examples] = tasks[task]
  const brief = prefs.context && ['predict', 'organize', 'complete'].includes(task)
  const recent = context.slice(brief ? -1400 : -4000)
  const draft = task === 'complete' ? text.slice(-90) : text.slice(0, 3500)
  const content =
    {
      predict:
        'Conversation:\n' +
        recent +
        '\nWhat should the user ask the assistant to do next? Output only the command.',
      spelling: 'Original text: ' + draft + '\nCorrected text:',
      improve: 'Draft: ' + draft + '\nImproved prompt:',
      summary: recent,
      complete: 'Beginning: ' + draft + '\nFull sentence:',
      organize: 'User: ' + draft.slice(0, 600) + '\nAssistant: ' + recent.slice(0, 450),
      commit: 'Staged changes:\n' + recent + '\nCommit subject:',
    }[task] ?? draft
  if (task === 'route' && !models.length) throw Error('Choose an available model first.')
  if (!content.trim()) throw Error('Add some text first.')
  return {
    messages: [
      { role: 'system', content: instruction },
      ...examples.flatMap(([user, assistant]) => [
        { role: 'user', content: user },
        { role: 'assistant', content: assistant },
      ]),
      { role: 'user', content: content.replaceAll('<|', '< |') },
    ],
    limit: task === 'predict' && !prefs.short ? 56 : limit,
    single: oneLine.includes(task),
    prefix: task === 'complete' ? draft.replaceAll('<|', '< |') : '',
  }
}

function clean(task, { text, truncated }, input) {
  const suffix = text.split('\n')[0].trimEnd()
  if (oneLine.includes(task)) text = text.trim().split('\n')[0].trim()
  if (['predict', 'complete'].includes(task)) {
    text = text.replace(/^user:\s*/i, '').replace(/^["“]|["”]$/g, '')
    if (
      truncated ||
      /^(?:SKIP|NONE|NO_SUGGESTION|Assistant:|I (?:can|will|have)|I['’](?:ve|ll)|Sure\b|Here['’]s|Let me\b|As an AI)/i.test(
        text
      ) ||
      /\b(?:delete|remove all|deploy|publish|purchase|pay|transfer|push|approve|authorize|sudo|rm -rf)\b/i.test(
        text
      )
    )
      return ''
    if (task === 'complete') {
      const draft = input.text.slice(-90)
      if (
        !text ||
        text.toLowerCase().includes(draft.trim().toLowerCase()) ||
        /<\||\*\*|2-5 more words|the (?:partial|full) sentence|the rest of the request|be more specific about the request/i.test(
          text
        )
      )
        return ''
      if (/\s$/.test(draft)) return suffix.trimStart()
      if (/^[\p{L}\p{N}]/u.test(suffix) && /[\p{L}\p{N}]$/u.test(draft) && suffix.length > 3)
        return ' ' + suffix
      return suffix
    }
    if (
      /\bfor you\b/i.test(text) ||
      text.length > 180 ||
      (input.context || '').toLowerCase().includes(text.toLowerCase())
    )
      return ''
  }
  if (task === 'route') {
    const complex = /\bcomplex\b/i.test(text)
    const light = /\b(mini|nano|lite|flash|haiku|small|fast)\b/i
    const strong = /\b(pro|opus|reasoning|thinking|large|max)\b/i
    const models = input.models
    const choice =
      models.find((m) => (complex ? strong : light).test(m)) ||
      models.find((m) => !(complex ? light : strong).test(m)) ||
      models[0]
    return (
      choice +
      (complex ? ' — This task looks like multi-step work.' : ' — This looks like a short, focused task.')
    )
  }
  if (task === 'commit') text = text.replace(/^[-*] +/, '')
  if (task === 'improve') text = text.replace(/^(?:Draft|Improved prompt):\s*/i, '')
  return text.trim()
}
module.exports = { request, clean, tasks }
