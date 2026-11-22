/** Offline model-only example. Run: npm run demo:ai */
import { MockProvider, textTurn, TurnAssembler } from '@long/ai';

const provider = new MockProvider([textTurn('Hello from the model layer.')]);
const assembler = new TurnAssembler();
for await (const event of provider.stream({
  model: 'mock',
  messages: [{ role: 'user', content: 'Say hello.' }],
})) {
  assembler.push(event);
  if (event.type === 'text-delta') process.stdout.write(event.text);
}
console.log('\nAssembled response:', assembler.finish());
// No Agent, tool execution, session persistence or network required.
