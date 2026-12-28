// Local command templates only. No installs or version probes, and no execution on discovery.
const presets = [
  { id: 'agy', name: 'Antigravity', args: ['acp'] },
  { id: 'copilot', name: 'GitHub Copilot', args: ['--acp', '--stdio'] },
  { id: 'kiro-cli', name: 'Kiro', args: ['acp', '--agent-engine=v3', '--auth-method=cli'] },
  { id: 'opencode', name: 'OpenCode', args: ['acp'] },
  { id: 'fx', name: 'fx', args: ['acp'] },
  { id: 'pi-acp', name: 'Pi ACP', args: [] },
  { id: 'claude-agent-acp', name: 'Claude Agent ACP', args: [] },
]
module.exports = { presets }
