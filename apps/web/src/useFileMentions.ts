import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { api } from './api';
import { mentionAt, mentionText } from './mentions';

export type MentionEntry = { name: string; directory: boolean };

type State = { open: boolean; loading: boolean; entries: MentionEntry[]; error?: string; truncated?: boolean; active: number };
const CLOSED: State = { open: false, loading: false, entries: [], active: 0 };

export function useFileMentions({
  inputRef,
  workspaceId,
  setValue,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  workspaceId?: string;
  setValue: (value: string) => void;
}) {
  const [state, setState] = useState<State>(CLOSED);
  const version = useRef(0);
  const lookup = useRef<AbortController | undefined>(undefined);
  const tokenRef = useRef<ReturnType<typeof mentionAt>>(null);
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;

  const close = useCallback(() => {
    version.current++;
    lookup.current?.abort();
    lookup.current = undefined;
    tokenRef.current = null;
    setState(CLOSED);
  }, []);

  const request = useCallback(async (value: string, caret: number) => {
    const token = mentionAt(value, caret);
    const workspace = workspaceRef.current;
    const ticket = ++version.current;
    if (!token || !workspace) {
      close();
      return;
    }
    lookup.current?.abort();
    const controller = new AbortController();
    lookup.current = controller;
    tokenRef.current = token;
    setState({ open: true, loading: true, entries: [], active: 0 });
    try {
      const data = await api<{ entries: MentionEntry[]; truncated?: boolean }>(
        `/api/workspace-files?${new URLSearchParams({ workspaceId: workspace, path: token.path, query: token.query })}`,
        { signal: controller.signal },
      );
      if (ticket !== version.current || workspace !== workspaceRef.current) return;
      setState({ open: true, loading: false, entries: data.entries, truncated: data.truncated, active: 0 });
    } catch (error) {
      if (ticket === version.current) setState({ open: true, loading: false, entries: [], error: (error as Error).message, active: 0 });
    } finally {
      if (ticket === version.current) lookup.current = undefined;
    }
  }, [close]);

  useEffect(() => () => {
    version.current++;
    lookup.current?.abort();
  }, []);

  const choose = useCallback((entry: MentionEntry) => {
    const textarea = inputRef.current;
    if (!textarea) return;
    const token = mentionAt(textarea.value, textarea.selectionStart);
    if (!token || JSON.stringify(token) !== JSON.stringify(tokenRef.current)) {
      close();
      return;
    }
    const path = token.path + entry.name;
    const replacement = mentionText(path, entry.directory, token.quoted);
    const caret = textarea.selectionStart;
    const end = caret + (token.quoted && textarea.value[caret] === '"' ? 1 : 0);
    const next = textarea.value.slice(0, token.start) + replacement.text + textarea.value.slice(end);
    const nextCaret = token.start + replacement.caret;
    setValue(next);
    requestAnimationFrame(() => {
      const element = inputRef.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(nextCaret, nextCaret);
      if (entry.directory) void request(next, nextCaret);
      else close();
    });
  }, [inputRef, setValue, close, request]);

  const setActive = useCallback((active: number) => setState((previous) => ({ ...previous, active })), []);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!state.open || event.nativeEvent.isComposing) return false;
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) return false;
    if (event.key === 'Tab' && !state.entries.length) {
      close();
      return false;
    }
    event.preventDefault();
    if (event.key === 'Escape') {
      close();
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      const entry = state.entries[state.active];
      if (entry) choose(entry);
      return true;
    }
    if (state.entries.length) {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setState((previous) => ({ ...previous, active: (previous.active + step + previous.entries.length) % previous.entries.length }));
    }
    return true;
  }, [state, close, choose]);

  return {
    state,
    lookup: (value: string, caret: number) => { void request(value, caret); },
    choose,
    setActive,
    close,
    handleKeyDown,
  };
}
