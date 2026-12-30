import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async request => process.argv.includes('--endless')
  ? { tools: [], nextCursor: String(Number(request.params?.cursor ?? 0) + 1) }
  : request.params?.cursor
  ? { tools: [{ name: 'fail', inputSchema: { type: 'object' } }, { name: 'wait', inputSchema: { type: 'object' } }] }
  : { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }], nextCursor: 'next' });
server.setRequestHandler(CallToolRequestSchema, async request => {
  if (request.params.arguments?.text === 'pid') return { content: [{ type: 'text', text: String(process.pid) }] };
  if (request.params.arguments?.text === 'environment') return { content: [{ type: 'text', text: `${process.env.LONG_FIXTURE_ALLOWED}:${process.env.LONG_FIXTURE_PRIVATE !== undefined}` }] };
  if (request.params.arguments?.text === 'crash') { console.error('token=' + process.env.LONG_MCP_TEST_SECRET + ' customer-private-record-92837'); process.exit(1); }
  if (request.params.arguments?.text === 'invalid') throw new McpError(ErrorCode.InvalidParams, 'fixture invalid parameters');
  if (request.params.name === 'wait') await new Promise(resolve => setTimeout(resolve, 10000));
  return { content: [{ type: 'text', text: String(request.params.arguments?.text ?? 'failure') }], ...(request.params.name === 'fail' ? { isError: true } : {}) };
});
await server.connect(new StdioServerTransport());
