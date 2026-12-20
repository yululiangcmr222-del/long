/**
 * Disclosure state for tool groups, tool items and reasoning.
 * Kept outside React so folds survive message remounts and session switches,
 * mirroring the previous `expanded` set in History.
 */
const open = new Set<string>();

export const folds = {
  isOpen(key: string): boolean {
    return open.has(key);
  },
  set(key: string, value: boolean): void {
    if (value) open.add(key);
    else open.delete(key);
  },
};
