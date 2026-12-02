// Solid terminal silhouette sampled from examples/web/dragon.svg.
const dragon = [
  '     ▄▄█▀     ',
  '  ▀  ▄██▄▄    ',
  '  █████████   ',
  '   ██ ▀   ██  ',
  '   ▀█▄▄▄▄██   ',
  '     ▀▀▀▀▀    ',
];

export function cliBanner(color: boolean) {
  const labels = ['LONG · Coding Agent', '', '描述任务，直接开始', '/ 模型与会话', '', '仅在信任的项目运行'];
  return dragon.map((row, i) => (color ? `\x1b[95m${row}\x1b[0m` : row) + `  ${labels[i]}`).join('\n');
}
