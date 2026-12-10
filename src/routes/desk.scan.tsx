import { createFileRoute, Link } from "@tanstack/react-router";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Busy, DeskShell, InkButton, SecHead } from "@/components/desk-chrome";
import { MeetingsActivity } from "@/components/meetings-activity";
import { ScanSourceCoverageList } from "@/components/scan-source-coverage";
import { ListSkeleton, Notice, ScreenError } from "@/components/states";
import { deleteScanSourcePackFn, listAcceptedScanSources, listScanSourcePacksFn, listScans, listSources, renameScanSourcePackFn, saveScanSourcePackFn } from "@/lib/news/desk";
import { runScan } from "@/components/scoped-actions";
import { editorActionError, editorScanError, scanCliNotFoundNote, scanCountsLine, scanCoverageLine, scanRowLine, scanSummaryForDisplay, parseFailedSources, failedSourcesLine, scanZeroWhy, stalledRunCopy } from "@/lib/news/desk-copy";
import { parseScanSourceCoverage } from "@/lib/news/scan-source-coverage";
import { usePaperDateFormatters } from "@/lib/paper-context-state";
import { useDeskAction } from "@/components/desk-action";
import { invalidateDeskJobs, useDeskJobs } from "@/components/job-card-state";
import { DeskJobCard } from "@/components/JobCard";
import { ProviderSignInButton } from "@/components/provider-signin-button";
import { ModelPicker } from "@/components/model-picker";
import { useJobModelAssignment } from "@/components/use-job-model-assignment";
import { useFirstRunPickerSeed } from "@/components/first-run-picker-default";
import { LocalModelsOnThisComputer } from "@/components/first-run-model";
import { usePaperSetupGate } from "@/components/paper-setup-gate";
import { PaperSetupGateNote } from "@/components/PaperSetupGateNote";
import type { StoryModelChoice } from "@/lib/news/model-choice";
import { defaultModelEffort, type ModelEffort } from "@/lib/news/provider-registry";
import { useEditorSections } from "@/lib/use-sections";
import {
  pageOffset,
  nextWindowSize,
  isHistoryExhausted,
  accumulateScanPages,
  scanIsRunning,
} from "@/lib/news/scan-history";

export const Route = createFileRoute("/desk/scan")({ component: ScanPage });

function ScanPage() {
  const {sections}=useEditorSections();
  const [sectionKey,setSectionKey]=useState("");
  const [scope,setScope]=useState<"general"|"section"|"custom">("general");
  // P0-1: Custom sources — explicit accepted source set for this run.
  const [pickedIds,setPickedIds]=useState<number[]>([]);
  const [sourceFilter,setSourceFilter]=useState("");
  const [kindFilter,setKindFilter]=useState("");
  const [tierFilter,setTierFilter]=useState("");
  // P0-2: saved packs.
  const [packId,setPackId]=useState<number | null>(null);
  const [packName,setPackName]=useState("");
  const { formatListDateTime } = usePaperDateFormatters();
  const qc = useQueryClient();
  /*
    P0-4: real offset paging. Each request is ONE bounded page (pageSize), and
    loaded pages are accumulated client-side, so older rows are appended rather
    than replacing the window. The old `limit: pageSize * pages` form could
    never reach row 51 once the server clamped `limit` to 50 — a permanent
    "Show more (1 older)" that re-fetched the same rows and never exhausted.
    Show all only pages history; it never reruns a scan.
  */
  const [pages, setPages] = useState(1);
  const pageSize = 5;
  const [showAllHistory, setShowAllHistory] = useState(false);
  // Rows accumulated across every page loaded so far.
  const [loadedRows, setLoadedRows] = useState<import("@/lib/news/types").ScanRow[]>([]);
  const scans = useQuery({
    queryKey: ["scans", pages],
    placeholderData: keepPreviousData,
    queryFn: () =>
      listScans({
        data: { limit: nextWindowSize(pageSize), offset: pageOffset(pages, pageSize) },
      }),
    refetchInterval: (q) => {
      const row = q.state.data?.rows?.[0];
      if (row && !row.finished_at && !row.error) return 2000;
      return false;
    },
  });
  // Accumulate each fetched page into the loaded list (de-duped by id).
  useEffect(() => {
    const rows = scans.data?.rows;
    if (!rows) return;
    setLoadedRows((prev) => accumulateScanPages(prev, rows));
  }, [scans.data]);
  const sources = useQuery({ queryKey: ["sources"], queryFn: () => listSources() });
  // P0-1: accepted sources available for the Custom picker.
  const accepted = useQuery({ queryKey: ["scan-accepted"], queryFn: () => listAcceptedScanSources() });
  // P0-2: saved packs.
  const packs = useQuery({ queryKey: ["scan-packs"], queryFn: () => listScanSourcePacksFn() });
  /*
    A refusal is not a failure, and it needs different words.

    Scan used to enqueue whatever the model situation was: it fetched every
    source and died at the model call, showing a failed run and inviting a
    retry that could not help. runScan now checks first and returns setup
    guidance instead, which this renders as its own state — with the Run
    button hidden when pressing it again cannot work.
  */
  const [blocked, setBlocked] = useState<{
    guidance: string;
    detail: string;
    retryable: boolean;
  } | null>(null);
  // Per click, not persisted -- same as Story's picker (see model-choice.ts).
  const [modelChoice, setModelChoice] = useState<StoryModelChoice>("auto");
  const [modelEffort, setModelEffort] = useState<ModelEffort | null>(null);
  /*
    F3b: a fresh install that finished setup with a local model in memory
    opens this picker on Local model, so "Run scan" runs the model that is
    loaded rather than sending the literal "auto" as an explicit pick. The
    owner's own touch wins, and every other paper opens on Automatic as
    before (see first-run-picker-default.ts).
  */
  const modelChoiceTouched = useRef(false);
  const scanAssignment = useJobModelAssignment<StoryModelChoice>({
    jobKey: "scan",
    touched: modelChoiceTouched,
    setChoice: setModelChoice,
    setEffort: setModelEffort,
  });
  useFirstRunPickerSeed({
    surface: "scan",
    current: modelChoice,
    touched: () => modelChoiceTouched.current || scanAssignment.hasAssignment,
    apply: (choice) => {
      setModelChoice(choice);
      setModelEffort(defaultModelEffort(choice));
    },
  });
  // SG1 / Option A: the Run scan press is gated on the paper being set up.
  const paperGate = usePaperSetupGate("start the scan");

  const history = loadedRows;
  const totalScans = scans.data?.total ?? history.length;
  const exhausted = isHistoryExhausted(history.length, totalScans);
  useEffect(() => {
    const page = scans.data;
    if (showAllHistory && page && !scans.isFetching && !scans.isError &&
        pageOffset(pages, pageSize) + page.rows.length < page.total) {
      setPages((n) => n + 1);
    }
  }, [showAllHistory, scans.data, scans.isFetching, scans.isError, pages]);
  const watch = (sources.data ?? []).filter((s) => s.status === "accepted").length;
  const last = history[0];
  // A row can look open (no finished_at, no error) forever if the process
  // that was running it died mid-scan -- the machine rebooting, the app
  // restarting. `listScans` marks that row `stalled` by checking whether a
  // live job is actually behind it. Audit: this used to be purely
  // `!last.finished_at && !last.error`, which left the Run button disabled
  // and the page spinning with no way to start over.
  const stalled = Boolean(last?.stalled);
  /*
    Unit U24: the run this page was showing when the press happened, so the
    report on screen can be told from the one being waited for. `runScan`
    returns as soon as the job is queued and the history query has not come
    back yet, and in that window the page used to draw the previous run's
    finished report under the new scan's progress (see
    `scanReportIsCurrent` in scan-history.ts).
  */
  const [reportBeforePress, setReportBeforePress] = useState<number | null>(null);
  const scan = useMutation({
    mutationFn: async () => {
      const showing = history[0]?.id ?? null;
      return {
        showing,
        res: await runScan({
          data: {
            modelChoice,
            modelEffort,
            modelChoiceExplicit: modelChoiceTouched.current,
            sectionKey: scope === "section" ? sectionKey || undefined : undefined,
            customSourceIds: scope === "custom" && !packId ? pickedIds : undefined,
            packId: scope === "custom" && packId ? packId : undefined,
          },
        }),
      };
    },
    onSuccess: ({ res, showing }) => {
      if (res && "ok" in res && res.ok === false) {
        setBlocked({
          guidance: res.error,
          detail: res.detail ?? "",
          retryable: Boolean(res.retryable),
        });
        return;
      }
      setBlocked(null);
      setReportBeforePress(showing);
      void qc.invalidateQueries({ queryKey: ["scans"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["sources"] });
      // FB1: the card for the scan just queued. See invalidateDeskJobs.
      invalidateDeskJobs(qc);
    },
  });

  /*
    Unit U24: the third clause is the one that was missing. With only the first
    two the page could say "not scanning" while it was waiting for the run it
    had just started, and draw that run's predecessor's report as though it
    were the answer. See `scanIsRunning` in scan-history.ts.
  */
  const scanning = scanIsRunning({
    pressInFlight: scan.isPending,
    newestOpen: Boolean(last && !last.finished_at && !last.error && !stalled),
    newestRunId: last?.id ?? null,
    reportBeforePress,
  });
  /*
    THE RUNNING SCAN'S JOB ROW, from the one desk-jobs query (FB1, unit 4).

    The page polls `scan_runs` (the run record) because that is what the history
    list and the coverage accounting are; the CARD reads `desk_jobs`, because
    that is where the stage list, the step, the percentage and the heartbeat
    live. Two rows, one run -- and the job is the one the card can draw.
  */
  const deskJobs = useDeskJobs();
  const scanJob =
    (deskJobs.data ?? []).find(
      (job) => job.kind === "scan" && (job.status === "queued" || job.status === "running"),
    ) ?? null;

  return (
    <DeskShell title="Scan history" kicker="Reporter pass">
      <div className="r2-scan-layout">
        <div className="astra-col">
          {/*
            The run panel, drawn with the same yellow border the Sources screen
            puts on its Daily scan panel: this is the one control on this page
            that spends money, and it is what the page is for.

            The scope picker, the section picker and the custom-source pick or
            saved pack are all the controls that were here before; what changed
            is that they now sit inside the panel that owns them rather than
            loose on the page. "Scan scope" keeps its label text and its options
            verbatim, because the walks select on them.
          */}
          <div className="astra-panel hot">
            <h2 className="astra-panel-h lg">Run a scan</h2>
            <p className="astra-note">Fetch accepted sources and read them for leads.</p>
            <details><summary className="btn quiet">About this scan</summary><p className="astra-note">One pass over the watch list: fetch every accepted source, then one AI read for leads and proposed sources. It runs only when you click — this is the expensive button, not a loop.</p></details>
            <div className="astra-toolbar">
        <label>Scan scope{" "}
          <select
            className="ml-2 border border-rule bg-transparent p-2"
            value={scope}
            onChange={(e) => {
              const next = e.target.value as "general" | "section" | "custom";
              setScope(next);
              setBlocked(null);
              if (next !== "custom") { setPackId(null); }
              if (next !== "section") { setSectionKey(""); }
            }}
            disabled={scanning}
          >
            <option value="general">General Scan · all accepted sources</option>
            <option value="section">Section scan · one section assigned sources</option>
            <option value="custom">Custom sources · exact set, or a saved pack</option>
          </select>
        </label>
        {scope === "section" ? (
          <label>Section{" "}
            <select
              className="ml-2 border border-rule bg-transparent p-2"
              value={sectionKey}
              onChange={(e) => { setSectionKey(e.target.value); setBlocked(null); }}
              disabled={scanning}
            >
              <option value="">Choose a section…</option>
              {sections.filter((s) => !["about", "opinion"].includes(s.key)).map((s) => (
                <option value={s.key} key={s.key}>{s.name}</option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {scope === "section" ? (
        <p className="astra-note">
          Uses this section accepted assigned sources and saved reporting brief.{" "}
          <Link to="/desk/ops" className="underline">Configure sections in Paper setup</Link>.
        </p>
      ) : null}
      {scope === "custom" ? (
        <CustomSourcePicker
          sources={accepted.data ?? []}
          packs={packs.data ?? []}
          pickedIds={pickedIds}
          setPickedIds={setPickedIds}
          filter={sourceFilter}
          setFilter={setSourceFilter}
          kindFilter={kindFilter}
          setKindFilter={setKindFilter}
          tierFilter={tierFilter}
          setTierFilter={setTierFilter}
          packId={packId}
          setPackId={setPackId}
          packName={packName}
          setPackName={setPackName}
          disabled={scanning}
          onSaved={() => { void qc.invalidateQueries({ queryKey: ["scan-packs"] }); }}
        />
      ) : null}
      <div className="scan-bar">
        <ModelPicker scope="scan" value={modelChoice} onChange={(choice) => { modelChoiceTouched.current = true; setModelChoice(choice); setModelEffort(defaultModelEffort(choice)); }} effort={modelEffort} onEffortChange={setModelEffort} disabled={scan.isPending} compact />
        {/*
          SG1 / Option A: an install nobody has set up has no town, and this
          press searches one. It says so BEFORE the press, in words, with the
          way to Paper setup -- the server refuses the same action with the
          same sentence if this is somehow reached anyway.
        */}
        <InkButton disabled={scan.isPending} onClick={() => scan.mutate()}>
          {scanning ? "Use selected model" : "Run scan"}
        </InkButton>
        <p className="meta">
          {watch} sources on watch
          {last ? ` · last ran ${formatListDateTime(last.started_at)}` : ""}
        </p>
      </div>
      <PaperSetupGateNote gate={paperGate} />
      {/*
        Unit F3 / Option A item 4: the read-only list of what is actually on
        this machine. It draws whichever provider the picker is on -- before
        this, the only local model list in the app was `LocalModelSelect`,
        which renders only when "Local model" is the chosen provider, so a
        fresh install (whose provider is Automatic) could not see its own
        machine's models at all. Cloud models are marked in the list and never
        counted as loaded.
      */}
      <LocalModelsOnThisComputer />
      {/*
        FB1, unit 4 / FB1b, item 3: THE SCAN'S OWN CARD, IN THE PANEL.

        This was one shimmering `Busy` sentence -- "Fetching accepted sources,
        then one pass for leads. Stay on this page." -- with no stage, no count,
        no elapsed clock, no stall flag and no way to stop it, on the longest
        and most expensive job the desk runs.

        FB1 put the card on the page; FB1b put it HERE, inside the panel that
        owns the Run scan button. The card used to render below the panel, and
        on a laptop the editor who pressed the button got no visible change at
        all -- the one thing they had just asked for was under the fold. The
        press and its progress are the same thought, so they are the same box.

        "Stay on this page" is gone with the sentence. It was advice the desk
        could not keep (the job is durable and survives navigation) and it was
        the only thing the line said about the wait.

        Until the query answers there is a `Busy` line, because a scan can be
        queued before its row arrives -- but it promises nothing and it names no
        stage it does not know.
      */}
      {scanJob ? (
        <div className="scan-job-card">
          <DeskJobCard job={scanJob} />
        </div>
      ) : scanning ? (
        <Busy label="Starting the scan…" />
      ) : null}
            <p className="astra-note">
              Scans file leads only. They never draft or publish.
            </p>
          </div>
      {!scanning && stalled ? <Notice kind="err">{stalledRunCopy("scan")}</Notice> : null}
      {!scanning && !stalled && last && !last.error && last.leads_created > 0 ? (
        <div className="scan-result">
          <p className="wire-line">
            <b>Done.</b>{" "}
            {scanCoverageLine(last) ??
              scanCountsLine({
                sources_fetched: last.sources_fetched,
                leads_created: last.leads_created,
                sources_proposed: last.sources_proposed,
              })}
          </p>
          {failedSourcesLine(parseFailedSources(last.failed_sources)) ? (
            <p className="wire-warn">{failedSourcesLine(parseFailedSources(last.failed_sources))}</p>
          ) : null}
          {last.summary ? <p className="wire-sum">{scanSummaryForDisplay(last.summary)}</p> : null}
          <Link to="/desk/queue">
            <InkButton>Open the queue</InkButton>
          </Link>
        </div>
      ) : null}
      {!scanning && !stalled && last && !last.error && last.leads_created === 0 ? (
        <div className="scan-result zero">
          <p className="wire-line">
            <b>
              {scanCoverageLine(last)?.startsWith("Partial")
                ? "Scan finished with partial coverage."
                : `Fetched ${last.sources_fetched}. Filed nothing.`}
            </b>
          </p>
          {scanCoverageLine(last) ? <p className="wire-sum">{scanCoverageLine(last)}</p> : null}
          {failedSourcesLine(parseFailedSources(last.failed_sources)) ? (
            <p className="wire-warn">{failedSourcesLine(parseFailedSources(last.failed_sources))}</p>
          ) : null}
          <p className="wire-sum">{scanZeroWhy(last)}</p>
          <InkButton tone="ghost" disabled={scanning} onClick={() => scan.mutate()}>
            Run again
          </InkButton>
        </div>
      ) : null}
      {!scanning && last?.error ? (
        <Notice kind="err">
          {editorScanError(last.error)}
          <ProviderSignInButton detail={last.error} />
        </Notice>
      ) : null}
      {blocked ? (
        <Notice kind="err">
          <b>The desk cannot scan yet.</b>
          <br />
          {blocked.guidance}
          {blocked.detail ? (
            <>
              <br />
              <span className="meta">{blocked.detail}</span>
            </>
          ) : null}
          {/*
            The refusal already names the provider whose login lapsed; this is
            the button that acts on it, rather than sending the editor to a
            terminal. Reads the raw detail AND the guidance, because a preflight
            refusal carries the provider's own words in one and the desk's
            in the other.
          */}
          <ProviderSignInButton detail={`${blocked.guidance} ${blocked.detail}`} />
        </Notice>
      ) : null}
      {scan.error ? (
        // "Select all shown" adds every visible accepted source, and
        // `runScanInput.customSourceIds` caps the pack at 200: a paper with
        // more than that selected reached this line with the issues array.
        <Notice kind="err">
          {editorActionError(scan.error instanceof Error ? scan.error.message : "", "start that scan") ??
            "Scan failed"}
        </Notice>
      ) : null}

      <MeetingsActivity />
        </div>
        <aside className="astra-col r2-scan-history">
          <div className="astra-panel">
            <SecHead title="Previous scans" count={totalScans} sub={`Showing latest ${history.length} of ${totalScans}`} />
            {scans.isError && history.length === 0 ? (
              <ScreenError message="Could not load previous scans." onRetry={() => void scans.refetch()} retrying={scans.isRefetching} />
            ) : scans.isPending && history.length === 0 ? <ListSkeleton rows={3} /> : history.length === 0 ? (
              <p className="wire-sum">No scans yet. Run a scan when you want a new pass.</p>
            ) : (
              <div className="scan-hist">
                <div className="r2-scan-head" aria-hidden="true"><span>Time</span><span>Fetched</span><span>Leads filed</span><span>Status</span><span>Details</span></div>
                {history.slice(0, showAllHistory ? undefined : 5).map((s) => {
                  const cancelledReceipt = s.error?.trim() === "Cancelled by the editor" && s.summary?.startsWith("Cancelled after ") ? s.summary : null;
                  return (
                  <div key={s.id} className="scan-row r2-scan-row">
                    <time dateTime={s.started_at}><span className="r2-scan-label">Time</span>{formatListDateTime(s.started_at)}</time>
                    <span><span className="r2-scan-label">Fetched</span>{s.sources_fetched}</span>
                    <span><span className="r2-scan-label">Leads filed</span>{s.leads_created}</span>
                    <div><span className="r2-scan-label">Status</span><span className={`astra-chip ${cancelledReceipt ? "" : s.error ? "fail" : s.stalled ? "warn" : !s.finished_at ? "run" : ""}`}>{cancelledReceipt ?? (s.error ? "Failed" : s.stalled ? "Stalled" : !s.finished_at ? "Running" : "Complete")}</span></div>
                    <details className="r2-scan-details">
                      <summary className="btn quiet" aria-label={`Open scan from ${formatListDateTime(s.started_at)}`}>Open</summary>
                      <div className="r2-scan-report">
                      {/*
                        The coverage line lives INSIDE the opened report. It
                        used to sit beside the summary as a sixth grid cell,
                        which pushed the summary onto a second line and, because
                        the header and every row are separate grids, changed the
                        column widths so the headings no longer sat over their
                        values. Five cells on both rows keeps them in step.
                      */}
                      <ScanSourceCoverageList
                        entries={parseScanSourceCoverage(s.source_coverage)}
                        asOf={s.started_at}
                        listId={`scan-coverage-${s.id}`}
                        formatListDateTime={formatListDateTime}
                      />
                      {s.execution_origin ? <p>{s.execution_origin === "scheduled" ? "Scheduled daily scan" : "Manual scan"}</p> : null}
                      <p className="scan-line">{cancelledReceipt ?? scanRowLine(s)}</p>
                      {!cancelledReceipt && s.leads_created > 0 && s.summary ? <p className="wire-sum">{scanSummaryForDisplay(s.summary)}</p> : null}
                      {s.finished_at || s.error ? <>
                        {failedSourcesLine(parseFailedSources(s.failed_sources)) ? <p className="wire-warn">{failedSourcesLine(parseFailedSources(s.failed_sources))}</p> : null}
                        {cancelledReceipt ? <p className="wire-warn">{editorScanError(s.error)}</p> : s.stalled ? <p className="wire-warn">{stalledRunCopy("scan")}</p> : s.leads_created === 0 ? <p className="wire-sum">{scanZeroWhy(s)}</p> : s.error ? <p className="wire-warn">{editorScanError(s.error)}</p> : null}
                        {/*
                          Walk 465, fault 3: these rows are true history. The
                          note says the CLI-missing cause was fixed so a Failed
                          row beside an "installed" Server page reads as old,
                          not as a live contradiction. Normal-size text.
                        */}
                        {scanCliNotFoundNote(s.error) ? (
                          <p className="scan-line">{scanCliNotFoundNote(s.error)}</p>
                        ) : null}
                      </> : null}
                      </div>
                    </details>
                  </div>
                  );
                })}
                {!showAllHistory && totalScans > 5 ? <InkButton tone="quiet" onClick={() => setShowAllHistory(true)}>Show all {totalScans}</InkButton> : null}
                {showAllHistory && !exhausted ? scans.isError ? (
                  <ScreenError message="Could not load older scans." onRetry={() => void scans.refetch()} retrying={scans.isRefetching} />
                ) : <p role="status">Loading older scans…</p> : null}
              </div>
            )}
          </div>
        </aside>
      </div>
    </DeskShell>
  );
}
/**
 * P0-1 / P0-2 Custom sources picker.
 *
 * Functional controls only (no visual redesign): search accepted sources by
 * name/URL, filter by kind/tier, select any number with a live count, clear
 * all, select all, and save/run/edit/rename/delete a named pack. Proposed,
 * rejected and unavailable sources are never listed because the query only
 * returns accepted rows.
 */
function CustomSourcePicker(props: {
  sources: { id: number; title: string; url: string; kind: string; tier: string; status: string }[];
  packs: { id: number; name: string; sourceIds: number[]; acceptedCount: number }[];
  pickedIds: number[];
  setPickedIds: (next: number[]) => void;
  filter: string;
  setFilter: (v: string) => void;
  kindFilter: string;
  setKindFilter: (v: string) => void;
  tierFilter: string;
  setTierFilter: (v: string) => void;
  packId: number | null;
  setPackId: (v: number | null) => void;
  packName: string;
  setPackName: (v: string) => void;
  disabled: boolean;
  onSaved: () => void;
}) {
  const {
    sources, packs, pickedIds, setPickedIds, filter, setFilter,
    kindFilter, setKindFilter, tierFilter, setTierFilter,
    packId, setPackId, packName, setPackName, disabled, onSaved,
  } = props;
  const [showAllSources, setShowAllSources] = useState(false);
  const picked = new Set(pickedIds);
  const term = filter.trim().toLowerCase();
  const visible = sources.filter(
    (s) =>
      (!term || s.title.toLowerCase().includes(term) || s.url.toLowerCase().includes(term)) &&
      (!kindFilter || s.kind === kindFilter) &&
      (!tierFilter || s.tier === tierFilter),
  );
  const kinds = [...new Set(sources.map((s) => s.kind))].sort();
  const tiers = [...new Set(sources.map((s) => s.tier))].sort();

  const mutation = useMutation({
    mutationFn: async (input: { name: string; sourceIds: number[]; packId?: number }) =>
      saveScanSourcePackFn({ data: input }),
    onSuccess: () => {
      onSaved();
    },
  });
  /*
    FB5: the two presses that could fail without a word (FB0-REPORT.md Table B,
    Scan: "Delete pack … SILENT FAIL + NO UNDO + no confirm", "Rename … SILENT
    FAIL"). Unlike the mutations converted this unit, each of these has exactly
    ONE press site, so the press itself is what carries the states: the button
    disables itself and draws "Deleting…", and the outcome — the pack gone, or
    the reason the server refused — arrives as a toast. That is the
    press→pending→done/failed shape of `useDeskAction`, and it is why these two
    keep a plain `useMutation` underneath: the work is one call, not a shared
    mutation reporting for four different buttons.
  */
  const del = useMutation({
    mutationFn: async (id: number) => deleteScanSourcePackFn({ data: { packId: id } }),
    onSuccess: () => onSaved(),
  });
  /*
    FB7, item 1: "Delete pack … NO UNDO + no confirm".

    The pack is a named set an editor built by hand, and one press used to
    destroy it outright. It is two presses now, and the done toast carries an
    Undo that puts the set back -- the same shape Today's Hold/Kill and
    Opinion's Delete already use.

    What is remembered for the Undo is the pack's own name and its source ids,
    captured BEFORE the press. The list the pack came from is server state that
    the press invalidates, so reading it back afterwards would be reading the
    list the pack has just been removed from.
  */
  const lastDeletedPack = useRef<{ name: string; sourceIds: number[] } | null>(null);
  /*
    LOW-9 (A-B8): the armed state is the PACK'S OWN ID, not a boolean. Arm pack
    A, switch the picker to pack B, press "Yes, delete the pack" -- and with a
    boolean it deleted B under a prompt the editor had opened for A. The
    confirming press re-checks that the id it is holding is the one on screen
    (below), and the picker clears it when it moves. The Sources screen's
    `confirmRemove` is the same shape for the same reason.
  */
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const armed = confirmDelete !== null && confirmDelete === packId;
  const deletePack = useDeskAction<unknown>({
    pending: "Deleting…",
    done: () => "Pack deleted: the saved set is gone from this list.",
    failedLead: "Could not delete that pack. ",
    undo: () => {
      const pack = lastDeletedPack.current;
      if (!pack) return null;
      return {
        label: "Undo",
        run: async () => {
          // Rebuilt under its own name with its own ids: the way back is the
          // pack, not a new one the editor would have to re-tick by hand.
          await saveScanSourcePackFn({ data: { name: pack.name, sourceIds: pack.sourceIds } });
          lastDeletedPack.current = null;
          onSaved();
        },
      };
    },
  });
  const rename = useMutation({
    mutationFn: async (input: { packId: number; name: string }) =>
      renameScanSourcePackFn({ data: input }),
    onSuccess: () => onSaved(),
  });
  const renamePack = useDeskAction<{ name: string }>({
    pending: "Renaming…",
    /*
      The name comes back from the press rather than read from `renameTo` at
      the end: the work clears the box, and a toast that read the live field
      would race that clear and finish the sentence with an empty name.
    */
    done: (result) => `Pack renamed to “${result.name}”.`,
    failedLead: "Could not rename that pack. ",
  });
  const [renameTo, setRenameTo] = useState("");

  return (
    <div className="astra-panel plain">
      {/*
        A nested panel: the exact set a Custom scan runs on. Everything under it
        -- the saved pack, the search, the kind and tier filters, select all,
        clear all, save as pack, and the checkbox list -- is unchanged; only the
        wrapper and the button sizes moved, because ".btn.small" is a 36px
        control and every button on this desk has to clear 44px.
      */}
      <h3 className="astra-panel-h">Custom sources</h3>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <label>
          Saved pack{" "}
          <select
            className="border border-rule bg-transparent p-2"
            value={packId ?? ""}
            onChange={(e) => {
              const id = e.target.value ? Number(e.target.value) : null;
              setPackId(id);
              /* The confirm belongs to the pack it was opened for; moving the
                 picker closes it rather than re-aiming it (LOW-9). */
              setConfirmDelete(null);
              if (id) {
                const p = packs.find((x) => x.id === id);
                if (p) setPickedIds([...p.sourceIds]);
              }
            }}
            disabled={disabled}
          >
            <option value="">No pack — pick sources below</option>
            {packs.map((p) => (
              <option value={p.id} key={p.id}>
                {p.name} ({p.acceptedCount} accepted)
              </option>
            ))}
          </select>
        </label>
        {packId ? (
          <>
            <button
              type="button"
              className="btn"
              disabled={disabled || rename.isPending}
              onClick={() => {
                const p = packs.find((x) => x.id === packId);
                if (p) { setRenameTo(p.name); }
              }}
            >
              Rename…
            </button>
            {/*
              Two presses (FB7, item 1). The first arms the row, the second
              deletes -- the desk's own two-step shape, and the same one the
              Source rows' Remove now uses. `lastDeletedPack` is filled on the
              confirming press, from the pack still in `packs`, so the Undo has
              the name and the ids to rebuild it with.
            */}
            {armed ? (
              <>
                <button
                  type="button"
                  className="btn danger"
                  disabled={disabled || deletePack.isPending}
                  aria-busy={deletePack.isPending || undefined}
                  onClick={() => {
                    /*
                      The id is re-checked against the picker before anything
                      is read or deleted: an arm that outlived its pack must
                      not take a different one (LOW-9).

                      Deliberately NOT disarmed here either. Disarming first
                      turned the button back into "Delete pack" in the same
                      paint, so the pending label this action draws was never
                      visible -- the mistake the Sources screen's RemoveAction
                      documents at its own call site. The confirm clears itself
                      when the pack leaves the list, which is what a successful
                      delete does.
                    */
                    const p = packs.find((x) => x.id === packId);
                    if (!packId || !p || confirmDelete !== packId) {
                      setConfirmDelete(null);
                      return;
                    }
                    lastDeletedPack.current = { name: p.name, sourceIds: [...p.sourceIds] };
                    void deletePack.run(() => del.mutateAsync(packId));
                  }}
                >
                  {deletePack.isPending ? deletePack.pendingLabel : "Yes, delete the pack"}
                </button>
                <button
                  type="button"
                  className="btn quiet"
                  disabled={deletePack.isPending}
                  onClick={() => setConfirmDelete(null)}
                >
                  Keep
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn danger"
                disabled={disabled || deletePack.isPending}
                onClick={() => setConfirmDelete(packId)}
              >
                Delete pack
              </button>
            )}
          </>
        ) : null}
      </div>
      {renameTo ? (
        <div className="mb-2 flex items-center gap-2">
          <input
            className="border border-rule bg-transparent p-2"
            value={renameTo}
            onChange={(e) => setRenameTo(e.target.value)}
            aria-label="New pack name"
          />
          <button
            type="button"
            className="btn"
            disabled={renamePack.isPending || !renameTo.trim()}
            aria-busy={renamePack.isPending || undefined}
            onClick={() => {
              const name = renameTo.trim();
              if (!packId || !name) return;
              void renamePack.run(async () => {
                await rename.mutateAsync({ packId, name });
                setRenameTo("");
                return { name };
              });
            }}
          >
            {renamePack.isPending ? renamePack.pendingLabel : "Save name"}
          </button>
        </div>
      ) : null}

      <div className="mb-2 flex flex-wrap items-center gap-3">
        <input
          className="border border-rule bg-transparent p-2"
          placeholder="Search accepted sources by name or URL…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Search accepted sources"
          disabled={disabled}
        />
        <label>Kind{" "}
          <select className="border border-rule bg-transparent p-2" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} disabled={disabled}>
            <option value="">All kinds</option>
            {kinds.map((k) => <option value={k} key={k}>{k}</option>)}
          </select>
        </label>
        <label>Tier{" "}
          <select className="border border-rule bg-transparent p-2" value={tierFilter} onChange={(e) => setTierFilter(e.target.value)} disabled={disabled}>
            <option value="">All tiers</option>
            {tiers.map((t) => <option value={t} key={t}>{t}</option>)}
          </select>
        </label>
      </div>

      <p className="mb-2 meta">
        <b>{pickedIds.length} selected</b> · {visible.length} matching · only accepted sources are selectable
      </p>
      <div className="mb-2 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn"
          disabled={disabled}
          onClick={() => setPickedIds([...new Set([...pickedIds, ...visible.map((s) => s.id)])])}
        >
          Select all matching
        </button>
        <button type="button" className="btn" disabled={disabled || !pickedIds.length} onClick={() => setPickedIds([])}>
          Clear all
        </button>
        <button
          type="button"
          className="btn"
          disabled={disabled || mutation.isPending || (!pickedIds.length && !packName.trim())}
          onClick={() => {
            const name = packName.trim() || window.prompt("Name this pack")?.trim() || "";
            if (!name) return;
            mutation.mutate({ name, sourceIds: pickedIds, packId: packId ?? undefined });
          }}
        >
          {packId ? "Update pack with selection" : "Save selection as pack"}
        </button>
      </div>
      {!packId ? (
        <input
          className="mb-2 border border-rule bg-transparent p-2"
          placeholder="Optional: name this pack"
          value={packName}
          onChange={(e) => setPackName(e.target.value)}
          aria-label="Pack name"
          disabled={disabled}
        />
      ) : null}
      {mutation.isError ? (
        // The pack name box has no `maxLength` and `packSaveInput` caps it at
        // 120, so a long name printed the schema here.
        <p className="wire-warn">
          {editorActionError(mutation.error instanceof Error ? mutation.error.message : "", "save that pack") ??
            "Could not save the pack."}
        </p>
      ) : null}

      <div className="max-h-72 overflow-auto border border-rule">
        {visible.length === 0 ? (
          <p className="p-2 wire-sum">No accepted sources match this filter.</p>
        ) : (
          visible.slice(0, showAllSources ? undefined : 5).map((s) => (
            <label key={s.id} className="flex items-start gap-2 border-b border-rule p-2 last:border-b-0">
              <input
                type="checkbox"
                checked={picked.has(s.id)}
                disabled={disabled}
                onChange={(e) => {
                  setPickedIds(
                    e.target.checked ? [...new Set([...pickedIds, s.id])] : pickedIds.filter((id) => id !== s.id),
                  );
                }}
              />
              <span>
                <b>{s.title}</b>
                <span className="meta"> · {s.tier} · {s.kind}</span>
                <br />
                <span className="meta">{s.url}</span>
              </span>
            </label>
          ))
        )}
      </div>
      {visible.length > 5 && !showAllSources ? <InkButton tone="quiet" onClick={() => setShowAllSources(true)}>Show all {visible.length}</InkButton> : null}
    </div>
  );
}
