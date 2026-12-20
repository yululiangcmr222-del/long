export type OutlineScroll = {
  pause(): void;
  allTurns?(): void;
  total?: number;
  seek?(ratio: number): void;
  turns?(signal: AbortSignal, after: number): Promise<{
    next?: number;
    items: Array<{ index: number; level?: string | number; label: string; jump(): void }>;
  }>;
};
