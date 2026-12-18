import { createChatServer } from '../../packages/host/src/chat-server.ts';
import { MockProvider, toolCallTurn } from '@long/ai';

const provider = new MockProvider([toolCallTurn([{ name: 'write', arguments: { path: 'effects.txt', content: 'once\n', mode: 'append' } }]), async () => {
  process.send('tool-returned');
  await new Promise(() => {});
}]);
const server = createChatServer({ dataDir: process.argv[2], provider, restrictedMode: true, model: 'mock' });
await server.ready;
server.listen(0, '127.0.0.1', () => process.send(server.address().port));
