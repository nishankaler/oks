const builtin = require('./studio-agents.json')
const agentNames = Object.fromEntries(builtin.map((agent) => [agent.id, agent.name]))

module.exports = { builtin, agentNames }
