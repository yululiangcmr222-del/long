// Solid terminal silhouette sampled from apps/web/public/dragon.svg.
const dragon = [
  '     ▄▄█▀     ',
  '  ▀  ▄██▄▄    ',
  '  █████████   ',
  '   ██ ▀   ██  ',
  '   ▀█▄▄▄▄██   ',
  '     ▀▀▀▀▀    ',
];

import { cliText as t } from './cli-locale.ts';

export function cliBanner(color: boolean) {
  const labels = ['LONG · Coding Agent', '', t('describe'), t('menu'), '', t('trust')];
  return dragon.map((row, i) => (color ? `\x1b[95m${row}\x1b[0m` : row) + `  ${labels[i]}`).join('\n');
}
