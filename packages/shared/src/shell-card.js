import { t } from './i18n.js';

// Only translate diagnostics explicitly supplied by the shell runner. Older or
// truncated results have no reliable structure and remain verbatim.
const keys = new Set(['cleanup', 'timeout', 'aborted', 'exit', 'preview', 'limit', 'save', 'outputCleanup', 'outputStalled']);
export function codeCardContent(content, translate = t) {
  let code;
  try { code = JSON.parse(content); } catch { return content; }
  if (!code || (code.errorKey !== 'feedback.codeCleanup' && !code.outputGaps && !code.displayTruncated)) return content;
  const { errorKey, ...output } = code;
  if (errorKey === 'feedback.codeCleanup') output.error = { ...output.error, message: translate(errorKey) };
  const offset = output.outputGaps?.stderr;
  if (Number.isSafeInteger(offset) && offset >= 0 && typeof output.stderr === 'string') {
    output.stderr = output.stderr.slice(0, offset) + '\n' + translate('feedback.shellGap') + '\n' + output.stderr.slice(offset + '\n[... output omitted ...]\n'.length);
  }
  delete output.outputGaps;
  if (output.displayTruncated) output.warning = translate('feedback.displayTruncated');
  return JSON.stringify(output, null, 2);
}

export function shellCardContent(content, translate = t) {
  let shell;
  try { shell = JSON.parse(content); } catch { return content; }
  if (!Array.isArray(shell?.warningParts) || !shell.warningParts.length || !shell.warningParts.every(part => keys.has(part?.key))) return content;
  const { warningParts, outputGaps, ...output } = shell;
  // Offsets come from the runner, never from searching process output.
  for (const stream of ['stdout', 'stderr']) {
    const offset = outputGaps?.[stream];
    if (Number.isSafeInteger(offset) && offset >= 0 && typeof output[stream] === 'string') {
      const markerLength = '\n[... output omitted ...]\n'.length;
      output[stream] = output[stream].slice(0, offset) + '\n' + translate('feedback.shellGap') + '\n' + output[stream].slice(offset + markerLength);
    }
  }
  output.warning = warningParts.map(part => translate(`feedback.shell_${part.key}`, part.options)).join(' ');
  return JSON.stringify(output, null, 2);
}
