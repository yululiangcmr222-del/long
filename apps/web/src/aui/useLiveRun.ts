import { useLayoutEffect, useMemo, useRef } from 'react';
import { previewTail } from '../preview-tail';
import { toolBatch } from '../tool-batch';
import type { ChatEvent } from '../stream';
import { applyEvent, useChannel, type Channel, type Run } from '../runs';
import type { Snapshot } from '../api';

export type LiveRun = { run: Run; truncated: boolean };

/**
 * Resolves the in-flight run: the locally streamed run when this tab owns it,
 * otherwise a replay of the server preview (delta-tail aware).
 */
export function useLiveRun(channel: Channel, snapshot: Snapshot): LiveRun | undefined {
  const local = useChannel(channel, channel.current);
  const preview = snapshot.activeRun?.preview;
  const id = local?.runId ?? snapshot.activeRun?.runId;
  const previous = useRef<{ id: string; events: ChatEvent[]; run: Run } | null>(null);

  const run = useMemo(() => {
    if (local) return local;
    const prior = previous.current;
    const events = preview?.events ?? [];
    const tail = prior && id ? previewTail(prior, { id, events }) : null;
    if (prior && tail?.length === 0) return prior.run;
    const replay: Run = prior && tail
      ? {
          ...prior.run,
          progress: prior.run.progress && {
            ...prior.run.progress,
            pending: new Map(prior.run.progress.pending),
            returned: new Set(prior.run.progress.returned),
          },
        }
      : {
          runId: id,
          prompt: typeof preview?.input.displayContent === 'string' ? preview.input.displayContent : preview?.input.content ?? '',
          images: preview?.input.images?.filter((x): x is string => typeof x === 'string'),
          attachmentNames: preview?.input.attachmentNames,
          text: '',
          reasoning: '',
        };
    const batch = toolBatch(replay.tools);
    for (const event of tail ?? events) applyEvent(replay, event, batch);
    return replay;
  }, [local, preview, id]);

  useLayoutEffect(() => {
    previous.current = !local && id && preview ? { id, events: preview.events, run } : null;
  }, [id, preview, local, run]);

  if (!local && !preview) return undefined;
  return { run, truncated: !local && !!preview?.truncated };
}
