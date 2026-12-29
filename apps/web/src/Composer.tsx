import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '@long/shared/i18n';
import { api, type Snapshot } from './api';
import { prepareImage } from './image-upload';
import { capabilities } from './capabilities';
import { useChannel, type Channel, type DraftFile } from './runs';
import { Photo } from './Media';
import { parseSkillCommand } from '@long/shared';
import { useSkillPicker } from './useSkillPicker';
import { SkillButton, SkillLabel, SkillMenu } from './SkillPicker';
import { useFileMentions } from './useFileMentions';
import { fileIcon } from './shared/file-icons.js';
import { ArrowUp, Plus, TriangleAlertIcon } from 'lucide-react';
import { Button } from './components/ui/button';
import { Alert, AlertDescription, AlertTitle } from './components/ui/alert';
import { MessageQueue } from './components/assistant-ui/elements/message-queue';
import { cn } from './lib/utils';

let nextDraftFile = 0;
type Props = { channel: Channel; snapshot: Snapshot };

function Recovery({ channel, snapshot }: Props) {
  const recovery = useChannel(channel, channel.recovery);
  const blocked = snapshot.blockedRun;
  const saving = recovery?.pending;
  const error = recovery && recovery.runId === blocked?.runId ? recovery.error : undefined;
  if (!blocked) return null;
  const { recoveryAction: action, runId } = blocked;
  const outcomeUnknown = blocked.reason === 'outcome-unknown';
  const hint = blocked.toolHint;
  const review = action === 'acknowledge';
  async function recover() {
    if (saving || channel.busy() || !confirm(t(review ? 'feedback.confirmReview' : 'feedback.confirmSave'))) return;
    if (action === 'retry-save' || action === 'acknowledge') await channel.recover(runId, action);
  }
  return (
    <Alert variant="destructive" className="reader-recovery mx-auto mb-2 w-full max-w-[var(--max-width)] [overflow-wrap:anywhere]">
      <TriangleAlertIcon aria-hidden="true" />
      <AlertTitle>{t(outcomeUnknown ? 'reader.reviewTitle' : 'reader.saveTitle')}</AlertTitle>
      <AlertDescription className="min-w-0 gap-1.5">
        <p className="m-0 text-xs leading-relaxed">{t(outcomeUnknown ? 'reader.reviewSummary' : 'reader.saveSummary')}</p>
        <div className="reader-recovery-row flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-0">
            {hint && (
              <details className="reader-recovery-details text-xs text-muted-foreground">
                <summary>{t('reader.recoveryDetails')}</summary>
                <p className="m-0 max-h-[16vh] overflow-auto">
                  {t('feedback.lastTool', { hint: typeof hint === 'string' ? hint : t(hint.phase === 'requested' ? 'feedback.batchRequested' : 'feedback.batchReturned', { step: hint.step, batch: hint.batch }) })}
                </p>
              </details>
            )}
          </div>
          {(review || action === 'retry-save') && (
            <Button type="button" variant="outline" size="sm" className="h-8 flex-none px-3 text-[13px]" data-reader-recover disabled={saving} onClick={() => void recover()}>
              {t(review ? 'reader.confirmReviewed' : 'feedback.retrySave')}
            </Button>
          )}
        </div>
        {error && <p className="reader-recovery-error m-0 max-h-[16vh] overflow-auto text-xs">{error}</p>}
      </AlertDescription>
    </Alert>
  );
}

function SteeringQueue({ channel, runId, sessionId, submitting, activePrompt, focus }: { channel: Props['channel']; runId: string; sessionId: string; submitting: boolean; activePrompt?: string; focus: () => void }) {
  const queue = useChannel(channel, channel.steeringQueue);
  const sending = useChannel(channel, () => channel.current()?.sendingContent);
  const livePrompt = useChannel(channel, () => channel.current()?.prompt);
  const [withdrawing, setWithdrawing] = useState<ReadonlySet<string>>(() => new Set());
  const [revision, refresh] = useState(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const visible = queue.runId === runId ? [...queue.items] : [];
  if (sending) visible.push({ content: sending });
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inflight = false;
    const isHidden = () => document.visibilityState === 'hidden';
    async function poll() {
      if (inflight || controller.signal.aborted || isHidden()) return;
      inflight = true;
      try {
        const version = channel.queueVersion();
        const result = await api<{ items: { id?: string; content: string }[] }>(`/api/runs/steering?${new URLSearchParams({ sessionId, runId })}`, { signal: controller.signal });
        if (!controller.signal.aborted) channel.reconcileSteering(runId, result.items, version);
      } catch { /* A failed read never implies withdrawal. */ } finally { inflight = false; }
      if (!controller.signal.aborted && !isHidden()) timer = setTimeout(poll, 4000);
    }
    function schedule() {
      clearTimeout(timer);
      timer = undefined;
      if (!isHidden()) void poll();
    }
    void poll();
    document.addEventListener('visibilitychange', schedule);
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', schedule); };
  }, [sessionId, runId, submitting, revision]);
  if (!visible.length) return null;
  return (
    <MessageQueue
      className="steering-queue mx-auto mb-2 w-full max-w-[var(--max-width)]"
      running={livePrompt || activePrompt || t('chat.running')}
      queued={visible.map((item, index) => ({
        id: item.id ?? `sending:${index}`,
        text: item.content,
        ...(!item.id && { pending: true }),
        ...(!!item.id && withdrawing.has(item.id) && { removing: true }),
      }))}
      onCancel={async id => {
        if (id.startsWith('sending:')) return;
        const item = visible.find(entry => entry.id === id);
        if (!item?.id || withdrawing.has(item.id)) return;
        setWithdrawing(previous => new Set(previous).add(item.id!));
        try {
          if (await channel.withdraw(runId, item.id, item.content)) focus();
        } finally {
          if (mounted.current) {
            setWithdrawing(previous => { const next = new Set(previous); next.delete(item.id!); return next; });
            refresh(n => n + 1);
          }
        }
      }}
    />
  );
}

export function Composer({ channel, snapshot, latest, options, before, submitHome, openSession }: Props & { latest: () => void; options: React.ReactNode; before?: React.ReactNode; submitHome?: () => void; openSession?: (id: string) => void }) {
  const message = useChannel(channel, () => channel.draft);
  // Keep an unfinished command editable until the separator after the name.
  const parsed = parseSkillCommand(message);
  const command = parsed?.task || /\s$/.test(message) ? parsed : undefined;
  const selectedSkill = command?.name;
  const draft = command?.task ?? message;
  const edit = (value: string) => channel.edit(selectedSkill ? `/skill:${selectedSkill} ${value}` : value);
  const picker = useRef<HTMLInputElement>(null);
  const images = useChannel(channel, () => channel.images);
  const files = useChannel(channel, () => channel.files);
  const loading = useChannel(channel, channel.uploading);
  const error = useChannel(channel, channel.uploadError);
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const workspaceId = snapshot.workspace?.id;
  const mentions = useFileMentions({ inputRef: input, workspaceId, setValue: edit });
  useEffect(() => { if (!workspaceId || snapshot.session.archivedAt) mentions.close(); }, [workspaceId, snapshot.session.archivedAt]);
  useEffect(() => {
    const active = panel.current?.querySelector<HTMLElement>('button.active');
    if (!active || !panel.current) return;
    const top = active.getBoundingClientRect().top - panel.current.getBoundingClientRect().top + panel.current.scrollTop;
    if (top < panel.current.scrollTop) panel.current.scrollTop = top;
    else if (top + active.offsetHeight > panel.current.scrollTop + panel.current.clientHeight) panel.current.scrollTop = top + active.offsetHeight - panel.current.clientHeight;
  }, [mentions.state.active, mentions.state.open]);
  async function attach(files: File[]) {
    if (!can.upload || !workspaceId || !channel.beginUpload()) return;
    let failure = '';
    let version = channel.submission().version;
    function checkDraft() {
      if (channel.submission().version !== version) throw Error(t('reader.uploadChanged'));
    }
    try {
      if (files.length + channel.files.length > 100) throw Error(t('reader.attachmentLimit'));
      for (const file of files) {
        const image = /^image\/(png|jpeg|webp|gif)$/.test(file.type);
        if (!file.size || file.size > 20 * 1024 * 1024) throw Error(t(image ? 'reader.imageSourceSize' : 'feedback.fileSize'));
        checkDraft();
        if (channel.busy()) break;
        let preview: string | undefined;
        let previewError = '';
        if (image) {
          try { preview = (await prepareImage(file)).url; } catch (e) { previewError = e instanceof Error ? e.message : String(e); }
          checkDraft();
          if (channel.busy()) break;
        }
        if (!preview && channel.files.filter(asset => asset.source).length >= 4) throw Error(t('reader.fileLimit'));
        const asset: DraftFile = { key: String(++nextDraftFile), name: file.name, ...(preview ? { preview } : { source: file }) };
        channel.setFiles([...channel.files, asset]);
        version = channel.submission().version;
        if (image && !preview) {
          failure = [failure, t('reader.previewFailed', { name: file.name }) + ' ' + previewError].filter(Boolean).join('\n');
        }
      }
    } catch (e) { failure = [failure, (e as Error).message].filter(Boolean).join('\n'); } finally { channel.finishUpload(failure); }
  }
  const steering = useChannel(channel, () => channel.current()?.steering || channel.remotePending());
  useLayoutEffect(() => {
    channel.observe(snapshot.activeRun?.runId);
    return () => channel.observe();
  }, [channel, snapshot.activeRun?.runId]);
  const activeId = useChannel(channel, () => channel.current()?.runId);
  const busy = useChannel(channel, channel.busy);
  const compacting = useChannel(channel, channel.compacting);
  const stoppingLocal = useChannel(channel, () => channel.current()?.stopping);
  const notice = useChannel(channel, channel.notice);
  const active = busy ? { runId: activeId } : snapshot.activeRun;
  const pendingStop = useChannel(channel, () => channel.stopping(active?.runId));
  const stopping = stoppingLocal || pendingStop || (!busy && snapshot.activeRun?.cancelling);
  const blocked = snapshot.workspaceUnavailable || snapshot.blockedRun || snapshot.startConflict;
  const blockedOwner = snapshot.startConflict?.blockedSessionId;
  const skillWorkspace = active || blocked || loading || compacting || snapshot.session.archivedAt ? undefined : workspaceId;
  const skills = useSkillPicker(skillWorkspace, draft, value => channel.edit(value), input);
  const can = capabilities({
    active: !!active, runId: active?.runId, stopping: !!stopping, steering: !!steering,
    text: !!draft.trim(), images: !!files.length || !!images.length, workspace: !!workspaceId, loading, blocked: !!blocked, recovery: !!snapshot.blockedRun,
  });
  const pickingCommand = skills.open && skills.mode === 'inline';
  function submit() {
    if (pickingCommand || loading || (!draft.trim() && !images.length && !files.length)) return;
    if (images.reduce((size, image) => size + image.length, 0) > 26_000_000) { channel.finishUpload(t('reader.imageTotal')); return; }
    if (!selectedSkill && /^\/compact(?:\s|$)/.test(draft.trim())) { void channel.compact(draft, !!submitHome || !!blocked || !!active); return; }
    if (active) {
      if (active.runId && can.steer) void channel.steer(active.runId);
      return;
    }
    if (!can.send) return;
    if (submitHome) { submitHome(); return; }
    latest();
    void channel.send(message);
  }
  if (snapshot.session.archivedAt) return null;
  return (
    <div className="reader-footer composer relative w-full flex-none bg-background px-4 pb-3 pt-1 max-[900px]:px-3">
      {active?.runId && <SteeringQueue key={active.runId} channel={channel} runId={active.runId} sessionId={snapshot.session.id} submitting={!!steering} activePrompt={snapshot.activeRun?.preview?.input?.displayContent ?? snapshot.activeRun?.preview?.input?.content} focus={() => input.current?.focus()} />}
      {error && <p role="alert" className="mx-auto my-1 w-full max-w-[var(--max-width)] text-sm text-destructive">{error}</p>}
      {!!files.length && (
        <div className="image-previews mx-auto flex w-full max-w-[var(--max-width)] gap-3 overflow-x-auto p-2">
          {files.map((file, i) => (
            <div className="attachment-tile relative h-16 w-[76px] flex-none overflow-visible rounded-xl border border-border bg-muted" key={file.key} title={file.name}>
              {file.preview ? <Photo src={file.preview} size={64} /> : <span className="grid size-full place-items-center p-1 text-center text-xs text-muted-foreground [overflow-wrap:anywhere]">{file.name}</span>}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="attachment-remove absolute -right-1.5 -top-1.5 z-10 size-[22px] rounded-full border border-border bg-background p-0 text-base leading-none text-muted-foreground shadow-[0_2px_5px_rgb(0_0_0/10%)] hover:bg-background hover:text-destructive"
                onClick={() => channel.setFiles(files.filter((_, j) => i !== j))}
                title={t('feedback.removeImage')}
                aria-label={t('feedback.removeImage')}
              >×</Button>
            </div>
          ))}
        </div>
      )}

      {notice && <p className="composer-notice mx-auto my-1 w-full max-w-[var(--max-width)] text-sm text-muted-foreground [overflow-wrap:anywhere]" role="alert">{notice}</p>}
      {snapshot.blockedRun && <Recovery key={snapshot.blockedRun.runId} channel={channel} snapshot={snapshot} />}
      {!active && !snapshot.blockedRun && !!blocked && (blockedOwner && openSession ? (
        <div className="reader-recovery reader-recovery-row mx-auto mb-2 flex w-full max-w-[var(--max-width)] flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5 text-sm">
          <span role="alert">{t('reader.blockedBySession')}</span>
          <Button type="button" variant="outline" size="sm" data-open-blocking-session onClick={() => openSession(blockedOwner)}>{t('reader.openBlockingSession')}</Button>
        </div>
      ) : <p role="alert" className="my-1 text-center text-[13px] text-destructive">{snapshot.startConflict?.error ?? t('reader.blocked')}</p>)}
      <form
        className="composer-inner relative mx-auto flex w-full max-w-[var(--max-width)] flex-col rounded-[24px] border border-border bg-background p-2.5 shadow-[0_4px_16px_rgb(0_0_0/0.06)] transition-[border-color,box-shadow] focus-within:border-ring"
        onSubmit={e => { e.preventDefault(); submit(); }}
      >
        <SkillMenu picker={skills} />
        {selectedSkill && <div className="mb-1 px-1"><SkillLabel name={selectedSkill} remove={() => { channel.edit(draft); input.current?.focus(); }} /></div>}
        <div
          className="file-mentions absolute inset-x-0 bottom-full z-[120] mb-2 max-h-[min(40dvh,320px)] overflow-auto overscroll-contain rounded-2xl border border-border bg-popover p-2 text-sm shadow-lg"
          ref={panel}
          hidden={!mentions.state.open}
          onMouseDown={event => event.preventDefault()}
        >
          {mentions.state.loading && t('activity.filesLoading')}
          {!mentions.state.loading && mentions.state.error && mentions.state.error}
          {!mentions.state.loading && !mentions.state.error && mentions.state.entries.map((entry, index) => (
            <button
              type="button"
              key={entry.name + (entry.directory ? '/' : '')}
              className={cn('flex w-full items-center gap-2 rounded-md border-0 bg-transparent px-2 py-1.5 text-left font-mono text-xs text-foreground hover:bg-muted', index === mentions.state.active && 'active bg-muted')}
              onMouseEnter={() => mentions.setActive(index)}
              onClick={() => mentions.choose(entry)}
            ><img src={fileIcon(entry.name, entry.directory)} alt="" width={14} height={14} /><span className="truncate">{entry.name + (entry.directory ? '/' : '')}</span></button>
          ))}
          {!mentions.state.loading && !mentions.state.error && !mentions.state.entries.length && t('activity.filesEmpty')}
          {!mentions.state.loading && !mentions.state.error && mentions.state.truncated && <span>{t('activity.filesLimit')}</span>}
        </div>
        <input ref={picker} hidden type="file" multiple disabled={!can.upload} onChange={e => { void attach(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
        <textarea
          ref={input}
          {...(skills.mode === 'inline' ? skills.controls : {})}
          className="block max-h-[20vh] min-h-14 w-full resize-none bg-transparent px-1.5 pb-1 text-base leading-relaxed outline-none placeholder:text-muted-foreground/80 max-[480px]:min-h-[32px] [field-sizing:content]"
          onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
          onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); void attach(Array.from(e.dataTransfer.files)); } }}
          onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); void attach(Array.from(e.clipboardData.files)); } }}
          aria-label={t('reader.input')} placeholder={t('chat.input')} title={t('chat.keys')} rows={2} value={draft}
          onChange={e => { edit(e.target.value); if (!selectedSkill) skills.onChange(e.target.value); mentions.lookup(e.target.value, e.target.selectionStart); }}
          onClick={e => mentions.lookup(e.currentTarget.value, e.currentTarget.selectionStart)}
          onBlur={() => { mentions.close(); if (skills.mode === 'inline') skills.close(); }}
          onKeyDown={e => {
            if (skills.handleKeyDown(e) || mentions.handleKeyDown(e)) return;
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && !e.defaultPrevented) {
              e.preventDefault(); submit();
            }
          }}
        />
        <div className="composer-toolbar mt-1 flex min-w-0 items-center justify-start gap-1.5 px-0.5 max-[480px]:gap-1">
          <div className="composer-options flex min-w-0 flex-1 items-center gap-0.5">
            <Button type="button" variant="ghost" size="icon" className="icon-button attachment-trigger size-8 rounded-lg p-0 text-muted-foreground hover:bg-muted hover:text-foreground" title={t('reader.attachImageHint')} aria-label={t('settings.attach')} disabled={!can.upload} onClick={() => picker.current?.click()}>
              <Plus width={18} height={18} strokeWidth={1.7} aria-hidden="true" />
            </Button>
            {skillWorkspace && <SkillButton picker={skills} selected={!!selectedSkill} />}
            {before}
            {options}
          </div>
          <div className="send-actions flex flex-none items-center gap-2" onPointerDown={e => { if (pickingCommand) e.preventDefault(); }}>
            {active?.runId && (
              <Button id="send" className={cn('h-8 rounded-full bg-primary px-3 text-sm text-primary-foreground hover:bg-primary/80', !can.steer && 'hidden')} title={t('chat.steerHint')} aria-label={t('chat.steerHint')} data-steer disabled={!can.steer} type="submit">{t('chat.steer')}</Button>
            )}
            {compacting
              ? <Button id="stop" type="button" className="size-8 rounded-full bg-primary p-0 text-primary-foreground hover:bg-primary/90" title={t('chat.stop')} aria-label={t('chat.stop')} onClick={() => channel.cancelCompact()}><span className="size-2.5 rounded-[2px] bg-current" aria-hidden="true" /></Button>
              : active
                ? <Button key="stop" id="stop" type="button" className="size-8 rounded-full bg-primary p-0 text-primary-foreground hover:bg-primary/90" aria-label={t(stopping ? 'reader.stopping' : 'chat.stop')} title={t('chat.stop')} disabled={!can.stop} onClick={() => active.runId && void channel.stop(active.runId)}><span className="size-2.5 rounded-[2px] bg-current" aria-hidden="true" /></Button>
                : <Button key="send" id="send" type="submit" title={t('chat.sendHint')} className="size-8 rounded-full bg-primary p-0 text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100" disabled={pickingCommand || !can.send}><span className="visually-hidden">{t('reader.send')}</span><ArrowUp width={16} height={16} strokeWidth={2} aria-hidden="true" /></Button>}
          </div>
        </div>
      </form>
      {(active || !blocked) && (
        <div className="composer-foot flex min-h-[22px] items-center justify-center gap-3 px-1 pt-1.5 text-xs leading-4 text-muted-foreground max-[480px]:px-2">
          <span role="status">{t(active ? 'reader.active' : 'chat.ready')}</span>
        </div>
      )}
    </div>
  );
}
