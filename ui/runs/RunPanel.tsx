"use client";

// Claude's work on a task, in its detail above the Blocked reason: the newest
// run of its stage, what a person can decide about it, and the older runs.
// Text from Claude is plain text, except the summary, which goes through the
// sanitiser as the comment made of it does. Which run and which buttons:
// ui/runs/runValues.ts.
import { useState } from "react";
import { formatDateTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { formatDuration } from "@/lib/estimates";
import { fileUrl } from "@/lib/files";
import { markdownToHtml } from "@/lib/richText";
import type { RunSignals } from "@/lib/live";
import type { AiRunner, Decision, RunView, TaskRun } from "@/lib/workflow";
import type { TaskDetail } from "@/lib/taskDetail";
import { RichText } from "@/ui/RichText";
import { RunChip } from "./RunChip";
import { isActiveRun, runLabel, runnerNotice, runOffers } from "./runValues";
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
  prefs: DateFormatPrefs;
  slug: string;
  signals: RunSignals;
  confirmCancel: (go: () => void) => void;
};

const BUTTON = "zt-run-btn h-[34px] cursor-pointer rounded-[8px] border border-solid px-[14px] font-sans text-[13px] font-medium disabled:cursor-default disabled:opacity-50";
const PRIMARY = `${BUTTON} border-[#0070C9] bg-[#0070C9] text-white`;
const PLAIN = `${BUTTON} zt-btn border-[#E5E7EB] bg-white text-[#374151]`;
const MUTED = "m-0 text-[13px] leading-[20px] text-[#6B7280]";

/** What a refused action says. */
const REFUSED: Record<string, string> = {
  already_decided: "Someone else already decided",
  too_many_rounds: "No rounds of changes are left",
  runner_off: "The AI runner is offline",
};

export function RunPanel({ v }: { v: RunPanelVals }) {
  // An older run being looked at, until the newest is another.
  const [picked, setPicked] = useState<{ id: string; over: string | null } | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const shownId = picked && picked.over === v.runId ? picked.id : v.runId;
  const { run, events, failed, reload } = useRun(v.slug, shownId, v.member, v.signals);

  const act = async (name: "run.start" | "run.cancel" | "run.decide", body: object) => {
    setBusy(true);
    setMessage("");
    // Without a tab id: this tab reads the change from the live events, like everyone's.
    const error = await fetch(`/api/w/${encodeURIComponent(v.slug)}/m/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(async (res) => (res.ok ? "" : (((await res.json().catch(() => ({}))) as { error?: string }).error ?? "error")))
      .catch(() => "network");
    if (error) setMessage(REFUSED[error] ?? "That didn’t work. Check the run and try again.");
    // Buttons stay off until the run is as it is now.
    await reload();
    setBusy(false);
  };

  // The card's run is what is known before the run itself is read.
  const card = v.cardRun?.id === shownId ? v.cardRun : undefined;
  const known: TaskRun | undefined = run ? { id: run.id, state: run.state, wait: run.wait, until: run.until } : card;
  const statusId = v.runs.find((r) => r.id === shownId)?.statusId;
  const stage = run?.stage ?? (statusId ? v.stageName(statusId) : "");
  const now = new Date();
  const label = known && runLabel(known, v.runner, now, v.prefs);
  const canStart = v.member && v.aiStage && !!v.runner;
  const offers = run && runOffers(run, { member: v.member, retry: canStart && shownId === v.runId });
  const notice = runnerNotice(v.runner, shownId ? (known?.state ?? "succeeded") : null);
  const spent = run?.startedAt ? formatDuration(Math.max(1, Math.round(((run.finishedAt ?? now.getTime()) - run.startedAt) / 60_000))) : "";
  const older = v.runs.filter((r) => r.id !== shownId);
  const cancel = (runId: string) => v.confirmCancel(() => void act("run.cancel", { runId }));
  const cancelId = run ? (offers?.cancel ? run.id : null) : v.member && failed && isActiveRun(card) ? card!.id : null;

  return (
    <section aria-label="Claude" className="zt-run-panel box-border flex flex-col [gap:10px] rounded-[10px] border border-solid border-[#E5E7EB] bg-white p-[12px_14px] text-[14px] leading-[21px] text-[#111827]">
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
            <a href={run.remote.url} target="_blank" rel="noopener noreferrer" className="text-[#0060AD]">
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
              <button type="button" className={PRIMARY} disabled={busy} onClick={() => void act("run.start", { taskId: v.taskId })}>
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
        <Decision key={run.request.id} kind={offers.decide} changesLeft={run.request.changesLeft} busy={busy} decide={(decision, text) => void act("run.decide", { requestId: run.request!.id, decision, text })} />
      )}
      {(offers?.retry || cancelId) && (
        <div className="zt-run-actions">
          {offers?.retry && (
            <button type="button" className={PRIMARY} disabled={busy} onClick={() => void act("run.start", { taskId: v.taskId })}>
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
      {message && (
        <p role="alert" className="m-0 text-[13px] text-[#B91C1C]">
          {message}
        </p>
      )}
      {older.length > 0 && (
        <div className="flex flex-col items-start [gap:6px]">
          <button type="button" aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)} className="zt-run-btn cursor-pointer border-0 bg-transparent p-0 font-sans text-[13px] font-medium text-[#0060AD]">
            Earlier runs
          </button>
          {listOpen && (
            <ul className="m-0 flex w-full list-none flex-col [gap:4px] p-0">
              {older.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setPicked({ id: r.id, over: v.runId });
                      setListOpen(false);
                      setMessage("");
                    }}
                    className="zt-run-btn zt-btn w-full cursor-pointer rounded-[8px] border border-solid border-[#E5E7EB] bg-white p-[6px_10px] text-left font-sans text-[13px] text-[#374151]"
                  >
                    {v.stageName(r.statusId)} · {runLabel({ id: r.id, state: r.state, wait: null, until: null }, null, new Date(), v.prefs).text} · {formatDateTime(r.createdAt, v.prefs)}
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
  const summary = markdownToHtml(result.summary);
  return (
    <div className="flex flex-col [gap:6px]">
      {summary && <RichText value={summary} className="zt-run-summary [overflow-wrap:anywhere]" />}
      {result.files.length > 0 && (
        <ul aria-label="Output files" className="m-0 flex list-none flex-col [gap:2px] p-0">
          {result.files.map((f) => (
            <li key={f.id}>
              <a href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer" className="text-[13px] text-[#0060AD] [overflow-wrap:anywhere]">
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
function Decision({ kind, changesLeft, busy, decide }: { kind: "start" | "result" | "input"; changesLeft: number; busy: boolean; decide: (decision: Decision, text: string) => void }) {
  const [text, setText] = useState("");
  const rounds = kind === "result";
  const noRounds = rounds && changesLeft === 0;
  return (
    <div className="flex flex-col [gap:8px]">
      {kind !== "start" && (
        <label className="flex flex-col [gap:4px] text-[13px] font-medium text-[#374151]">
          {rounds ? "Changes" : "Your answer"}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={10_000}
            disabled={noRounds}
            className="zt-soft-focus box-border w-full resize-y rounded-[8px] border border-solid border-[#E5E7EB] bg-white p-[8px_10px] font-sans text-[14px] font-normal leading-[20px] text-[#111827]"
          />
          {rounds && <span className="font-normal text-[#6B7280]">{changesLeft} of 5 rounds left</span>}
        </label>
      )}
      <div className="zt-run-actions">
        {kind === "input" ? (
          <button type="button" className={PRIMARY} disabled={busy || !text.trim()} onClick={() => decide("answer", text)}>
            Answer
          </button>
        ) : (
          <button type="button" className={PRIMARY} disabled={busy} onClick={() => decide("approve", "")}>
            Approve
          </button>
        )}
        {rounds && (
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
