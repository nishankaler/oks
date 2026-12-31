const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const {
  auth,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  UnauthorizedError,
} = require('@modelcontextprotocol/sdk/client/auth.js')
const {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
const { SSEClientTransport } = require('@modelcontextprotocol/sdk/client/sse.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
const {
  ToolListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ResourceUpdatedNotificationSchema,
  PromptListChangedNotificationSchema,
} = require('@modelcontextprotocol/sdk/types.js')
module.exports = {
  auth,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  UnauthorizedError,
  Server: require('@modelcontextprotocol/sdk/server/index.js').Server,
  StreamableHTTPServerTransport: require('@modelcontextprotocol/sdk/server/streamableHttp.js')
    .StreamableHTTPServerTransport,
  ListToolsRequestSchema: require('@modelcontextprotocol/sdk/types.js').ListToolsRequestSchema,
  CallToolRequestSchema: require('@modelcontextprotocol/sdk/types.js').CallToolRequestSchema,
  events: [
    ToolListChangedNotificationSchema,
    ResourceListChangedNotificationSchema,
    ResourceUpdatedNotificationSchema,
    PromptListChangedNotificationSchema,
  ],
  Client,
  StreamableHTTPClientTransport,
  StreamableHTTPError,
  SSEClientTransport,
  StdioClientTransport,
}
