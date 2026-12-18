// Pages count visible prompts, not model steps. Keep any leading context on page zero.
export function pageStarts(messages: readonly {role:string; internal?:boolean}[]): number[] {
  const starts: number[] = [];
  let count = 0;
  let nextStart = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== 'user' || message.internal) continue;
    if (count === 20) {
      starts.push(nextStart);
      count = 0;
    }
    nextStart = i;
    count++;
  }
  starts.push(0);
  return starts.reverse();
}
