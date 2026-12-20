import { TextMessagePartProvider } from '@assistant-ui/core/react';
import { MarkdownText } from '../components/assistant-ui/markdown-text';
import { TextWindow } from '../TextWindow';

/** Text part renderer: official assistant-ui Markdown Element over backend text. */
export function LongText({ text, live }: { text: string; live?: boolean }) {
  if (!text) return null;
  if (text.length > 32768) return <TextWindow text={text} format={(value) => <LongText text={value} />} />;
  return (
    <TextMessagePartProvider text={text} isRunning={!!live}>
      <MarkdownText />
    </TextMessagePartProvider>
  );
}
