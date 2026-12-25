import { useEffect, useMemo, useRef, useState } from 'react';
import {
  allHookPicks,
  applyBodySelections,
  applyHookSelection,
  clipTime,
  editRanges,
  formatAnalysisRanges,
  movedBodyIndices,
  originalMarks,
  parseFocusRangesInput,
  readingOrder,
  savedTopicDisposition,
  savedTopicQuality,
  selectedTimeRange,
  splitBodySelections,
  textOf,
  textSourceLabels,
  topicFeedbackStageLabels,
  topicVerdictLabels,
} from '../shared/text-selection';
import type {
  TextClip,
  TextEdit,
  TextJob,
  TextJobInput,
  TextPick,
  TextRange,
  TextSelectionSpan,
  TextTopicFeedback,
  TextTopicVerdict,
  TextUnit,
} from '../shared/text-selection';
import { compareTextBody, finalVersionMatches } from '../shared/text-behavior';
import { originalTextSource } from '../shared/text-selection';
import type { AccountProfile, TextFeishuExport } from '../shared/types';

function selectionsInContainer(container: HTMLElement, units: TextUnit[]): TextSelectionSpan[] {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return [];
  const selRange = selection.getRangeAt(0);
  const unitLengths = new Map(units.map(unit => [unit.id, unit.text.length]));
  const paragraphs = container.querySelectorAll<HTMLElement>('p[data-unit-id]');
  const results: TextSelectionSpan[] = [];
  for (const paragraph of paragraphs) {
    const id = paragraph.dataset.unitId;
    const totalLength = id ? unitLengths.get(id) : undefined;
    if (!id || !totalLength) continue;
    if (!selRange.intersectsNode(paragraph)) continue;
    const pRange = document.createRange();
    pRange.selectNodeContents(paragraph);
    const startsBefore = selRange.compareBoundaryPoints(Range.START_TO_START, pRange) <= 0;
    const endsAfter = selRange.compareBoundaryPoints(Range.END_TO_END, pRange) >= 0;
    let start = 0;
    if (!startsBefore) {
      const prefix = document.createRange();
      prefix.selectNodeContents(paragraph);
      prefix.setEnd(selRange.startContainer, selRange.startOffset);
      start = prefix.toString().length;
    }
    let end = totalLength;
    if (!endsAfter) {
      const prefix = document.createRange();
      prefix.selectNodeContents(paragraph);
      prefix.setEnd(selRange.endContainer, selRange.endOffset);
      end = prefix.toString().length;
    }
    const clampedStart = Math.max(0, Math.min(totalLength, start));
    const clampedEnd = Math.max(0, Math.min(totalLength, end));
    if (clampedEnd > clampedStart) {
      results.push({ id, range: [clampedStart, clampedEnd] });
    }
  }
  return results;
}

function inputTime(value: string) {
  const time = value.trim();
  if (!/^(?:\d+:)?[0-5]?\d:[0-5]\d(?:\.\d{1,3})?$/.test(time)) throw new Error('请按 分:秒 或 时:分:秒 输入时间');
  const [whole, fraction = ''] = time.split('.');
  return whole.split(':').reduce((total, part) => total * 60 + Number(part), 0) * 1000 + Number(fraction.padEnd(3, '0'));
}

function rangeInputTime(ms: number) {
  const milliseconds = Math.floor(ms % 1000);
  return clipTime(ms) + (milliseconds ? `.${String(milliseconds).padStart(3, '0')}` : '');
}

function estimateSpokenLabel(charCount: number): string {
  if (!charCount) return '0 秒';
  const seconds = Math.max(1, Math.round(charCount / 4.2));
  if (seconds < 60) return `约 ${seconds} 秒`;
  const min = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem ? `约 ${min} 分 ${rem} 秒` : `约 ${min} 分钟`;
}

type RangeRow = { start: string; end: string };
const emptyRange = { start: '', end: '' };

type StageMode = 'home' | 'editor';
type EditorTab = 'transcript' | 'readout';
type ActiveDrawer = null | 'transcript' | 'reslice' | 'audit' | 'rename';

function RangeBadge({ job }: { job: TextJob }) {
  const scopeLabel = formatAnalysisRanges(job.analysisRanges);
  const focusLabel = formatAnalysisRanges(job.focusRanges);
  return (
    <>
      {scopeLabel && <span className="ts-mini-badge">范围：{scopeLabel}</span>}
      {focusLabel && <span className="ts-mini-badge accent">重点：{focusLabel}</span>}
    </>
  );
}

function sourceLabel(job: TextJob) {
  return textSourceLabels[job.source ?? 'tingwu'];
}

function pastedLink(line: string): TextJobInput {
  const markdown = line.match(/^\[([^\]]+)\]\((https:\/\/[^\s]+)\)$/i);
  if (markdown) return { name: markdown[1], url: markdown[2] };
  const named = line.match(/^(.+?)\s*(?:[｜|]\s*|\s+)(https:\/\/[^\s]+)$/i);
  return named ? { name: named[1], url: named[2] } : { url: line };
}

export function TextSelectionView({
  active,
  accounts = [],
  onAccountsChanged,
  onStageChange,
  weatherCaption,
}: {
  active: boolean;
  accounts?: AccountProfile[];
  onAccountsChanged?: () => Promise<void> | void;
  onStageChange?: (stage: StageMode) => void;
  weatherCaption?: string;
}) {
  const [jobs, setJobs] = useState<TextJob[]>([]);
  const [stage, setStage] = useState<StageMode>('home');
  const [homePage, setHomePage] = useState<'hero' | 'history'>('hero');
  const [editorTab, setEditorTab] = useState<EditorTab>('transcript');
  const [drawer, setDrawer] = useState<ActiveDrawer>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  useEffect(() => {
    onStageChange?.(stage);
  }, [onStageChange, stage]);

  useEffect(() => {
    const shell = document.querySelector(".crystal-shell");
    if (!shell) return;
    shell.classList.toggle("backdrop-shifted", stage === "home" && homePage === "history");
    return () => {
      shell.classList.remove("backdrop-shifted");
    };
  }, [stage, homePage]);

  // Home / import states
  const [url, setUrl] = useState('');
  const [linkNames, setLinkNames] = useState<Record<string, string>>({});
  const [linkTopics, setLinkTopics] = useState<Record<string, string>>({});
  const [linkFocusRanges, setLinkFocusRanges] = useState<Record<string, string>>({});
  const [linkTeachers, setLinkTeachers] = useState<Record<string, string>>({});
  const [maxCandidates, setMaxCandidates] = useState<number>(6);
  const [regenJobId, setRegenJobId] = useState<string | null>(null);
  const [regenCount, setRegenCount] = useState<number>(6);
  const [resliceMaxCandidates, setResliceMaxCandidates] = useState<number>(6);
  const [historyQuery, setHistoryQuery] = useState('');
  const [teacherFilter, setTeacherFilter] = useState<string>('all');

  // Job & clip editing states
  const [jobId, setJobId] = useState('');
  const [clipId, setClipId] = useState('');
  const [draft, setDraft] = useState<TextClip | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [historyNotice, setHistoryNotice] = useState('');
  const [selections, setSelections] = useState<TextSelectionSpan[]>([]);

  // Rename & unified AI feedback
  const [newName, setNewName] = useState('');
  const [newTeacher, setNewTeacher] = useState('');
  const [topicReason, setTopicReason] = useState('');
  const [topicVerdict, setTopicVerdict] = useState<TextTopicVerdict | null>(null);
  const [alsoCollectShortExample, setAlsoCollectShortExample] = useState(false);
  const [feedbackMessage, setFeedbackMessage] = useState('');

  // Feishu export states
  const [exported, setExported] = useState<TextFeishuExport | null>(null);
  const [feishuFolder, setFeishuFolder] = useState('');
  const [destinations, setDestinations] = useState<Record<string, string>>({});
  const [feishuMessage, setFeishuMessage] = useState('');
  const [authorizingFeishu, setAuthorizingFeishu] = useState(false);
  const [teacher, setTeacher] = useState('');
  const exportDialog = useRef<HTMLDialogElement>(null);
  const produceDialog = useRef<HTMLDialogElement>(null);
  const [produceTemplate, setProduceTemplate] = useState<'black_gold' | 'navy_list' | 'split_card' | 'clean'>('black_gold');
  const [produceFraming, setProduceFraming] = useState<import('../shared/publisher').AutoProductionFramingPreset>('standard');
  const [produceHeadline, setProduceHeadline] = useState('');
  const [produceSubHeadline, setProduceSubHeadline] = useState('');
  const [produceLocalSource, setProduceLocalSource] = useState('');
  const [produceBusy, setProduceBusy] = useState(false);
  const [produceError, setProduceError] = useState('');
  const [produceTasks, setProduceTasks] = useState<import('../shared/publisher').AutoProductionTaskItem[]>([]);
  const [produceQueueMinimized, setProduceQueueMinimized] = useState(false);
  const historySectionRef = useRef<HTMLDivElement>(null);
  const linkInputRef = useRef<HTMLTextAreaElement>(null);

  // Full transcript & reslice states
  const [transcript, setTranscript] = useState<TextUnit[] | null>(null);
  const [textQuery, setTextQuery] = useState('');
  const [textPage, setTextPage] = useState(0);
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [resliceRanges, setResliceRanges] = useState<RangeRow[]>([emptyRange]);
  const [activeRange, setActiveRange] = useState(0);
  const [transcriptTimeTarget, setTranscriptTimeTarget] = useState<'supplement' | 'reslice'>('supplement');

  const job = jobs.find(item => item.id === jobId) ?? jobs[0];
  const saved = job?.clips.find(item => item.id === clipId) ?? job?.clips[0];
  const clip = draft?.id === saved?.id ? draft : saved;
  const delivery = job?.deliveries?.find(item => item.clipId === clip?.id);
  const qualityFeedback = saved && savedTopicQuality(saved);
  const dispositionFeedback = saved && savedTopicDisposition(saved);
  const comparison = clip?.initialEdit ? compareTextBody(clip, clip.initialEdit, clip) : undefined;

  useEffect(() => {
    let active = true;
    void window.workbench.listAutoProductionTasks?.().then(tasks => {
      if (active && Array.isArray(tasks)) setProduceTasks(tasks);
    }).catch(() => {});
    const unsubscribe = window.workbench.onAutoProductionTasksUpdate?.(tasks => {
      setProduceTasks(tasks);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    setTopicReason('');
    setTopicVerdict(null);
    setAlsoCollectShortExample(false);
    setFeedbackMessage('');
  }, [job?.id, clip?.id]);

  useEffect(() => {
    setResliceRanges(
      job?.analysisRanges?.length
        ? job.analysisRanges.map(range => ({
            start: rangeInputTime(range.startMs),
            end: rangeInputTime(range.endMs),
          }))
        : [emptyRange],
    );
    setActiveRange(0);
    setTranscriptTimeTarget('supplement');
  }, [job?.id]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const close = () => setMoreMenuOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    const refresh = async () => {
      try {
        const latest = await window.workbench.listTextJobs();
        if (current) setJobs(latest);
      } catch (err) {
        if (current) setError(err instanceof Error ? err.message : String(err));
      }
    };
    void refresh();
    void window.workbench.getTextExportDestinations().then(result => {
      if (current) setDestinations(result);
    }).catch(() => {});
    const timer = window.setInterval(() => void refresh(), 1600);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [active]);

  // Locked two-page Apple spring switch between Hero and History (zero half-screen!)
  const wheelLockRef = useRef(0);
  const handleHomeWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'TEXTAREA' || target.closest('.ts-command-drawer'))) return;
    const now = Date.now();
    if (now < wheelLockRef.current) return;
    if (homePage === 'hero' && event.deltaY > 4 && (successful.length > 0 || recent.length > 0)) {
      wheelLockRef.current = now + 520;
      setHomePage('history');
    } else if (homePage === 'history' && event.deltaY < -4) {
      const historyEl = historySectionRef.current;
      if (historyEl && historyEl.scrollTop <= 2) {
        wheelLockRef.current = now + 520;
        setHomePage('hero');
      }
    }
  };

  // Keyboard shortcut: Cmd/Ctrl+S to save edits in editor mode
  useEffect(() => {
    if (!active || stage !== 'editor') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty && !busy && clip?.title.trim()) {
          void perform(save);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  async function perform(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function chooseJob(id: string, enterEditor = true) {
    setJobId(id);
    setTopicReason('');
    setClipId('');
    setDraft(null);
    setDirty(false);
    setSelections([]);
    setExported(null);
    setTranscript(null);
    setDrawer(null);
    setMoreMenuOpen(false);
    setEditorTab('transcript');
    setTextPage(0);
    setTextQuery('');
    setStartAt('');
    setEndAt('');
    if (enterEditor && id) setStage('editor');
    if (!id) setStage('home');
  }

  function addJobs(next: TextJob[], stayOnHome = false) {
    setJobs(previous => [...next, ...previous.filter(item => !next.some(added => added.id === item.id))]);
    if (!stayOnHome && next[0]) chooseJob(next[0].id, true);
    else if (next[0]) setJobId(next[0].id);
  }

  function updateRange(row: number, field: keyof RangeRow, value: string) {
    setResliceRanges(previous => previous.map((range, index) => index === row ? { ...range, [field]: value } : range));
  }

  function setTranscriptTime(field: keyof RangeRow, ms: number) {
    if (transcriptTimeTarget === 'reslice') updateRange(activeRange, field, rangeInputTime(ms));
    else if (field === 'start') setStartAt(clipTime(ms));
    else setEndAt(clipTime(ms, true));
  }

  async function deleteJob(item: TextJob) {
    setHistoryNotice('');
    if (!await window.workbench.deleteTextJob(item.id)) return;
    setJobs(previous => previous.filter(other => other.id !== item.id));
    if (job?.id === item.id) chooseJob('', false);
    setHistoryNotice('已删除场次和本地记录');
  }

  async function start(sources: TextJobInput[]) {
    const resolved = sources.map(input => {
      const focusRanges = parseFocusRangesInput(linkFocusRanges[input.url]);
      return { ...input, maxCandidates, ...(focusRanges ? { focusRanges } : {}) };
    });
    addJobs(await window.workbench.startTextJobs(resolved), true);
    setUrl('');
    setLinkNames({});
    setLinkTeachers({});
    setLinkTopics({});
    setLinkFocusRanges({});
    setHistoryNotice('已提交回放，正在后台分析筛选，可在下方实时查看进度。');
  }

  function change(patch: Partial<TextEdit>) {
    if (!clip) return;
    setDraft({ ...clip, ...patch, review: undefined });
    setDirty(true);
    setExported(null);
  }

  function applyHook(mode: 'replace' | 'append' | 'remove', explicitSpans?: TextSelectionSpan[]) {
    if (!clip) return;
    const spans = explicitSpans ?? selections;
    if (mode !== 'remove' && !spans.length) return;
    const nextHookState = applyHookSelection(clip, spans, mode, clip.units);
    const nextHooks = allHookPicks(nextHookState);
    const nextRepeat = nextHooks.length ? clip.repeatHook : false;
    let nextBody = clip.body;
    if (!nextRepeat && nextHooks.length) {
      nextBody = nextBody.flatMap(pick => {
        const hookForUnit = nextHooks.find(h => h.id === pick.id);
        if (!hookForUnit) return [pick];
        const remaining = hookForUnit.ranges.reduce((current, range) => editRanges(current, range, false), pick.ranges);
        return remaining.length ? [{ ...pick, ranges: remaining }] : [];
      });
    }
    change({
      hook: nextHookState.hook,
      hookPicks: nextHookState.hookPicks,
      repeatHook: nextRepeat,
      body: nextBody,
    });
    setSelections([]);
    window.getSelection()?.removeAllRanges();
  }

  function chooseHook(hook: TextPick) {
    if (!clip) return;
    const spans: TextSelectionSpan[] = hook.ranges.map(range => ({ id: hook.id, range }));
    applyHook('replace', spans);
  }

  function setRepeat(include: boolean) {
    if (!clip) return;
    const hooks = allHookPicks(clip);
    if (!hooks.length) return;
    let nextBody = clip.body;
    if (include) {
      const hookSpans: TextSelectionSpan[] = hooks.flatMap(h => h.ranges.map(range => ({ id: h.id, range })));
      nextBody = applyBodySelections({ ...clip, repeatHook: true }, hookSpans, true).body;
    } else {
      nextBody = nextBody.flatMap(pick => {
        const hookForUnit = hooks.find(h => h.id === pick.id);
        if (!hookForUnit) return [pick];
        const remaining = hookForUnit.ranges.reduce((current, range) => editRanges(current, range, false), pick.ranges);
        return remaining.length ? [{ ...pick, ranges: remaining }] : [];
      });
    }
    change({ repeatHook: include, body: nextBody });
  }

  function mark(include: boolean) {
    if (!clip || !selections.length) return;
    const next = applyBodySelections(clip, selections, include);
    change({ body: next.body, repeatHook: next.repeatHook });
    setSelections([]);
    window.getSelection()?.removeAllRanges();
  }

  function splitSelected() {
    if (!clip || !selections.length) return;
    const next = splitBodySelections(clip, selections);
    change({ body: next.body, repeatHook: next.repeatHook });
    setSelections([]);
    window.getSelection()?.removeAllRanges();
    setEditorTab('readout');
  }

  function updateSaved(next: TextClip) {
    setDraft(next);
    setDirty(false);
    setJobs(previous => previous.map(item => item.id === job?.id ? { ...item, clips: item.clips.map(c => c.id === next.id ? next : c) } : item));
  }

  function updateTopicFeedback(next: TextClip) {
    const feedback = { topicFeedback: next.topicFeedback, topicFeedbackHistory: next.topicFeedbackHistory };
    setJobs(previous => previous.map(item => item.id === job?.id ? {
      ...item,
      clips: item.clips.map(c => c.id === next.id ? { ...c, ...feedback } : c),
    } : item));
    setDraft(previous => previous?.id === next.id ? { ...previous, ...feedback } : previous);
    setTopicVerdict(null);
    setTopicReason('');
  }

  async function save(): Promise<TextClip | undefined> {
    if (!job || !clip) return undefined;
    if (!dirty) return saved ?? clip;
    const { title, hook, hookPicks, repeatHook, body } = clip;
    const next = await window.workbench.saveTextClip(job.id, clip.id, {
      title,
      hook,
      ...(hookPicks?.length ? { hookPicks } : {}),
      repeatHook,
      body,
    });
    updateSaved(next);
    return next;
  }

  function move(index: number, offset: number) {
    if (!clip) return;
    const body = [...clip.body];
    const target = index + offset;
    if (target < 0 || target >= body.length) return;
    [body[index], body[target]] = [body[target], body[index]];
    change({ body });
  }

  async function openTranscriptDrawer() {
    if (!job) return;
    if (drawer === 'transcript') {
      setDrawer(null);
      return;
    }
    setDrawer('transcript');
    if (!transcript) {
      await perform(async () => {
        setTranscript(await window.workbench.readTextTranscript(job.id));
      });
    }
  }

  const moved = clip ? movedBodyIndices(clip) : new Set<number>();
  const activeTimeRange = clip ? selectedTimeRange(clip) : null;
  const sequence = clip ? readingOrder(clip) : [];
  const totalChars = sequence.reduce((sum, part) => sum + part.text.length, 0);
  const running = jobs.filter(item => item.status === 'running').length;
  const hasRunningLink = (item: TextJob) => jobs.some(other => other.url === item.url && other.status === 'running');
  const resliceDisabled = busy || dirty || !job || hasRunningLink(job) || running >= 3
    || resliceRanges.some(range => !range.start.trim() || !range.end.trim());

  const links = useMemo(
    () =>
      url.split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .map(pastedLink)
        .map(input => ({
          ...input,
          name: linkNames[input.url] ?? input.name,
          teacher: linkTeachers[input.url],
          sessionTopic: linkTopics[input.url],
        })),
    [linkNames, linkTeachers, linkTopics, url],
  );

  const teachers = useMemo(
    () => [
      ...new Set([
        ...accounts.map(account => account.name),
        ...jobs.flatMap(item => item.teacher ? [item.teacher] : []),
      ]),
    ],
    [accounts, jobs],
  );

  const recent = jobs.filter(item => item.status !== 'ready');
  const successful = jobs.filter(item => item.status === 'ready');
  const history = successful.filter(item => {
    if (teacherFilter !== 'all' && (item.teacher || '') !== teacherFilter) return false;
    const q = historyQuery.trim().toLowerCase();
    if (!q) return true;
    return [
      item.name,
      item.sessionTopic,
      sourceLabel(item),
      item.teacher,
      originalTextSource(item),
      new Date(item.createdAt).toLocaleDateString(),
      ...item.clips.flatMap(candidate => [candidate.name, candidate.title]),
    ].some(value => value?.toLowerCase().includes(q));
  });

  const filtered = (transcript ?? []).filter(unit => unit.text.includes(textQuery.trim()));
  const pageSize = 60;
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const unitFor = (pick: TextPick) => clip!.units.find(unit => unit.id === pick.id)!;
  const label = (unit: TextUnit) => `${clipTime(unit.startMs)}–${clipTime(unit.endMs, true)}`;

  const hookPicks = clip ? allHookPicks(clip) : [];
  const selectionTouchesHook = selections.some(sel => {
    const hookForUnit = hookPicks.find(pick => pick.id === sel.id);
    return Boolean(hookForUnit?.ranges.some(([a, b]) => a < sel.range[1] && b > sel.range[0]));
  });
  const selectedCharCount = clip
    ? selections.reduce((sum, sel) => sum + Math.max(0, sel.range[1] - sel.range[0]), 0)
    : 0;

  return (
    <section className="ts-root">
      <datalist id="text-replay-teachers">
        {teachers.map(name => <option key={name} value={name} />)}
      </datalist>

      {/* ==================== STAGE A: CRYSTAL HOME ==================== */}
      {stage === 'home' && (
        <div className="ts-home crystal-fade" data-page={homePage} onWheel={handleHomeWheel}>
          <div className="ts-hero-screen">
            <div className="ts-hero">
              <h1 className="ts-hero-title">直播切片工作台</h1>

              {/* Central Crystal Command Bar */}
              <form
                className={`ts-command-shell crystal-island ${links.length > 0 ? 'expanded' : ''}`}
                onSubmit={event => {
                  event.preventDefault();
                  if (!links.length) {
                    linkInputRef.current?.focus();
                    return;
                  }
                  if (links.length + running > 3 || busy) return;
                  void perform(() => start(links));
                }}
              >
                <div className="ts-command-row">
                  <textarea
                    ref={linkInputRef}
                    aria-label="回放分享链接"
                    rows={links.length > 1 ? Math.min(3, links.length) : 1}
                    placeholder="粘贴直播回放链接，自动生成精选文字稿…"
                    value={url}
                    onChange={event => setUrl(event.target.value)}
                  />
                  <button
                    type="submit"
                    className="ts-primary-cta hero-glow"
                    disabled={links.length + running > 3 || busy}
                  >
                    {busy ? '提交中…' : '开始选稿'}
                  </button>
                </div>

                {/* Progressive Disclosure Config Tray (only appears when links are pasted!) */}
                {links.length > 0 && links.length <= 3 && (
                  <div className="ts-command-drawer">
                    {links.map((input, i) => (
                      <div className="ts-link-config" key={i}>
                        <div className="ts-link-grid">
                          <label>
                            <span>回放 {links.length > 1 ? i + 1 : ''} 名称</span>
                            <input
                              aria-label={`回放 ${i + 1} 名称`}
                              maxLength={100}
                              placeholder="选填，例如：12.08 胡老师场"
                              value={input.name ?? ''}
                              onChange={event => setLinkNames(previous => ({ ...previous, [input.url]: event.target.value }))}
                            />
                          </label>
                          <label>
                            <span>归属老师</span>
                            <input
                              aria-label={`回放 ${i + 1} 老师`}
                              list="text-replay-teachers"
                              maxLength={40}
                              placeholder="选择或输入老师名（自动套用对应规则）"
                              value={input.teacher ?? ''}
                              onChange={event => setLinkTeachers(previous => ({ ...previous, [input.url]: event.target.value }))}
                            />
                          </label>
                          <label>
                            <span>重点关注话题（选填）</span>
                            <input
                              aria-label={`回放 ${i + 1} 本场主题`}
                              maxLength={120}
                              placeholder="优先关注，不排斥其他好题"
                              value={input.sessionTopic ?? ''}
                              onChange={event => setLinkTopics(previous => ({ ...previous, [input.url]: event.target.value }))}
                            />
                          </label>
                          <label>
                            <span>重点时间段（选填）</span>
                            <input
                              aria-label={`回放 ${i + 1} 重点时间段`}
                              maxLength={120}
                              placeholder="例如：12:00-25:00、40:00-55:00"
                              value={linkFocusRanges[input.url] ?? ''}
                              onChange={event => setLinkFocusRanges(previous => ({ ...previous, [input.url]: event.target.value }))}
                            />
                          </label>
                        </div>
                      </div>
                    ))}
                    <div className="ts-command-footer">
                      <label className="ts-limit-select">
                        <span>每场最多出稿</span>
                        <select
                          aria-label="每场最多出稿条数"
                          value={maxCandidates}
                          disabled={busy}
                          onChange={event => setMaxCandidates(Number(event.target.value) || 6)}
                        >
                          {[4, 5, 6, 7, 8, 9, 10, 11, 12].map(count => (
                            <option key={count} value={count}>
                              {count} 条{count === 6 ? '（默认）' : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                      <span className="ts-muted">
                        当前并行 {running}/3{links.length + running > 3 ? ' · 超出上限' : ''} · 飞书妙记需先授权
                      </span>
                    </div>
                  </div>
                )}
              </form>

              {/* 3 Quick-Access Recent Session Pills (matching benchmark visual) */}
              {links.length === 0 && successful.length > 0 && (
                <div className="ts-quick-pills">
                  {successful.slice(0, 3).map(item => (
                    <button
                      type="button"
                      key={item.id}
                      className="ts-quick-pill"
                      onClick={() => {
                        setError('');
                        chooseJob(item.id, true);
                      }}
                    >
                      <strong>{item.name || item.teacher || sourceLabel(item)}</strong>
                      <span>· {item.clips.length} 条候选</span>
                    </button>
                  ))}
                </div>
              )}

              {error && <p className="ts-banner error" role="alert">{error}</p>}
              {historyNotice && <p className="ts-banner info" role="status">{historyNotice}</p>}
            </div>

            {(successful.length > 0 || recent.length > 0) && (
              <button
                type="button"
                className="ts-scroll-hint"
                onClick={() => setHomePage('history')}
              >
                {recent.length > 0
                  ? `↓ ${recent.length} 场正在处理 · 向下滑动查看全部 ${successful.length} 场历史记录`
                  : `↓ 向下滑动查看全部 ${successful.length} 场历史记录`}
              </button>
            )}
          </div>

          <div className="ts-history-screen" ref={historySectionRef}>
            <div className="ts-history-inner">
              <div className="ts-back-hero-row">
                <button type="button" className="ts-back-hero-pill" onClick={() => setHomePage('hero')}>
                  ↑ 返回首屏链接框
                </button>
              </div>

          {/* Active / Failed Queue Strip */}
          {recent.length > 0 && (
            <div className="ts-home-section">
              <div className="ts-section-label">进行中与待处理（{recent.length}）</div>
              <div className="ts-queue-list">
                {recent.map(item => (
                  <div className={`ts-queue-card crystal-card ${item.status}`} key={item.id}>
                    <button
                      type="button"
                      className="ts-queue-main"
                      onClick={() => chooseJob(item.id, true)}
                    >
                      <div className="ts-queue-top">
                        <span className={`ts-status-dot ${item.status}`} />
                        <strong>{item.name || item.teacher || sourceLabel(item)}</strong>
                        {item.teacher && <span className="ts-teacher-chip">{item.teacher}</span>}
                        <RangeBadge job={item} />
                      </div>
                      <small>{item.message || (item.status === 'running' ? '正在分析处理中…' : '处理未完成，可重试')}</small>
                    </button>
                    <div className="ts-queue-actions">
                      {item.status === 'failed' && (
                        <>
                          <button
                            type="button"
                            className="button primary small"
                            disabled={running >= 3 || busy || hasRunningLink(item)}
                            onClick={() => void perform(async () => { addJobs([await window.workbench.retryTextJob(item.id)], true); })}
                          >
                            重试
                          </button>
                          {!item.transcriptCount && (
                            <button
                              type="button"
                              className="button small"
                              disabled={running >= 3 || busy || hasRunningLink(item)}
                              onClick={() => void perform(async () => {
                                const next = await window.workbench.importTextSubtitle(item.id);
                                if (next) addJobs([next], true);
                              })}
                            >
                              补传字幕
                            </button>
                          )}
                          <button
                            type="button"
                            className="button ghost small danger-text"
                            disabled={busy}
                            onClick={() => void perform(() => deleteJob(item))}
                          >
                            删除
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Recent Ready Sessions Grid */}
          <div className="ts-home-section">
            <div className="ts-sessions-bar">
              <div className="ts-teacher-filters">
                <button
                  type="button"
                  className={`ts-filter-pill ${teacherFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setTeacherFilter('all')}
                >
                  全部场次（{successful.length}）
                </button>
                {teachers.map(name => {
                  const count = successful.filter(j => j.teacher === name).length;
                  if (!count) return null;
                  return (
                    <button
                      type="button"
                      key={name}
                      className={`ts-filter-pill ${teacherFilter === name ? 'active' : ''}`}
                      onClick={() => setTeacherFilter(name)}
                    >
                      {name}（{count}）
                    </button>
                  );
                })}
              </div>
              {successful.length > 0 && (
                <input
                  className="ts-search-input"
                  aria-label="搜索场次历史"
                  placeholder="搜索回放、老师或标题…"
                  value={historyQuery}
                  onChange={event => setHistoryQuery(event.target.value)}
                />
              )}
            </div>

            {history.length === 0 ? (
              <div className="ts-empty-home crystal-card">
                {successful.length === 0
                  ? '还没有选稿场次，往上方高透玻璃框里粘贴第一条回放链接即可开始。'
                  : '没有找到匹配的场次，试试切换老师或清空搜索词。'}
              </div>
            ) : (
              <div className="ts-session-grid">
                {history.map(item => {
                  const deliveredCount = item.deliveries?.length ?? 0;
                  return (
                    <article className="ts-session-card crystal-card" key={item.id}>
                      <button
                        type="button"
                        className="ts-session-card-body"
                        onClick={() => {
                          setError('');
                          chooseJob(item.id, true);
                        }}
                      >
                        <div className="ts-session-card-head">
                          <strong>{item.name || item.teacher || sourceLabel(item)}</strong>
                          <span className="ts-count-pill">{item.clips.length} 条</span>
                        </div>
                        <div className="ts-session-meta">
                          {item.teacher && <span className="ts-teacher-chip">{item.teacher}</span>}
                          {deliveredCount > 0 && <span className="ts-exported-chip">已导 {deliveredCount}</span>}
                          <span>{new Date(item.createdAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                        </div>
                        <RangeBadge job={item} />
                        <p className="ts-session-preview">
                          {item.clips.slice(0, 3).map(c => c.title || c.name).join(' · ') || item.message}
                        </p>
                      </button>
                      <div className={`ts-session-card-foot${regenJobId === item.id ? ' regen-open' : ''}`}>
                        {regenJobId === item.id ? (
                          <div className="ts-regen-inline">
                            <select
                              aria-label="重新生成条数"
                              className="ts-regen-select"
                              value={regenCount}
                              disabled={busy}
                              onChange={event => setRegenCount(Number(event.target.value) || 6)}
                            >
                              {[4, 5, 6, 7, 8, 9, 10, 11, 12].map(count => (
                                <option key={count} value={count}>
                                  {count} 条
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="ts-subtle-btn primary-text"
                              disabled={running >= 3 || busy || hasRunningLink(item)}
                              onClick={() => void perform(async () => {
                                addJobs([await window.workbench.retryTextJob(item.id, regenCount)], true);
                                setRegenJobId(null);
                              })}
                            >
                              开始生成
                            </button>
                            <button
                              type="button"
                              className="ts-subtle-btn"
                              disabled={busy}
                              onClick={() => setRegenJobId(null)}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="ts-subtle-btn"
                              disabled={running >= 3 || busy || hasRunningLink(item)}
                              onClick={() => {
                                setRegenCount(item.maxCandidates ?? 6);
                                setRegenJobId(item.id);
                              }}
                            >
                              {hasRunningLink(item) ? '正在生成…' : '重新生成'}
                            </button>
                            <button
                              type="button"
                              className="ts-subtle-btn danger-text"
                              disabled={busy}
                              onClick={() => void perform(() => deleteJob(item))}
                            >
                              删除
                            </button>
                          </>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
          </div>
          </div>
        </div>
      )}

      {/* ==================== STAGE B: CRYSTAL FOCUSED EDITOR ==================== */}
      {stage === 'editor' && job && (
        <div className="ts-editor-layout crystal-fade">

          {/* Left Floating Crystal Clip List */}
          <aside className="ts-clip-rail crystal-island">
            <div className="ts-rail-top">
              <button
                type="button"
                className="ts-back-pill"
                onClick={() => {
                  if (dirty && !window.confirm('当前稿件有未保存修改，返回会放弃这些修改，确定吗？')) return;
                  setDirty(false);
                  setDraft(null);
                  setStage('home');
                }}
              >
                ← 全部场次
              </button>
              <div className="ts-rail-session">
                <strong title={job.name || sourceLabel(job)}>{job.name || sourceLabel(job)}</strong>
                <div className="ts-rail-session-meta">
                  <span>{job.teacher || '未填老师'}</span>
                  <span>·</span>
                  <span>{job.clips.length} 条候选</span>
                </div>
                <RangeBadge job={job} />
              </div>
            </div>

            {job.status === 'running' ? (
              <div className="ts-rail-empty">
                <span className="ts-status-dot running" />
                <p>{job.message || '正在分析生成候选…'}</p>
              </div>
            ) : job.clips.length === 0 ? (
              <div className="ts-rail-empty">
                <p>{job.message || '本场暂无候选稿件'}</p>
              </div>
            ) : (
              <div className="ts-clip-list">
                {job.clips.map((item, idx) => {
                  const deliv = job.deliveries?.find(d => d.clipId === item.id);
                  const hasFb = Boolean(savedTopicQuality(item) || savedTopicDisposition(item));
                  const isActive = item.id === clip?.id;
                  return (
                    <button
                      type="button"
                      key={item.id}
                      className={`ts-clip-item ${isActive ? 'active' : ''}`}
                      disabled={dirty || busy}
                      onClick={() => {
                        setClipId(item.id);
                        setDraft(null);
                        setSelections([]);
                        setExported(null);
                      }}
                    >
                      <span className="ts-clip-index">{String(idx + 1).padStart(2, '0')}</span>
                      <span className="ts-clip-title">{item.title || item.name}</span>
                      <span className="ts-clip-dots">
                        {deliv?.bitableSynced && <i className="dot green" title="已导出并写入排期表" />}
                        {deliv && !deliv.bitableSynced && <i className="dot amber" title="已导文档，排期表待同步" />}
                        {hasFb && <i className="dot blue" title="已有选题反馈" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="ts-rail-bottom">
              <button
                type="button"
                className={`ts-rail-tool ${drawer === 'transcript' ? 'active' : ''}`}
                disabled={busy || (job.status === 'running' && !job.transcriptCount)}
                onClick={() => void openTranscriptDrawer()}
              >
                整场逐字稿与补选
              </button>
              <button
                type="button"
                className={`ts-rail-tool ${drawer === 'reslice' ? 'active' : ''}`}
                disabled={busy || job.status === 'running'}
                onClick={() => {
                  setResliceMaxCandidates(job.maxCandidates ?? 6);
                  setDrawer(prev => (prev === 'reslice' ? null : 'reslice'));
                }}
              >
                按时间范围重切
              </button>
              <button
                type="button"
                className={`ts-rail-tool ${drawer === 'rename' ? 'active' : ''}`}
                disabled={busy || dirty}
                onClick={() => {
                  setNewName(job.name ?? '');
                  setNewTeacher(job.teacher ?? '');
                  setDrawer(prev => (prev === 'rename' ? null : 'rename'));
                }}
              >
                修改回放与老师
              </button>
            </div>
          </aside>

          {/* Right Suspended Crystal Editorial Canvas */}
          <div className="ts-editor-island crystal-island">
            {/* 52px Native Apple Toolbar */}
            <header className="ts-editor-toolbar">
              <div className="ts-toolbar-left">
                {delivery ? (
                  delivery.bitableSynced ? (
                    <span className="ts-sync-chip ok" title={delivery.bitableMessage}>
                      已入排期
                      {delivery.url && (
                        <button
                          type="button"
                          className="ts-chip-link"
                          onClick={() => void perform(() => window.workbench.openFeishuDocument(delivery.url!))}
                        >
                          打开文档
                        </button>
                      )}
                    </span>
                  ) : (
                    <span className="ts-sync-chip warn" title={delivery.bitableMessage}>
                      排期待同步
                      <button
                        type="button"
                        className="ts-chip-link"
                        disabled={busy}
                        onClick={() => void perform(async () => {
                          await save();
                          await window.workbench.syncTextClipBitable(job.id, clip!.id);
                          setJobs(await window.workbench.listTextJobs());
                        })}
                      >
                        重试
                      </button>
                    </span>
                  )
                ) : (
                  <span className="ts-muted">{job.teacher || '未填老师'} · {sourceLabel(job)}</span>
                )}
              </div>

              {/* Center: Spring Segmented Control */}
              {clip && (
                <div className="ts-seg-control" data-index={editorTab === 'transcript' ? '0' : '1'}>
                  <div className="ts-seg-thumb" />
                  <button
                    type="button"
                    className={`ts-seg-btn ${editorTab === 'transcript' ? 'active' : ''}`}
                    onClick={() => setEditorTab('transcript')}
                  >
                    划选原文
                  </button>
                  <button
                    type="button"
                    className={`ts-seg-btn ${editorTab === 'readout' ? 'active' : ''}`}
                    onClick={() => setEditorTab('readout')}
                  >
                    通读成片
                  </button>
                </div>
              )}

              {/* Right: Primary Export + Auto-Produce + Frosted Popover Menu */}
              <div className="ts-toolbar-right">
                {clip && (
                  <button
                    type="button"
                    className="button small secondary"
                    disabled={busy || !sequence.length || !clip.title.trim()}
                    onClick={() => {
                      const tKey = (job.teacher || '').trim();
                      try {
                        const savedMap = JSON.parse(localStorage.getItem('liveclip_teacher_framing_v1') || '{}') as Record<string, string>;
                        const saved = savedMap[tKey];
                        if (saved === 'standard' || saved === 'trim_right_poster' || saved === 'clean_full') {
                          setProduceFraming(saved);
                          setProduceTemplate(saved === 'clean_full' ? 'clean' : 'black_gold');
                        } else {
                          setProduceFraming('standard');
                          setProduceTemplate('black_gold');
                        }
                      } catch {
                        setProduceFraming('standard');
                        setProduceTemplate('black_gold');
                      }
                      setProduceHeadline('');
                      setProduceSubHeadline('');
                      setProduceLocalSource('');
                      setProduceError('');
                      produceDialog.current?.showModal();
                    }}
                  >
                    生成成片与封面
                  </button>
                )}
                {clip && (
                  <button
                    type="button"
                    className="ts-primary-cta small"
                    disabled={busy || !sequence.length || !clip.title.trim()}
                    onClick={() => {
                      setTeacher(job.teacher ?? '');
                      setFeishuFolder(destinations[job.teacher ?? ''] ?? '');
                      setError('');
                      exportDialog.current?.showModal();
                    }}
                  >
                    导出到飞书
                  </button>
                )}

                <div className="ts-more-wrap">
                  <button
                    type="button"
                    className="ts-icon-btn"
                    title="更多操作"
                    onClick={e => {
                      e.stopPropagation();
                      setMoreMenuOpen(open => !open);
                    }}
                  >
                    ···
                  </button>
                  <div
                    className={`ts-popover crystal-popover ${moreMenuOpen ? '' : 'closed'}`}
                    onClick={e => e.stopPropagation()}
                  >
                    {clip && (
                      <button
                        type="button"
                        disabled={busy || !sequence.length || !clip.title.trim()}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setEditorTab('readout');
                          void perform(async () => {
                            await save();
                            updateSaved(await window.workbench.reviewTextClip(job.id, clip.id));
                          });
                        }}
                      >
                        用 AI 检查口播衔接
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setDrawer(prev => (prev === 'audit' ? null : 'audit'));
                      }}
                    >
                      质量复审、初稿对比与交付记录
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void perform(() => window.workbench.openTextSource(job.id));
                      }}
                    >
                      在浏览器打开原回放
                    </button>
                    <div className="ts-popover-sep" />
                    {authorizingFeishu ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void window.workbench.cancelFeishuConnect();
                          setAuthorizingFeishu(false);
                          setFeishuMessage('已取消等待飞书授权。');
                        }}
                      >
                        取消等待飞书授权
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setError('');
                          setAuthorizingFeishu(true);
                          setFeishuMessage('请在弹出的浏览器页面完成飞书授权（若需取消可在「···」中取消）。');
                          void window.workbench
                            .connectFeishuDocument()
                            .then(status => setFeishuMessage(status.connected ? '飞书账号已连接，可以导出。' : status.message))
                            .catch(err => {
                              const msg = err instanceof Error ? err.message : String(err);
                              if (msg.includes('取消')) setFeishuMessage(msg);
                              else setError(msg);
                            })
                            .finally(() => setAuthorizingFeishu(false));
                        }}
                      >
                        授权 / 重新连接飞书文档
                      </button>
                    )}
                    {delivery && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void perform(async () => {
                            await save();
                            await window.workbench.syncTextClipBitable(job.id, clip!.id);
                            setJobs(await window.workbench.listTextJobs());
                          });
                        }}
                      >
                        重新同步排期表
                      </button>
                    )}
                    {delivery?.syncError && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void perform(() => window.workbench.syncTextClip(job.id, clip!.id));
                        }}
                      >
                        重试同步飞书文档
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </header>

            {error && <p className="ts-banner error inline" role="alert">{error}</p>}
            {feishuMessage && <p className="ts-banner info inline" role="status">{feishuMessage}</p>}
            {exported && (
              <div className="ts-banner ok inline" role="status">
                <span>飞书文档已生成{delivery?.bitableSynced ? ` · ${delivery.bitableMessage}` : ''}</span>
                {exported.url && (
                  <button
                    type="button"
                    className="ts-chip-link"
                    onClick={() => void perform(() => window.workbench.openFeishuDocument(exported.url!))}
                  >
                    打开飞书文档
                  </button>
                )}
              </div>
            )}

            {/* Optional Contextual Drawer (Hidden unless explicitly toggled!) */}
            {drawer === 'rename' && (
              <div className="ts-drawer crystal-subpanel">
                <form
                  className="ts-drawer-row"
                  onSubmit={event => {
                    event.preventDefault();
                    void perform(async () => {
                      const renamed = await window.workbench.renameTextJob(job.id, newName, newTeacher);
                      setJobs(previous => previous.map(item => item.id === renamed.id ? renamed : item));
                      setDrawer(null);
                    });
                  }}
                >
                  <input
                    autoFocus
                    aria-label="修改回放名称"
                    placeholder="回放名称"
                    maxLength={100}
                    value={newName}
                    onChange={e => setNewName(e.target.value)}
                  />
                  <input
                    aria-label="修改回放老师"
                    placeholder="老师姓名"
                    list="text-replay-teachers"
                    maxLength={40}
                    value={newTeacher}
                    onChange={e => setNewTeacher(e.target.value)}
                  />
                  <button type="submit" className="button primary small" disabled={busy}>保存</button>
                  <button type="button" className="button ghost small" onClick={() => setDrawer(null)}>关闭</button>
                </form>
              </div>
            )}

            {drawer === 'reslice' && (
              <div className="ts-drawer crystal-subpanel">
                <div className="ts-drawer-head">
                  <strong>按时间范围重切（可多段跳过带货段）</strong>
                  <button type="button" className="button ghost small" onClick={() => setDrawer(null)}>关闭</button>
                </div>
                <form
                  className="ts-reslice-form"
                  onSubmit={event => {
                    event.preventDefault();
                    if (resliceDisabled) return;
                    void perform(async () => {
                      const ranges = resliceRanges.map(range => ({ startMs: inputTime(range.start), endMs: inputTime(range.end) }));
                      addJobs([await window.workbench.resliceTextJob(job.id, ranges, resliceMaxCandidates)], true);
                      setDrawer(null);
                      setStage('home');
                    });
                  }}
                >
                  {resliceRanges.map((range, index) => (
                    <div className="ts-drawer-row" key={index} onFocus={() => setActiveRange(index)}>
                      {resliceRanges.length > 1 && <span className="ts-muted">第 {index + 1} 段</span>}
                      <input
                        aria-label={`第 ${index + 1} 段起点`}
                        placeholder="起点 00:00"
                        value={range.start}
                        onChange={e => updateRange(index, 'start', e.target.value)}
                      />
                      <input
                        aria-label={`第 ${index + 1} 段终点`}
                        placeholder="终点 45:00"
                        value={range.end}
                        onChange={e => updateRange(index, 'end', e.target.value)}
                      />
                      {resliceRanges.length > 1 && (
                        <button
                          type="button"
                          className="button ghost small danger-text"
                          onClick={() => {
                            setResliceRanges(previous => previous.filter((_, i) => i !== index));
                            setActiveRange(Math.min(index, resliceRanges.length - 2));
                          }}
                        >
                          删除
                        </button>
                      )}
                    </div>
                  ))}
                  <div className="ts-drawer-row">
                    <button
                      type="button"
                      className="button small"
                      disabled={busy}
                      onClick={() => {
                        setResliceRanges(previous => [...previous, emptyRange]);
                        setActiveRange(resliceRanges.length);
                      }}
                    >
                      + 添加一段
                    </button>
                    <label className="ts-limit-select">
                      <span>出稿</span>
                      <select
                        aria-label="重切出稿条数"
                        value={resliceMaxCandidates}
                        disabled={busy}
                        onChange={event => setResliceMaxCandidates(Number(event.target.value) || 6)}
                      >
                        {[4, 5, 6, 7, 8, 9, 10, 11, 12].map(count => (
                          <option key={count} value={count}>
                            {count} 条
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="submit" className="button primary small" disabled={resliceDisabled}>
                      开始按范围重切
                    </button>
                  </div>
                </form>
              </div>
            )}

            {drawer === 'transcript' && (
              <div className="ts-drawer ts-transcript-drawer crystal-subpanel">
                <div className="ts-drawer-head">
                  <strong>整场逐字稿与手动补选</strong>
                  <div className="ts-drawer-row">
                    <input
                      aria-label="搜索逐字稿"
                      placeholder="查找关键词…"
                      value={textQuery}
                      onChange={e => { setTextQuery(e.target.value); setTextPage(0); }}
                    />
                    <button type="button" className="button ghost small" onClick={() => setDrawer(null)}>关闭</button>
                  </div>
                </div>
                <form
                  className="ts-drawer-row"
                  onSubmit={event => {
                    event.preventDefault();
                    void perform(async () => {
                      const candidate = await window.workbench.supplementTextJob(job.id, inputTime(startAt), inputTime(endAt));
                      setJobs(await window.workbench.listTextJobs());
                      setClipId(candidate.id);
                      setDraft(null);
                      setSelections([]);
                      setDrawer(null);
                    });
                  }}
                >
                  <input aria-label="补选起点" placeholder="起点 00:00" value={startAt} onChange={e => setStartAt(e.target.value)} />
                  <input aria-label="补选终点" placeholder="终点 05:00" value={endAt} onChange={e => setEndAt(e.target.value)} />
                  <button type="submit" className="button primary small" disabled={busy || dirty || job.status === 'running' || !startAt || !endAt}>
                    在此范围补选
                  </button>
                  <select
                    value={transcriptTimeTarget}
                    onChange={e => setTranscriptTimeTarget(e.target.value === 'reslice' ? 'reslice' : 'supplement')}
                  >
                    <option value="supplement">点选时间填入补选</option>
                    <option value="reslice">点选时间填入重切第 {activeRange + 1} 段</option>
                  </select>
                </form>
                <div className="ts-source-scroll">
                  {filtered.slice(textPage * pageSize, (textPage + 1) * pageSize).map(unit => (
                    <div className="ts-source-row" key={unit.id}>
                      <span className="ts-time-code">{label(unit)}</span>
                      <span className="ts-source-text">{unit.text}</span>
                      <div className="ts-source-btns">
                        <button type="button" className="ts-subtle-btn" onClick={() => setTranscriptTime('start', unit.startMs)}>设起点</button>
                        <button type="button" className="ts-subtle-btn" onClick={() => setTranscriptTime('end', unit.endMs)}>设终点</button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="ts-drawer-row">
                  <button type="button" className="button small" disabled={textPage === 0} onClick={() => setTextPage(textPage - 1)}>上一页</button>
                  <span className="ts-muted">{textPage + 1}/{pages} 页 · 共 {filtered.length} 段</span>
                  <button type="button" className="button small" disabled={textPage + 1 >= pages} onClick={() => setTextPage(textPage + 1)}>下一页</button>
                </div>
              </div>
            )}

            {drawer === 'audit' && (
              <div className="ts-drawer ts-audit-drawer crystal-subpanel">
                <div className="ts-drawer-head">
                  <strong>质量复审、初稿对比与交付记录</strong>
                  <button type="button" className="button ghost small" onClick={() => setDrawer(null)}>关闭</button>
                </div>
                {job.qualityAudit && (
                  <details open>
                    <summary>
                      本场质量复审（提名 {job.qualityAudit.proposed} 条 → 通过 {job.qualityAudit.approved} 条）
                    </summary>
                    <ul className="ts-audit-list">
                      {job.qualityAudit.decisions.map((item, i) => (
                        <li key={i}>
                          <b>{item.round ? `${item.round} · ` : ''}{item.approved ? '通过' : '未通过'} · {item.name}</b>：{item.reason}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {clip && comparison && (
                  <details>
                    <summary>模型初稿与当前稿对比</summary>
                    <div className="text-comparison-grid">
                      <div>
                        <h4>模型初稿</h4>
                        <p><b>{clip.initialEdit?.title}</b></p>
                        {comparison.before.map((p, i) => <p key={i}>{p.text}</p>)}
                      </div>
                      <div>
                        <h4>当前文字稿</h4>
                        <p><b>{clip.title}</b></p>
                        {comparison.after.map((p, i) => <p key={i}>{p.text}</p>)}
                      </div>
                    </div>
                  </details>
                )}
                {!!job.deliveries?.length && (
                  <details>
                    <summary>飞书交付记录（{job.deliveries.length}）</summary>
                    <ul className="ts-audit-list">
                      {job.deliveries.map(d => (
                        <li key={`${d.clipId}:${d.documentId}`}>
                          {d.teacher}｜{d.title} · {new Date(d.exportedAt).toLocaleString('zh-CN')}
                          {d.url && (
                            <button type="button" className="ts-chip-link" onClick={() => void perform(() => window.workbench.openFeishuDocument(d.url!))}>
                              打开文档
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {!!job.topicFeedbackUses?.length && (
                  <details>
                    <summary>本场反馈参考记录</summary>
                    <ul className="ts-audit-list">
                      {job.topicFeedbackUses.map((use, i) => (
                        <li key={i}>{topicFeedbackStageLabels[use.stage]} · 带入 {use.feedback.length} 条反馈</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}

            {/* Main Centered Editorial Canvas */}
            {clip && job.status !== 'running' ? (
              <div className="ts-canvas-scroll">
                <div className="ts-canvas-inner" key={`${clip.id}:${editorTab}`}>
                  {/* Pure Borderless Title + Quiet Metadata */}
                  <div className="ts-title-block">
                    <input
                      className="ts-title-input"
                      aria-label="交付标题"
                      value={clip.title}
                      maxLength={200}
                      disabled={busy}
                      onChange={event => change({ title: event.target.value })}
                    />
                    <div className="ts-meta-line">
                      <span>{clip.title.trim().length} 字</span>
                      <span>·</span>
                      <span className="tabular-nums">
                        原直播 {clipTime((activeTimeRange ?? clip.units[0]).startMs)}–{clipTime((activeTimeRange ?? clip.units.at(-1)!).endMs, true)}
                      </span>
                      <span>·</span>
                      <span>{estimateSpokenLabel(totalChars)}（{totalChars} 字）</span>
                      <span>·</span>
                      <span className={dirty ? 'ts-dirty-label' : ''}>{dirty ? '有未保存修改' : '已保存'}</span>
                    </div>
                    {clip.titles.length > 0 && (
                      <div className="ts-candidate-bar">
                        <span className="ts-candidate-label">备选标题</span>
                        <div className="ts-candidate-chips">
                          {clip.titles.map(title => (
                            <button
                              type="button"
                              key={title}
                              disabled={busy}
                              className={`ts-candidate-chip ${clip.title === title ? 'active' : ''}`}
                              onClick={() => change({ title })}
                            >
                              {title}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* TAB 0: 划选原文 (Clean Ink Body + Mint Hook + Soft Gray Deleted Text) */}
                  {editorTab === 'transcript' && (
                    <div className="ts-transcript-stage">
                      {(clip.hooks.length > 0 || hookPicks.length > 0) && (
                        <div className="ts-candidate-bar ts-hook-candidates">
                          {clip.hooks.length > 0 && (
                            <>
                              <span className="ts-candidate-label">备选开头</span>
                              <div className="ts-candidate-chips">
                                {clip.hooks.map((hook, i) => {
                                  const hookText = textOf(unitFor(hook), hook);
                                  const currentHookText = hookPicks.map(p => textOf(unitFor(p), p)).join('');
                                  return (
                                    <button
                                      type="button"
                                      key={i}
                                      disabled={busy}
                                      className={`ts-candidate-chip hook ${currentHookText === hookText ? 'active' : ''}`}
                                      onClick={() => chooseHook(hook)}
                                    >
                                      {hookText}
                                    </button>
                                  );
                                })}
                              </div>
                            </>
                          )}
                          {hookPicks.length > 0 && (
                            <label className="ts-inline-check">
                              <input
                                type="checkbox"
                                checked={clip.repeatHook}
                                disabled={busy}
                                onChange={event => setRepeat(event.target.checked)}
                              />
                              <span>开头在正文原位置也保留</span>
                            </label>
                          )}
                        </div>
                      )}
                      <div className="ts-legend-row">
                        <span>划选下方文字后在底部液态胶囊操作（支持跨多段划选、跳字拼开头、拆出独立段调序）</span>
                        <div className="ts-legend-dots">
                          <span><i className="lg-dot hook" />开头</span>
                          <span><i className="lg-dot body" />保留正文</span>
                          <span><i className="lg-dot drop" />未选/删去</span>
                        </div>
                      </div>
                      <div
                        className="ts-original"
                        onMouseUp={event => {
                          const next = selectionsInContainer(event.currentTarget, clip.units);
                          if (next.length) setSelections(next);
                          else setSelections([]);
                        }}
                        onKeyUp={event => {
                          const next = selectionsInContainer(event.currentTarget, clip.units);
                          setSelections(next);
                        }}
                      >
                        {clip.units.map(unit => (
                          <div className="ts-unit-row" key={unit.id}>
                            <span className="ts-unit-time">{clipTime(unit.startMs)}</span>
                            <p data-unit-id={unit.id} title={label(unit)} className="ts-original-line">
                              {originalMarks(unit, clip, moved).map((m, i) => (
                                <span className={m.className || 'ts-unpicked'} key={i}>{m.text}</span>
                              ))}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* TAB 1: 通读成片 (Pure Teleprompter View + Direct Paragraph Reordering) */}
                  {editorTab === 'readout' && (
                    <div className="ts-readout-stage">
                      {hookPicks.length > 0 && (
                        <div className="ts-hook-quote">
                          <span>开头钩子</span>
                          <p>{hookPicks.map(pick => textOf(unitFor(pick), pick)).join(' … ')}</p>
                        </div>
                      )}
                      <div className="ts-readout-body">
                        {clip.body.length > 0 ? (
                          clip.body.map((pick, i) => (
                            <div
                              className={`ts-readout-row ${moved.has(i) ? 'moved' : ''}`}
                              key={`${pick.id}:${pick.ranges.map(([a, b]) => `${a}-${b}`).join(',')}`}
                            >
                              <p>{textOf(unitFor(pick), pick)}</p>
                              {clip.body.length > 1 && (
                                <div className="ts-readout-order" aria-label="调整段落顺序">
                                  <button
                                    type="button"
                                    className="ts-order-icon-btn"
                                    title="上移一段"
                                    disabled={busy || i === 0}
                                    onClick={() => move(i, -1)}
                                  >
                                    ↑
                                  </button>
                                  <button
                                    type="button"
                                    className="ts-order-icon-btn"
                                    title="下移一段"
                                    disabled={busy || i === clip.body.length - 1}
                                    onClick={() => move(i, 1)}
                                  >
                                    ↓
                                  </button>
                                </div>
                              )}
                            </div>
                          ))
                        ) : (
                          <p className="ts-muted">尚未选中正文内容，可切回「划选原文」勾选保留句。</p>
                        )}
                      </div>

                      <div className="ts-readout-tools">
                        <button
                          type="button"
                          className="button small"
                          disabled={busy || !sequence.length || !clip.title.trim()}
                          onClick={() => void perform(async () => {
                            await save();
                            updateSaved(await window.workbench.reviewTextClip(job.id, clip.id));
                          })}
                        >
                          用 DeepSeek 检查口播衔接
                        </button>
                        <span className="ts-muted ts-readout-hint">
                          点每段右侧 ↑ ↓ 调顺序；如需调句内几个字，回「划选原文」划字后点「拆出独立段」
                        </span>
                      </div>

                      {clip.review && (
                        <div className="ts-review-box crystal-subpanel">
                          <p><b>衔接检查结论：</b>{clip.review.summary}</p>
                          {clip.review.issues.length > 0 && (
                            <ol>
                              {clip.review.issues.map((issue, i) => (
                                <li key={i}>
                                  <blockquote>
                                    {sequence[issue.from - 1]?.text}
                                    {issue.to !== issue.from && ` ｜ ${sequence[issue.to - 1]?.text}`}
                                  </blockquote>
                                  <span>{issue.why} {issue.suggestion}</span>
                                </li>
                              ))}
                            </ol>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Unified Bottom AI Feedback Strip */}
                  <div className="ts-bottom-strip">
                    <div className="ts-strip-row">
                      <div className="ts-strip-group">
                        <span className="ts-muted">给 AI 反馈</span>
                        <button
                          type="button"
                          disabled={busy}
                          className={`ts-pill-action ${topicVerdict === 'good' || qualityFeedback?.verdict === 'good' || (clip.confirmedFinal && finalVersionMatches(clip)) ? 'active' : ''}`}
                          onClick={() => {
                            setTopicVerdict(prev => (prev === 'good' ? null : 'good'));
                            setTopicReason(
                              clip.confirmedFinal?.note
                              || (qualityFeedback?.verdict === 'good' ? qualityFeedback.reason : ''),
                            );
                            setAlsoCollectShortExample(false);
                            setFeedbackMessage('');
                          }}
                        >
                          {clip.confirmedFinal && finalVersionMatches(clip)
                            ? `值得做 · 已记住改法 v${clip.confirmedFinal.revision}`
                            : '值得做（记住改法）'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          className={`ts-pill-action ${topicVerdict === 'bad' || qualityFeedback?.verdict === 'bad' ? 'active' : ''}`}
                          onClick={() => {
                            setTopicVerdict(prev => (prev === 'bad' ? null : 'bad'));
                            setTopicReason(qualityFeedback?.verdict === 'bad' ? qualityFeedback.reason : '');
                            setAlsoCollectShortExample(false);
                            setFeedbackMessage('');
                          }}
                        >
                          不值得做
                        </button>
                        <select
                          className="ts-pill-select"
                          aria-label="其他未采用原因"
                          value={topicVerdict && !['good', 'bad'].includes(topicVerdict) ? topicVerdict : ''}
                          disabled={busy}
                          onChange={e => {
                            const verdict = (e.target.value || null) as TextTopicVerdict | null;
                            setTopicVerdict(verdict);
                            setTopicReason(dispositionFeedback?.verdict === verdict ? dispositionFeedback.reason : '');
                            setAlsoCollectShortExample(false);
                            setFeedbackMessage('');
                          }}
                        >
                          <option value="">其他原因…</option>
                          <option value="incomplete">原话没讲完整</option>
                          <option value="duplicate">已做过/重复</option>
                          <option value="deferred">暂不采用</option>
                        </select>
                        {(qualityFeedback || dispositionFeedback || (clip.confirmedFinal && clip.confirmedFinal.status !== 'withdrawn')) && (
                          <button
                            type="button"
                            className="ts-subtle-btn"
                            disabled={busy}
                            onClick={() => void perform(async () => {
                              if (qualityFeedback || dispositionFeedback) {
                                updateTopicFeedback(await window.workbench.clearTextTopicFeedback(job.id, clip.id));
                              }
                              if (clip.confirmedFinal && clip.confirmedFinal.status !== 'withdrawn') {
                                updateSaved(await window.workbench.withdrawTextFinal(job.id, clip.id));
                              }
                              setFeedbackMessage('');
                            })}
                          >
                            清除反馈
                          </button>
                        )}
                      </div>
                      {!clip.confirmedFinal && clip.learning && clip.initialEdit && JSON.stringify(clip.initialEdit) !== JSON.stringify(clip.learning.edit) && (
                        <span className="ts-muted ts-readout-hint">已随飞书导出自动记住改法</span>
                      )}
                    </div>

                    {/* Saved feedback summary line */}
                    {(qualityFeedback || dispositionFeedback) && !topicVerdict && (
                      <div className="ts-saved-fb-line">
                        {qualityFeedback && <span><b>{topicVerdictLabels[qualityFeedback.verdict]}：</b>{qualityFeedback.reason}</span>}
                        {dispositionFeedback && <span><b>{topicVerdictLabels[dispositionFeedback.verdict]}：</b>{dispositionFeedback.reason}</span>}
                      </div>
                    )}

                    {/* Unified feedback inline form */}
                    {topicVerdict && (
                      <form
                        className="ts-inline-pop column crystal-subpanel"
                        onSubmit={e => {
                          e.preventDefault();
                          const reason = topicReason.trim();
                          if (topicVerdict !== 'good' && !reason) return;
                          if (busy) return;
                          void perform(async () => {
                            let latestClip = clip;
                            if (topicVerdict === 'good') {
                              const savedClip = await save();
                              if (savedClip) latestClip = savedClip;
                              const noteText = reason || '值得做，按当前改法沉淀';
                              const rated = await window.workbench.rateTextTopic(job.id, clip.id, 'good', noteText);
                              updateTopicFeedback(rated);
                              let remembered = false;
                              if (job.teacher && latestClip.body.length > 0 && latestClip.initialEdit) {
                                const confirmed = await window.workbench.confirmTextFinal(job.id, clip.id, reason, {
                                  title: latestClip.title,
                                  hook: latestClip.hook,
                                  ...(latestClip.hookPicks?.length ? { hookPicks: latestClip.hookPicks } : {}),
                                  repeatHook: latestClip.repeatHook,
                                  body: latestClip.body,
                                });
                                updateSaved(confirmed);
                                remembered = true;
                              }
                              if (alsoCollectShortExample && job.teacher && latestClip.title.trim()) {
                                const hookText = allHookPicks(latestClip).map(pick => textOf(unitFor(pick), pick)).join(' ').trim();
                                const excerpt = readingOrder(latestClip).map(part => part.text).join('').slice(0, 320);
                                await window.workbench.addShortExampleFromClip({
                                  teacherName: job.teacher,
                                  kind: 'positive',
                                  title: latestClip.title.trim(),
                                  hook: hookText || undefined,
                                  excerpt,
                                  note: reason || undefined,
                                  sourceLabel: job.name ? `工作台收录（${job.name}）` : '工作台选稿收录',
                                });
                                await onAccountsChanged?.();
                              }
                              setFeedbackMessage(
                                remembered
                                  ? (alsoCollectShortExample && job.teacher
                                    ? `已记录「值得做 ＋ 本次改法」，并收进「${job.teacher}」精选短例库。`
                                    : '已记录「值得做」，并记住本次标题、开头与正文的改法对比。')
                                  : (!job.teacher
                                    ? '已记录「值得做」（补充老师姓名后即可同步记住该老师的改法）。'
                                    : '已记录「值得做」。'),
                              );
                            } else {
                              const rated = await window.workbench.rateTextTopic(job.id, clip.id, topicVerdict, reason);
                              updateTopicFeedback(rated);
                              if (topicVerdict === 'bad' && alsoCollectShortExample && job.teacher && clip.title.trim()) {
                                const hookText = allHookPicks(clip).map(pick => textOf(unitFor(pick), pick)).join(' ').trim();
                                const excerpt = sequence.map(part => part.text).join('').slice(0, 320);
                                await window.workbench.addShortExampleFromClip({
                                  teacherName: job.teacher,
                                  kind: 'negative',
                                  title: clip.title.trim(),
                                  hook: hookText || undefined,
                                  excerpt,
                                  note: reason,
                                  sourceLabel: job.name ? `工作台收录（${job.name}）` : '工作台选稿收录',
                                });
                                await onAccountsChanged?.();
                                setFeedbackMessage(`已保存反馈，并收进「${job.teacher}」反例短例库。`);
                              }
                            }
                            setTopicVerdict(null);
                            setTopicReason('');
                            setAlsoCollectShortExample(false);
                          });
                        }}
                      >
                        <div className="ts-drawer-row">
                          <input
                            autoFocus
                            aria-label="反馈原因"
                            placeholder={
                              topicVerdict === 'good'
                                ? '选填：写一句为什么值得做或为什么这么改（不填也能直接提交）'
                                : `写下「${topicVerdictLabels[topicVerdict]}」的具体原因（例如：只有报分数，没有讲怎么选）`
                            }
                            maxLength={800}
                            value={topicReason}
                            onChange={e => setTopicReason(e.target.value)}
                          />
                          <button
                            type="submit"
                            className="button primary small"
                            disabled={busy || (topicVerdict !== 'good' && !topicReason.trim())}
                          >
                            {topicVerdict === 'good' ? '确认反馈' : '保存反馈'}
                          </button>
                          <button
                            type="button"
                            className="button ghost small"
                            onClick={() => { setTopicVerdict(null); setTopicReason(''); setAlsoCollectShortExample(false); }}
                          >
                            取消
                          </button>
                        </div>
                        {(topicVerdict === 'good' || topicVerdict === 'bad') && job.teacher && sequence.length > 0 && (
                          <label className="ts-inline-check" style={{ marginLeft: 0 }}>
                            <input
                              type="checkbox"
                              checked={alsoCollectShortExample}
                              disabled={busy}
                              onChange={e => setAlsoCollectShortExample(e.target.checked)}
                            />
                            <span>
                              {topicVerdict === 'good'
                                ? `同时收进「${job.teacher}」精选短例库（正例）`
                                : `同时收进「${job.teacher}」精选短例库（反例避坑）`}
                            </span>
                          </label>
                        )}
                      </form>
                    )}

                    {feedbackMessage && <p className="ts-saved-fb-line ok" role="status">{feedbackMessage}</p>}
                  </div>
                </div>
              </div>
            ) : (
              <div className="ts-canvas-empty">
                <p>{job.status === 'running' ? (job.message || '正在后台生成文字候选…') : (job.message || '请选择左侧一条候选开始改稿')}</p>
              </div>
            )}

            {/* Morphing Floating Liquid Glass Capsule Dock */}
            {clip && job.status !== 'running' && (
              <div className="ts-dock-wrap">
                <div className={`ts-liquid-dock crystal-capsule ${selections.length > 0 && editorTab === 'transcript' ? 'expanded' : 'compact'}`}>
                  {selections.length > 0 && editorTab === 'transcript' ? (
                    <>
                      <span className="ts-dock-badge">
                        已选 {selectedCharCount} 字{selections.length > 1 ? `（跨 ${selections.length} 段）` : ''}
                      </span>
                      <span className="ts-dock-sep" />
                      <button type="button" className="ts-dock-btn hook" disabled={busy} onClick={() => applyHook('replace')}>
                        设为开头
                      </button>
                      <button type="button" className="ts-dock-btn" disabled={busy} onClick={() => applyHook('append')}>
                        追加开头
                      </button>
                      {hookPicks.length > 0 && (
                        <button
                          type="button"
                          className="ts-dock-btn muted"
                          disabled={busy}
                          onClick={() => applyHook('remove', selectionTouchesHook ? selections : [])}
                        >
                          {selectionTouchesHook ? '取消选中开头' : '清空开头'}
                        </button>
                      )}
                      <button type="button" className="ts-dock-btn" disabled={busy} onClick={() => splitSelected()}>
                        拆出独立段
                      </button>
                      <button type="button" className="ts-dock-btn" disabled={busy} onClick={() => mark(true)}>
                        正文保留
                      </button>
                      <button type="button" className="ts-dock-btn remove" disabled={busy} onClick={() => mark(false)}>
                        移出删去
                      </button>
                      <span className="ts-dock-sep" />
                    </>
                  ) : (
                    <>
                      <span className="ts-dock-status">
                        {dirty ? '有未保存修改' : `${estimateSpokenLabel(totalChars)} · 已保存`}
                      </span>
                      {hookPicks.length > 0 && editorTab === 'transcript' && (
                        <button
                          type="button"
                          className="ts-dock-btn muted"
                          disabled={busy}
                          onClick={() => applyHook('remove', [])}
                        >
                          清空开头
                        </button>
                      )}
                    </>
                  )}

                  {dirty && (
                    <button
                      type="button"
                      className="ts-dock-btn muted"
                      disabled={busy}
                      onClick={() => { setDraft(saved ?? null); setDirty(false); setSelections([]); }}
                    >
                      撤销
                    </button>
                  )}
                  <button
                    type="button"
                    className="ts-dock-save"
                    disabled={busy || !dirty || !clip.title.trim()}
                    onClick={() => void perform(save)}
                  >
                    保存改稿
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Feishu Export Native Crystal Dialog */}
      <dialog ref={exportDialog} className="text-export-dialog crystal-dialog" onCancel={event => { if (busy) event.preventDefault(); }}>
        {clip && job && (
          <form
            onSubmit={event => {
              event.preventDefault();
              void perform(async () => {
                await save();
                setExported(await window.workbench.exportTextClip(job.id, clip.id, feishuFolder, teacher));
                exportDialog.current?.close();
                setJobs(await window.workbench.listTextJobs());
                setDestinations(await window.workbench.getTextExportDestinations());
              });
            }}
          >
            <h2>导出到飞书</h2>
            <label>
              直播老师姓名（必填）
              <input
                autoFocus
                aria-label="直播老师姓名"
                list="text-replay-teachers"
                required
                maxLength={40}
                value={teacher}
                disabled={busy}
                onChange={event => {
                  setTeacher(event.target.value);
                  setFeishuFolder(destinations[event.target.value.trim()] ?? '');
                }}
              />
            </label>
            <label>
              飞书交付位置（可选）
              <input
                aria-label="飞书交付文件夹"
                placeholder="文档、知识库文档或云盘文件夹链接；留空新建"
                value={feishuFolder}
                disabled={busy}
                onChange={event => setFeishuFolder(event.target.value)}
              />
            </label>
            <p className="ts-muted">
              {/\/(?:wiki|docx)\//.test(feishuFolder)
                ? '追加到已有文档，按导入日期归档并自动续接切片编号，同时自动写入排期表与表现明细文字稿。'
                : `新文档：${teacher.trim() || '老师姓名'}｜${clip.title}（同时自动写入排期表与表现明细文字稿）`}
            </p>
            {error && <p className="ts-banner error" role="alert">{error}</p>}
            <div className="ts-dialog-actions">
              <button type="button" className="button ghost" disabled={busy} onClick={() => { exportDialog.current?.close(); setError(''); }}>
                取消
              </button>
              <button type="submit" className="ts-primary-cta small" disabled={busy || !teacher.trim()}>
                {busy ? '正在导出…' : '确认导出'}
              </button>
            </div>
          </form>
        )}
      </dialog>
      {/* Auto Production Dialog — Clean, 1-click non-blocking background queue */}
      <dialog ref={produceDialog} className="text-export-dialog crystal-dialog">
        {clip && job && (
          <form
            onSubmit={event => {
              event.preventDefault();
              setProduceBusy(true);
              setProduceError('');
              void (async () => {
                try {
                  await save();
                  const tKey = (job.teacher || '').trim();
                  if (tKey) {
                    try {
                      const savedMap = JSON.parse(localStorage.getItem('liveclip_teacher_framing_v1') || '{}') as Record<string, string>;
                      savedMap[tKey] = produceFraming;
                      localStorage.setItem('liveclip_teacher_framing_v1', JSON.stringify(savedMap));
                    } catch {
                      // ignore storage error
                    }
                  }
                  const effectiveTemplate = produceFraming === 'clean_full' ? 'clean' : produceTemplate;
                  if (window.workbench.enqueueClipAutoProduction) {
                    await window.workbench.enqueueClipAutoProduction({
                      jobId: job.id,
                      clipId: clip.id,
                      templateId: effectiveTemplate,
                      framingPreset: produceFraming,
                      headline: produceHeadline.trim() || undefined,
                      subHeadline: produceSubHeadline.trim() || undefined,
                      localSourcePath: produceLocalSource.trim() || undefined,
                    });
                    setProduceQueueMinimized(false);
                    setProduceHeadline('');
                    setProduceSubHeadline('');
                    setProduceLocalSource('');
                    produceDialog.current?.close();
                  } else {
                    await window.workbench.produceClipAuto({
                      jobId: job.id,
                      clipId: clip.id,
                      templateId: effectiveTemplate,
                      framingPreset: produceFraming,
                      headline: produceHeadline.trim() || undefined,
                      subHeadline: produceSubHeadline.trim() || undefined,
                      localSourcePath: produceLocalSource.trim() || undefined,
                    });
                    produceDialog.current?.close();
                  }
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err);
                  setProduceError(msg.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, ''));
                } finally {
                  setProduceBusy(false);
                }
              })();
            }}
          >
            <h2>自动出片与双封面</h2>
            <p className="ts-muted">
              后台自动按你的定稿精准剪成成片、配齐动效字幕与白描边竖/横双封面，并存入独立文件夹。点完即可继续选下一条，不用干等。
            </p>
            <label>
              老师机位与画面构图（自动按老师记住）
              <select
                value={produceFraming}
                disabled={produceBusy}
                onChange={e => {
                  const v = e.target.value as typeof produceFraming;
                  setProduceFraming(v);
                  setProduceTemplate(v === 'clean_full' ? 'clean' : 'black_gold');
                }}
              >
                <option value="standard">标准去顶部海报（常规竖屏直播间，推荐）</option>
                <option value="trim_right_poster">去顶部＋右侧贴片（自动裁净右侧红白排期条）</option>
                <option value="clean_full">原画干净机位（适合曾老师等无顶部海报画面）</option>
              </select>
            </label>
            <p className="ts-muted" style={{ margin: '-4px 0 4px', fontSize: 12.5 }}>
              自动套用该老师在「审阅 → 美颜底表」保存的自然美颜参数（正片＋双封面同步生效）。
            </p>
            <details style={{ marginTop: 4 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, opacity: 0.78, userSelect: 'none' }}>
                更多选项（微调封面标题 / 改选本地视频）
              </summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
                <label>
                  封面主标题（留空自动生成）
                  <input
                    value={produceHeadline}
                    disabled={produceBusy}
                    placeholder={clip.title}
                    onChange={e => setProduceHeadline(e.target.value)}
                  />
                </label>
                <label>
                  封面副标题（选填）
                  <input
                    value={produceSubHeadline}
                    disabled={produceBusy}
                    placeholder="留空自动提炼吸睛短句"
                    onChange={e => setProduceSubHeadline(e.target.value)}
                  />
                </label>
                <label>
                  改用本地原片视频（在线读取失败时再选）
                  <div className="input-action">
                    <input
                      value={produceLocalSource}
                      readOnly
                      placeholder="默认自动读取回放，无需手动下载"
                    />
                    <button
                      type="button"
                      disabled={produceBusy}
                      onClick={() => {
                        void window.workbench.selectFiles({ type: 'video', multiple: false }).then(files => {
                          if (files[0]) setProduceLocalSource(files[0]);
                        });
                      }}
                    >
                      选本地视频
                    </button>
                  </div>
                </label>
              </div>
            </details>
            {produceError && <p className="ts-banner error" role="alert">{produceError}</p>}
            <div className="ts-dialog-actions">
              <button
                type="button"
                className="button ghost"
                disabled={produceBusy}
                onClick={() => produceDialog.current?.close()}
              >
                取消
              </button>
              <button type="submit" className="ts-primary-cta small" disabled={produceBusy}>
                {produceBusy ? '正在加入队列…' : '开始后台出片'}
              </button>
            </div>
          </form>
        )}
      </dialog>
      {/* Floating Non-Blocking Background Production Queue */}
      {produceTasks.length > 0 && (
        <aside
          aria-label="后台出片队列"
          style={{
            position: 'fixed',
            right: 22,
            bottom: 22,
            width: produceQueueMinimized ? 236 : 368,
            maxHeight: '52vh',
            overflowY: 'auto',
            zIndex: 60,
            borderRadius: 18,
            padding: produceQueueMinimized ? '10px 14px' : '14px 16px',
            background: 'var(--crystal-surface, rgba(255, 255, 255, 0.92))',
            backdropFilter: 'blur(24px)',
            WebkitBackdropFilter: 'blur(24px)',
            border: '1px solid var(--crystal-border, rgba(148, 163, 184, 0.35))',
            boxShadow: '0 14px 38px rgba(15, 23, 42, 0.18)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>
              后台出片（{produceTasks.filter(t => t.status === 'running' || t.status === 'queued').length > 0
                ? `进行中 ${produceTasks.filter(t => t.status === 'running' || t.status === 'queued').length}`
                : `已完成 ${produceTasks.filter(t => t.status === 'done').length}`}）
            </strong>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {!produceQueueMinimized && produceTasks.some(t => t.status === 'done' || t.status === 'failed' || t.status === 'canceled') && (
                <button
                  type="button"
                  className="button ghost small"
                  style={{ padding: '2px 8px', fontSize: 12 }}
                  onClick={() => void window.workbench.clearFinishedAutoProductionTasks?.()}
                >
                  清空已结束
                </button>
              )}
              <button
                type="button"
                className="button ghost small"
                style={{ padding: '2px 8px', fontSize: 12 }}
                onClick={() => setProduceQueueMinimized(v => !v)}
              >
                {produceQueueMinimized ? '展开' : '收起'}
              </button>
            </div>
          </div>
          {!produceQueueMinimized && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
              {produceTasks.map(task => (
                <div
                  key={task.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 12,
                    background: 'rgba(148, 163, 184, 0.1)',
                    border: '1px solid rgba(148, 163, 184, 0.18)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {task.teacher} · {task.title}
                    </span>
                    <span style={{ fontSize: 12, opacity: 0.72, whiteSpace: 'nowrap' }}>
                      {task.status === 'running'
                        ? `${Math.max(0, Math.min(100, Math.round(task.percent)))}%`
                        : task.status === 'queued'
                          ? '排队中'
                          : task.status === 'done'
                            ? '已完成'
                            : task.status === 'canceled'
                              ? '已取消'
                              : '失败'}
                    </span>
                  </div>
                  {(task.status === 'running' || task.status === 'queued') && (
                    <>
                      <div style={{ fontSize: 12, opacity: 0.78 }}>{task.message}</div>
                      <div style={{ height: 5, borderRadius: 999, background: 'rgba(148, 163, 184, 0.22)', overflow: 'hidden' }}>
                        <div
                          style={{
                            width: `${Math.max(4, Math.min(100, task.percent))}%`,
                            height: '100%',
                            borderRadius: 999,
                            background: 'linear-gradient(90deg, #2563eb, #3b82f6)',
                            transition: 'width 0.35s ease',
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="button ghost small"
                          style={{ padding: '2px 8px', fontSize: 12 }}
                          onClick={() => void window.workbench.cancelAutoProductionTask?.(task.id)}
                        >
                          取消
                        </button>
                      </div>
                    </>
                  )}
                  {task.status === 'done' && task.result && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12, color: '#059669' }}>{task.message}</span>
                        <button
                          type="button"
                          className="button secondary small"
                          style={{ padding: '3px 10px', fontSize: 12 }}
                          onClick={() => void window.workbench.openPath(task.result!.outputDir)}
                        >
                          打开文件夹
                        </button>
                      </div>
                      {task.result.assetUsageSummary && (
                        <span style={{ fontSize: 11.5, color: '#475569' }}>
                          素材：{task.result.assetUsageSummary}
                        </span>
                      )}
                    </div>
                  )}
                  {task.status === 'failed' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span style={{ fontSize: 12, color: '#dc2626', wordBreak: 'break-word' }}>{task.error || task.message}</span>
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="button secondary small"
                          style={{ padding: '3px 10px', fontSize: 12 }}
                          onClick={() => {
                            void window.workbench.enqueueClipAutoProduction?.({
                              jobId: task.jobId,
                              clipId: task.clipId,
                              templateId: task.templateId,
                            });
                          }}
                        >
                          重试
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </aside>
      )}
    </section>
  );
}
