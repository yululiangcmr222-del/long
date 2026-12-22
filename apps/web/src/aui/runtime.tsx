import { useEffect, type ReactNode, type RefObject } from 'react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  useThreadViewportStore,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';

function LongViewport({ viewport }: { viewport: RefObject<HTMLDivElement | null> }) {
  const store = useThreadViewportStore();
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const state = store.getState();
    const unregisterElement = state.registerViewportElement(element);
    const handle = state.registerViewport();
    const updateHeight = () => handle.setHeight(element.clientHeight);
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(element);
    window.addEventListener('resize', updateHeight);
    return () => {
      window.removeEventListener('resize', updateHeight);
      observer.disconnect();
      handle.unregister();
      unregisterElement();
    };
  }, [store, viewport]);
  return null;
}

/**
 * Long owns every message; assistant-ui only renders them.
 * Sending, editing and reloading stay on Long's channel API.
 */
export function LongThreadRuntime({
  messages,
  running,
  viewport,
  children,
}: {
  messages: readonly ThreadMessageLike[];
  running: boolean;
  /** Long's own scroll container, registered with assistant-ui's viewport state. */
  viewport?: RefObject<HTMLDivElement | null>;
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
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {viewport && <LongViewport viewport={viewport} />}
      {children}
    </AssistantRuntimeProvider>
  );
}
