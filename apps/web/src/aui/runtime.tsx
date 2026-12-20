import type { ReactNode } from 'react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';

/**
 * Long owns every message; assistant-ui only renders them.
 * Sending, editing and reloading stay on Long's channel API.
 */
export function LongThreadRuntime({
  messages,
  running,
  children,
}: {
  messages: readonly ThreadMessageLike[];
  running: boolean;
  children: ReactNode;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    convertMessage: (message) => message,
    isRunning: running,
    onNew: async (_message: AppendMessage) => {
      /* Long's composer submits through its own channel. */
    },
  });
  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>;
}
