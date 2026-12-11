/** Translation is presentation only: failures must use the caller's fallback. */
export function tryTranslate(
  translate: ((key: string, options?: Record<string, unknown>) => string) | undefined,
  key: string,
  options?: Record<string, unknown>,
): string | undefined {
  try {
    const text = translate?.(key, options);
    return typeof text === 'string' && text !== key ? text : undefined;
  } catch {
    return undefined;
  }
}
