"use client";

// Claude's work on a task, in its detail above the Blocked reason: the newest
// run of its stage, what a person can decide about it, and the older runs.
// Text from Claude is plain text, except the summary, which goes through the
// sanitiser as the comment made of it does. Which run and which buttons:
// ui/runs/runValues.ts.
import { useId, useRef, useState } from "react";
import { formatDateTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { formatDuration } from "@/lib/estimates";
import { fileUrl } from "@/lib/files";
import { markdownToHtml, onlyRepoLinks } from "@/lib/richText";
import type { RunSignals } from "@/lib/live";
import type { AiRunner, Decision, RunView, TaskRun } from "@/lib/workflow";
import type { TaskDetail } from "@/lib/taskDetail";
import { RichText } from "@/ui/RichText";
import { RunChip } from "./RunChip";
import { RunFeed } from "./RunFeed";
import { isActiveRun, limitLine, ownMove, runLabel, runnerNotice, runOffers, usageLine } from "./runValues";
import { useRun } from "./useRun";

export type RunPanelVals = {
  taskId: string;
  /** The run to show; null: the task's AI stage has none yet. */
  runId: string | null;
  runs: TaskDetail["runs"];
  aiStage: boolean;
  cardRun: TaskRun | undefined;
  stageName: (statusId: string) => string;
  person: (userId: string) => string;
  member: boolean;
  runner: AiRunner | null;
  /** The person's own move of the task isn't answered yet: nothing is started until it is. */
  moving: boolean;
  /** Where the server has the task: its status, parent and project. */
  place: string;
  prefs: DateFormatPrefs;
  slug: string;
  signals: RunSignals;
  confirmCancel: (go: () => void) => void;
};

const BUTTON = "zt-run-btn h-[34px] cursor-pointer rounded-[8px] border border-solid px-[14px] font-sans text-[13px] font-medium disabled:cursor-default disabled:opacity-50";
const PRIMARY = `${BUTTON} border-[#0070C9] bg-[#0070C9] text-white`;
const PLAIN = `${BUTTON} zt-btn border-[#E5E7EB] bg-white text-[#374151]`;
const MUTED = "m-0 text-[13px] leading-[20px] text-[#6B7280]";
const LINK = "zt-run-btn cursor-pointer self-start border-0 bg-transparent p-0 font-sans text-[13px] font-medium text-[#0060AD]";
const FIELD = "zt-soft-focus box-border w-full resize-y rounded-[8px] border border-solid border-[#E5E7EB] bg-white p-[8px_10px] font-sans text-[14px] font-normal leading-[20px] text-[#111827]";

/** What a refused action says. */
const REFUSED: Record<string, string> = {
  already_decided: "Someone else already decided",
  too_many_rounds: "No rounds of changes are left",
  runner_off: "The AI runner is offline",
  guest_access: "A guest can open this project, so Claude can't work here",
  forbidden: "Only the owner or a manager can do that",
};

export function RunPanel({ v }: { v: RunPanelVals }) {
  // The run made here by Start or Retry, shown until the task says which run is its newest.
  const [started, setStarted] = useState<{ id: string; over: string | null } | null>(null);
  // An older run being looked at, until the newest is another.
  const [picked, setPicked] = useState<{ id: string; over: string | null } | null>(null);
  const [listOpen, setListOpen] = useState(false);
  // `seen`: what was shown when it first appeared; it goes when that changes.
  const [message, setMessage] = useState<{ text: string; seen: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  // Kept here: what was typed outlives the field when someone else decides first.
  const [draft, setDraft] = useState<{ requestId: string; runId: string; text: string; own?: string } | null>(null);
  const section = useRef<HTMLElement>(null);
  // Neither outlives the run it was chosen over, also if that one comes back.
  if (started && started.over !== v.runId) setStarted(null);
  const latest = started && started.over === v.runId ? started.id : v.runId;
  if (picked && picked.over !== latest) setPicked(null);
  const shownId = picked && picked.over === latest ? picked.id : latest;
  const { run, events, failed, reload } = useRun(v.slug, shownId, v.member, v.signals);

  const show = (next: { id: string; over: string | null } | null) => {
    // The button pressed goes away: focus stays in the panel.
    section.current?.focus();
    setPicked(next);
    setListOpen(false);
    setMessage(null);
  };

  const act = async (name: "run.start" | "run.cancel" | "run.decide", body: object) => {
    // Before the button is disabled, which would drop the focus.
    section.current?.focus();
    setBusy(true);
    setMessage(null);
    // Without a tab id: this tab reads the change from the live events, like everyone's.
    const { error, runId } = await fetch(`/api/w/${encodeURIComponent(v.slug)}/m/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(async (res) => {
        const answer = (await res.json().catch(() => ({}))) as { error?: string; result?: { run?: { id: string } } };
        return res.ok ? { error: "", runId: answer.result?.run?.id } : { error: answer.error ?? "error", runId: undefined };
      })
      .catch(() => ({ error: "network", runId: undefined }));
    // A new run is shown at once, so Start and Retry can't be pressed for it again.
    if (name === "run.start" && runId) setStarted({ id: runId, over: v.runId });
    // Buttons stay off until the run is as it is now.
    await reload();
    if (error) setMessage({ text: REFUSED[error] ?? "That didn’t work. Check the run and try again.", seen: null });
    else setDraft(null);
    setBusy(false);
  };

  // The card's run is what is known before the run itself is read.
  const card = v.cardRun?.id === shownId ? v.cardRun : undefined;
  const known: TaskRun | undefined = run ? { id: run.id, state: run.state, wait: run.wait, until: run.until, outcome: run.result?.outcome } : card && { ...card, outcome: v.runs.find((r) => r.id === card.id)?.outcome };
  const statusId = v.runs.find((r) => r.id === shownId)?.statusId;
  const stage = run?.stage ?? (statusId ? v.stageName(statusId) : "");
  const now = new Date();
  const label = known && runLabel(known, v.runner, now, v.prefs);
  const canStart = v.member && v.aiStage && !!v.runner;
  const offers = run && runOffers(run, { member: v.member, retry: canStart && shownId === latest });
  const notice = runnerNotice(v.runner, shownId ? (known?.state ?? "succeeded") : null);
  const shown = `${shownId}:${known?.state}`;
  if (message && !busy) {
    if (message.seen === null) setMessage({ ...message, seen: shown });
    else if (message.seen !== shown) setMessage(null);
  }
  // The person's own move ends what was asked: nobody else decided.
  const own = draft ? ownMove(draft.own, v.moving, v.place) : undefined;
  if (draft && own !== draft.own) setDraft({ ...draft, own });
  // Typed for a decision that isn't waiting any more, also when a newer run has taken the panel.
  const gone = run?.id === draft?.runId ? !!run && run.request?.id !== draft?.requestId : shownId === latest && draft?.runId !== latest;
  const lost = !busy && draft?.text.trim() && gone ? draft.text : "";
  const spent = run?.startedAt ? formatDuration(Math.max(1, Math.round(((run.finishedAt ?? now.getTime()) - run.startedAt) / 60_000))) : "";
  const usage = v.member && run ? usageLine(run.usage) : null;
  const limit = v.member && run ? limitLine(v.runner, now, v.prefs) : null;
  const older = v.runs.filter((r) => r.id !== latest && r.id !== shownId);
  const cancel = (runId: string) => v.confirmCancel(() => void act("run.cancel", { runId }));
  const cancelId = run ? (offers?.cancel ? run.id : null) : v.member && failed && isActiveRun(card) ? card!.id : null;

  return (
    <section ref={section} tabIndex={-1} aria-label="Claude" className="zt-run-panel box-border flex flex-col [gap:10px] rounded-[10px] border border-solid border-[#E5E7EB] bg-white p-[12px_14px] text-[14px] leading-[21px] text-[#111827]">
      <div className="flex flex-wrap items-center [gap:8px]">
        <span className="text-[13px] font-semibold text-[#374151]">Claude{stage && ` · ${stage}`}</span>
        {/* Only a change of state is announced. */}
        <span aria-live="polite" className="flex min-w-0">
          {label && <RunChip run={label} />}
        </span>
      </div>
      {run && (
        <p className={`${MUTED} flex flex-wrap [column-gap:12px]`}>
          {run.startedBy && <span>Started by {v.person(run.startedBy)}</span>}
          {spent && <span>Time spent: {spent}</span>}
          {run.remote?.url && (
            <a href={run.remote.url} target="_blank" rel="noopener noreferrer" className="zt-run-link text-[#0060AD]">
              Open in Claude
            </a>
          )}
          {run.remote?.state === "unavailable" && <span>Not available in the Claude app</span>}
        </p>
      )}
      {!shownId && (
        <>
          <p className={MUTED}>Claude hasn&apos;t worked on this stage</p>
          {canStart && (
            <div className="zt-run-actions">
              <button type="button" className={PRIMARY} disabled={busy || v.moving} onClick={() => void act("run.start", { taskId: v.taskId })}>
                Start
              </button>
            </div>
          )}
        </>
      )}
      {shownId && !run && !failed && <p className={MUTED}>Loading Claude&apos;s work…</p>}
      {failed && (
        <div className="flex flex-wrap items-center [gap:8px]">
          <p role="alert" className="m-0 text-[13px] text-[#B91C1C]">
            Couldn&apos;t load this run
          </p>
          <button type="button" className={PLAIN} onClick={() => void reload()}>
            Try again
          </button>
        </div>
      )}
      {notice && <p className={MUTED}>{notice}</p>}
      {events?.length === 0 && (run?.state === "queued" || run?.state === "running") && <p className={MUTED}>Waiting for Claude to start</p>}
      {run?.error?.message && (run.state === "failed" || run.state === "canceled") && <p className="m-0 whitespace-pre-wrap text-[13px] text-[#B91C1C] [overflow-wrap:anywhere]">{run.error.message}</p>}
      {run?.result && <Result result={run.result} />}
      {!!run?.request?.questions.length && run.request.kind === "input" && (
        <ol aria-label="Claude’s questions" className="m-0 flex flex-col [gap:4px] pl-[20px]">
          {run.request.questions.map((question, i) => (
            <li key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {question}
            </li>
          ))}
        </ol>
      )}
      {run?.request && offers?.decide && (
        <Decision
          key={run.request.id}
          kind={offers.decide}
          changesLeft={run.request.changesLeft}
          managersOnly={run.request.managersOnly}
          busy={busy}
          text={draft?.requestId === run.request.id ? draft.text : ""}
          onText={(text) => setDraft({ requestId: run.request!.id, runId: run.id, text })}
          decide={(decision, text) => void act("run.decide", { requestId: run.request!.id, decision, text })}
        />
      )}
      {lost && (
        <div className="flex flex-col [gap:4px]">
          {!draft?.own && (
            <p role="alert" className="m-0 text-[13px] text-[#B91C1C]">
              Someone else already decided
            </p>
          )}
          <label className="flex flex-col [gap:4px] text-[13px] text-[#6B7280]">
            What you typed
            <textarea readOnly value={lost} rows={3} className={FIELD} />
          </label>
        </div>
      )}
      {(offers?.retry || cancelId) && (
        <div className="zt-run-actions">
          {offers?.retry && (
            <button type="button" className={PRIMARY} disabled={busy || v.moving} onClick={() => void act("run.start", { taskId: v.taskId })}>
              Retry
            </button>
          )}
          {cancelId && (
            <button type="button" className={PLAIN} disabled={busy} onClick={() => cancel(cancelId)}>
              Cancel
            </button>
          )}
        </div>
      )}
      {message && !(lost && message.text === REFUSED.already_decided) && (
        <p role="alert" className="m-0 text-[13px] text-[#B91C1C]">
          {message.text}
        </p>
      )}
      {v.member && !!events?.length && <RunFeed key={shownId} events={events} running={run?.state === "running"} />}
      {usage && <p className={MUTED}>{usage}</p>}
      {limit && <p className={MUTED}>{limit}</p>}
      {shownId !== latest && (
        <button type="button" onClick={() => show(null)} className={LINK}>
          {latest ? "Back to the latest run" : "Back to this stage"}
        </button>
      )}
      {older.length > 0 && (
        <div className="flex flex-col items-start [gap:6px]">
          <button type="button" aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)} className={LINK}>
            Earlier runs
          </button>
          {listOpen && (
            <ul className="m-0 flex w-full list-none flex-col [gap:4px] p-0">
              {older.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => show({ id: r.id, over: latest })}
                    className="zt-run-btn zt-btn w-full cursor-pointer rounded-[8px] border border-solid border-[#E5E7EB] bg-white p-[6px_10px] text-left font-sans text-[13px] text-[#374151]"
                  >
                    {v.stageName(r.statusId)} · {runLabel({ id: r.id, state: r.state, wait: null, until: null, outcome: r.outcome }, null, new Date(), v.prefs).text} · {formatDateTime(r.createdAt, v.prefs)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function Result({ result }: { result: NonNullable<RunView["result"]> }) {
  const html = markdownToHtml(result.summary);
  const summary = result.repoUrl !== undefined ? onlyRepoLinks(html, result.repoUrl) : html;
  return (
    <div className="flex flex-col [gap:6px]">
      {summary && <RichText value={summary} className="zt-run-summary [overflow-wrap:anywhere]" />}
      {result.files.length > 0 && (
        <ul aria-label="Output files" className="m-0 flex list-none flex-col [gap:2px] p-0">
          {result.files.map((f) => (
            <li key={f.id}>
              <a href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer" className="zt-run-link text-[13px] text-[#0060AD] [overflow-wrap:anywhere]">
                {f.name}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What a run waits for. Text goes to Claude only as changes or an answer, so only those have a field. */
export function Decision({ kind, changesLeft, managersOnly, busy, text, onText, decide }: { kind: "start" | "result" | "input"; changesLeft: number; managersOnly?: boolean; busy: boolean; text: string; onText: (text: string) => void; decide: (decision: Decision, text: string) => void }) {
  const roundsId = useId();
  const rounds = kind === "result";
  const noRounds = rounds && changesLeft === 0;
  return (
    <div className="flex flex-col [gap:8px]">
      {managersOnly && <p className={MUTED}>Only the owner or a manager can {kind === "start" ? "approve this start" : kind === "input" ? "answer" : "ask for changes"} here.</p>}
      {/* What was typed before stays, to copy. */}
      {managersOnly && !!text && <textarea readOnly aria-label="What you typed" value={text} rows={3} className={FIELD} />}
      {kind !== "start" && !managersOnly && (
        <div className="flex flex-col [gap:4px] text-[13px]">
          <label className="flex flex-col [gap:4px] font-medium text-[#374151]">
            {rounds ? "Changes" : "Your answer"}
            <textarea value={text} onChange={(e) => onText(e.target.value)} rows={3} maxLength={10_000} disabled={noRounds} aria-describedby={rounds ? roundsId : undefined} className={FIELD} />
          </label>
          {rounds && (
            <span id={roundsId} className="text-[#6B7280]">
              {changesLeft} of 5 rounds left
            </span>
          )}
        </div>
      )}
      <div className="zt-run-actions">
        {managersOnly && kind !== "result" ? null : kind === "input" ? (
          <button type="button" className={PRIMARY} disabled={busy || !text.trim()} onClick={() => decide("answer", text)}>
            Answer
          </button>
        ) : (
          <button type="button" className={PRIMARY} disabled={busy} onClick={() => decide("approve", "")}>
            Approve
          </button>
        )}
        {rounds && !managersOnly && (
          <button type="button" className={PLAIN} disabled={busy || noRounds || !text.trim()} onClick={() => decide("changes", text)}>
            Request changes
          </button>
        )}
        <button type="button" className={PLAIN} disabled={busy} onClick={() => decide("stop", "")}>
          Stop
        </button>
      </div>
    </div>
  );
}
