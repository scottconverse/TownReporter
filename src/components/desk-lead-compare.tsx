import { deskWarning } from "../lib/news/desk-warning.ts";
import { confirmBeforeKillingDuplicate } from "@/lib/news/duplicate-review";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Chip, InkButton } from "@/components/desk-chrome";
import { Notice } from "@/components/states";
import { parseUrlList } from "@/lib/paper";
import {
  COMPARE_CURRENT_LABEL,
  COMPARE_HEADING,
  COMPARE_NO_ANSWER,
  editorTitle,
  leadHeadlineForDisplay,
  COMPARE_PRIOR_LABEL,
  comparePressNote,
  KILLED_LEAD_HEADING,
  killRecordLine,
  ALREADY_KILLED_DUPLICATE_LABEL,
  KILL_THIS_ONE_LABEL,
  MOVE_TO_NEW_LABEL,
  REOPEN_LABEL,
  REOPEN_PRIOR_LABEL,
  STALE_DUPLICATE_LABEL,
} from "@/lib/news/desk-copy";

/**
 * Unit AK items 5 and 6 (2026-09-26): what an editor sees when the scanner
 * says "this story may already be here".
 *
 * The owner's complaint: a "POSSIBLE DUPLICATE · COMPARE" link opened the
 * other lead's page, which knew nothing about the pair and said only "This
 * lead was killed. Nothing to draft." -- so the comparison the desk offered
 * did not exist, and the killed lead could not be read or reopened.
 *
 * This panel is the comparison: both leads side by side, the same six facts
 * for each (headline, why, sources, dates, status, kill record), and one press
 * per decision an editor can reach after reading them. Every press reports
 * itself, because a press that does nothing visible is the same failure the
 * link had.
 */
export type CompareSide = {
  id: number;
  headline: string;
  why?: string | null;
  status: string;
  source_urls?: string | null;
  created_at?: string | null;
  kill_reason?: string | null;
  kill_reason_url?: string | null;
  killed_at?: string | null;
};

/** What a press reports back. `false` means it did not land, and the panel
 * says so in the editor's words rather than the server's. */
export type CompareResult = {
  ok: boolean;
  error?: string;
  warning?: { key: string; sentence: string };
  undo?: () => Promise<void>;
};

export function LeadComparePanel({
  current,
  prior,
  onNotADuplicate,
  onKillThis,
  onReopenPrior,
  matchReason,
  staleNotice,
  formatDate,
}: {
  current: CompareSide;
  prior: CompareSide;
  onNotADuplicate?: (override?: string[]) => Promise<CompareResult>;
  onKillThis?: (override?: string[]) => Promise<CompareResult>;
  onReopenPrior?: () => Promise<CompareResult>;
  matchReason?: string;
  /** B02 (2026-10-13): the page's own check could not explain this pair. The
   * sentence is shown first, above the detail line, so the plain statement of
   * what changed is the panel's main message. Optional and additive: callers
   * that do not pass it render exactly as before. */
  staleNotice?: string;
  /** The paper's own date formatter, passed in so the panel renders the same
   * dates as the rest of the desk and can be rendered in a test without the
   * paper-date context. */
  formatDate: (value: string | null | undefined) => string;
}) {
  const [busy, setBusy] = useState<"" | "not-a-duplicate" | "kill" | "reopen">("");
  const [note, setNote] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const run = (
    which: "not-a-duplicate" | "kill" | "reopen",
    press: ((override?: string[]) => Promise<CompareResult>) | undefined,
  ) => {
    if (!press || busy) return;
    setBusy(which);
    setNote(null);
    void press().then(
      (res) => {
        setBusy("");
        const warning = deskWarning(res);
        if (warning) {
          /* DHG-1: a press the desk held for a yes/no answer used to leave this
             panel silent, so the lead looked unchanged with no reason given. The
             panel now says that nothing was saved and where the question is. The
             warning itself stays in the desk message, the one place it is shown. */
          setNote({ kind: "err", text: "Nothing was saved yet. Confirm the press in the desk message that just appeared." });
          return;
        }
        setNote(comparePressNote(which, res, { current, prior }));
      },
      () => {
        setBusy("");
        setNote(comparePressNote(which, undefined, { current, prior }));
      },
    );
  };

  const priorIsKilled = prior.status === "killed";
  /* DHD2-8: a killed lead reads "Already killed", so the press no longer claims a kill it cannot make. */
  const currentIsKilled = current.status === "killed";
  return (
    <section className="lead-compare" aria-labelledby="lead-compare-heading">
      <div className="lead-compare-head">
        <div>
          <p className="kick">{staleNotice ? STALE_DUPLICATE_LABEL : "Possible duplicate"}</p>
          <h2 id="lead-compare-heading">{COMPARE_HEADING}</h2>
        </div>
      </div>
      {staleNotice ? (
        <p className="notice" role="status">
          {staleNotice}
        </p>
      ) : null}
      <p className="meta" role="note">
        {matchReason || "This saved link has no matching explanation."}
      </p>
      <div className="lead-compare-sides">
        <CompareSideView side={current} label={COMPARE_CURRENT_LABEL} formatDate={formatDate} />
        <CompareSideView
          side={prior}
          label={COMPARE_PRIOR_LABEL}
          formatDate={formatDate}
          killedRecord
        />
      </div>
      <div className="lead-compare-actions">
        <InkButton
          tone="quiet"
          disabled={!onNotADuplicate || busy !== ""}
          onClick={() => run("not-a-duplicate", onNotADuplicate)}
          ariaLabel={`${MOVE_TO_NEW_LABEL}: ${leadHeadlineForDisplay(current.headline)}`}
        >
          {busy === "not-a-duplicate" ? "Saving…" : MOVE_TO_NEW_LABEL}
        </InkButton>
        {/*
          THU-5: this press used to be gated on status as well, so a lead in
          Compare while still OPEN was offered only the story page's "Kill this
          lead" and never this one. The two presses are different jobs -- the
          page's kills the lead outright, this one kills it AS A DUPLICATE of the
          lead beside it and records which story it duplicates -- and the second
          is exactly as useful on an open lead as on a held one. The gate now
          keeps only the published case (a lead on the paper cannot be killed,
          which is the existing rule) and both presses are drawn for an open
          lead. Nothing is removed: "Kill this lead" stays on the story page and
          this button keeps every word it had.
        */}
        {current.status !== "published" && onKillThis ? (
          <InkButton
            tone="quiet-danger"
            disabled={busy !== ""}
            /* DHG-1: the confirm stays (never remove a feature). A walk in an
               automated browser dismissed it, so the press sent nothing and the
               panel said nothing. A closed confirm now says so in the panel. */
            onClick={() => {
              const killed = confirmBeforeKillingDuplicate(
                (message) => window.confirm(message),
                currentIsKilled
                  ? "Add a duplicate note to “" + leadHeadlineForDisplay(current.headline) + "”, already killed, as a duplicate of “" + leadHeadlineForDisplay(prior.headline) + "”?"
                  : "Kill “" + leadHeadlineForDisplay(current.headline) + "” as a duplicate of “" + leadHeadlineForDisplay(prior.headline) + "”?",
                () => run("kill", onKillThis),
              );
              if (!killed) setNote({ kind: "err", text: "Nothing was killed: the question was closed without a yes. Press the button again and choose OK to kill it." });
            }}
            ariaLabel={`${currentIsKilled ? ALREADY_KILLED_DUPLICATE_LABEL : KILL_THIS_ONE_LABEL}: ${leadHeadlineForDisplay(current.headline)}`}
          >
            {busy === "kill" ? "Saving…" : currentIsKilled ? ALREADY_KILLED_DUPLICATE_LABEL : KILL_THIS_ONE_LABEL}
          </InkButton>
        ) : null}
        {onReopenPrior ? (
          <InkButton
            tone="quiet"
            disabled={busy !== "" || !priorIsKilled}
            onClick={() => run("reopen", onReopenPrior)}
            ariaLabel={`${REOPEN_PRIOR_LABEL}: ${leadHeadlineForDisplay(prior.headline)}`}
          >
            {busy === "reopen" ? "Saving…" : REOPEN_PRIOR_LABEL}
          </InkButton>
        ) : null}
        {onReopenPrior && !priorIsKilled ? (
          <span className="meta">
            Reopening is for a killed lead; this one is {prior.status}.
          </span>
        ) : null}
      </div>
      {note ? (
        <Notice kind={note.kind}>
          <span role="status">{note.text}</span>
        </Notice>
      ) : null}
    </section>
  );
}

function CompareSideView({
  side,
  label,
  formatDate,
  killedRecord = false,
}: {
  side: CompareSide;
  label: string;
  formatDate: (value: string | null | undefined) => string;
  killedRecord?: boolean;
}) {
  const sources = parseUrlList(side.source_urls);
  return (
    <article className="lead-compare-side">
      <p className="kick">{label}</p>
      <h3 className="lead-compare-headline">
        <Link to="/desk/story/$leadId" params={{ leadId: String(side.id) }} className="hl-link">
          {editorTitle(leadHeadlineForDisplay(side.headline))}
        </Link>
      </h3>
      <p className="meta">
        <Chip s={side.status} />
        {side.created_at ? <> · filed {formatDate(side.created_at)}</> : null}
      </p>
      <p className="lead-compare-why">{side.why?.trim() || "No why was recorded for this lead."}</p>
      {sources.length ? (
        <ul className="lead-compare-sources">
          {sources.map((url) => (
            <li key={url}>
              <a href={url} className="inline-link" rel="noreferrer noopener" target="_blank">
                {url}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="meta">No sources are recorded for this lead.</p>
      )}
      {killedRecord && side.status === "killed" ? (
        <>
          <p className="lead-compare-kill" role="note">
            {killRecordLine({ killedAt: side.killed_at, reason: side.kill_reason })}
          </p>
          {side.kill_reason_url ? (
            <p className="meta">
              <a href={side.kill_reason_url} className="inline-link" rel="noreferrer noopener" target="_blank">
                The piece it was killed against
              </a>
            </p>
          ) : null}
        </>
      ) : null}
    </article>
  );
}

/**
 * Unit AK item 6: a killed lead's page, instead of "This lead was killed.
 * Nothing to draft." It shows what the lead was -- headline, why, sources --
 * and when and why it was killed, and offers the way back.
 *
 * `reopened` is the same record after the Compare view's "Newer facts" press:
 * the kill is not erased, it is marked undone (`killRecordLine`), because a
 * page that silently forgets a kill is the hidden state this unit is about.
 */
export function KilledLeadRecord({
  lead,
  reopened = false,
  onReopen,
  formatDate,
}: {
  lead: CompareSide;
  reopened?: boolean;
  onReopen?: () => Promise<CompareResult>;
  formatDate: (value: string | null | undefined) => string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sources = parseUrlList(lead.source_urls);
  return (
    <section className="lead-killed-record" aria-labelledby="lead-killed-heading">
      <h2 id="lead-killed-heading" className="lead-compare-headline">
        {reopened ? editorTitle(leadHeadlineForDisplay(lead.headline)) : KILLED_LEAD_HEADING}
      </h2>
      <p className="meta">
        <Chip s={lead.status} />
        {lead.created_at ? <> · filed {formatDate(lead.created_at)}</> : null}
      </p>
      <p className="lead-compare-why">{lead.why?.trim() || "No why was recorded for this lead."}</p>
      {sources.length ? (
        <ul className="lead-compare-sources">
          {sources.map((url) => (
            <li key={url}>
              <a href={url} className="inline-link" rel="noreferrer noopener" target="_blank">
                {url}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="meta">No sources are recorded for this lead.</p>
      )}
      <p className="lead-compare-kill" role="note">
        {killRecordLine({
          killedAt: lead.killed_at,
          reason: lead.kill_reason,
          reopened,
        })}
      </p>
      {onReopen ? (
        <div className="lead-compare-actions">
          <InkButton
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError("");
              void onReopen().then(
                (res) => {
                  setBusy(false);
                  if (!res?.ok && !deskWarning(res)) setError(res?.error || COMPARE_NO_ANSWER);
                },
                () => {
                  setBusy(false);
                  setError(COMPARE_NO_ANSWER);
                },
              );
            }}
            ariaLabel={`${REOPEN_LABEL} ${leadHeadlineForDisplay(lead.headline)}`}
          >
            {busy ? "Reopening…" : REOPEN_LABEL}
          </InkButton>
          {error ? (
            <Notice kind="err">
              <span role="status">{error}</span>
            </Notice>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
