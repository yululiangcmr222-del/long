// Adapted from pi-web 0.15.0 FileIcons.tsx (MIT); licenses are in icons/.
const extensions = {
  ts: 'typescript', tsx: 'typescript-react', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript-react',
  py: 'python', json: 'json', jsonl: 'json', css: 'css', less: 'css', scss: 'sass', html: 'html', htm: 'html',
  md: 'markdown', mdx: 'markdown', yaml: 'yaml', yml: 'yaml', toml: 'toml', sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'bash',
  rs: 'rust', go: 'go', sql: 'database', graphql: 'graphql', gql: 'graphql', tf: 'terraform', hcl: 'terraform', docx: 'ms-word', pdf: 'pdf', lock: 'lock',
};
export function fileIcon(name, directory = false) {
  name = name.toLowerCase();
  let icon = extensions[name.split('.').pop()] || '_file';
  if (directory) icon = '_folder';
  else if (name === 'dockerfile' || name.startsWith('dockerfile.')) icon = 'docker';
  else if (name === '.env' || name.startsWith('.env.')) icon = 'env';
  else if (['.gitignore', '.gitattributes', '.gitmodules'].includes(name)) icon = 'git';
  else if (name === 'package-lock.json') icon = 'npm-lock';
  return `/icons/catppuccin/latte/${icon}.svg`;
}
