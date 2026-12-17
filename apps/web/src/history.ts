import { pageStarts } from '../../../examples/history-pages.ts';
export { pageStarts };

export interface HistoryMessage {
  role: string;
  content: string;
  displayContent?: string;
  attachmentNames?: string[];
  steering?: {id:string;applied:boolean};
  internal?: boolean;
  images?: unknown[];
  imageSlots?: number[];
  imageIdentities?: Record<number,string>;
  reasoning?: string;
  toolCalls?: { id: string; name: string; arguments?: unknown }[];
  toolCallId?: string;
  durationMs?: number;
  isError?: boolean;
}

export function recentStart(messages: readonly HistoryMessage[]): number {
  return pageStarts(messages).at(-1)!;
}
