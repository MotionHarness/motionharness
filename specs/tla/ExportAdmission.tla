--------------------------- MODULE ExportAdmission ---------------------------
EXTENDS Naturals, FiniteSets

\* Current multi-job export-slot protocol after background editing was enabled.
\* Reserve/Admit/Schedule: session/export.rs /exports/start holds mutation from
\* validation through Exports::begin, exporting.store(true) and jobs.spawn.
\* Cancel: exports.rs cancel keeps the slot for newly admitted jobs because
\* worker_started is true even before Chrome has launched or claimed a runner.
\* Finish: session/export.rs finish_supervised_export changes the job's locked
\* state and clears exporting under the SAME exports mutex. No await splits it.
\* Close: lifecycle.rs claim_close owns mutation and checks BOTH export flags.
\*
\* The export slot does not block document edits. It only limits export jobs.
\* A job's live set membership abstracts its browser/process resources, not its
\* later telemetry or retry_latest continuation. The latter can overlap a new
\* job without re-clearing busy state. Each ID is admitted at most once.
\* Snapshot identity/GC are covered separately; codec work, upload details,
\* durable completion and process-group implementation are not modeled here.
\* Work eventually returns and process termination succeeds. OS failures which
\* prevent proving process exit are excluded; cleanup must never guess exit.
\*
\* Both protections removed by the negative controls exist in current source.
\* ReleaseOnCancel models freeing the slot before process exit. SplitFinish
\* models moving the global busy reset outside the completion mutex. They are
\* sensitivity checks, not newly discovered defects in the current source.

CONSTANTS JobCount, ReleaseOnCancel, SplitFinish
ASSUME /\ JobCount \in 1..3
       /\ ReleaseOnCancel \in BOOLEAN /\ SplitFinish \in BOOLEAN

Jobs == 1..JobCount
Phases == {"idle", "checking", "admitted", "queued", "booting", "rendering",
           "stopping", "exited", "publishing", "finished", "rejected"}

VARIABLES phase, mutation, slot, exporting, cancelled, live, closed
vars == <<phase, mutation, slot, exporting, cancelled, live, closed>>

Init ==
    /\ phase = [j \in Jobs |-> "idle"]
    /\ mutation = 0 /\ slot = 0 /\ exporting = FALSE
    /\ cancelled = {} /\ live = {} /\ closed = FALSE

Reserve(j) ==
    /\ ~closed /\ mutation = 0 /\ phase[j] = "idle"
    /\ mutation' = j
    /\ phase' = [phase EXCEPT ![j] = "checking"]
    /\ UNCHANGED <<slot, exporting, cancelled, live, closed>>

\* Exports::begin's check and registration are one synchronous mutex section.
Admit(j) ==
    /\ mutation = j /\ phase[j] = "checking" /\ slot = 0
    /\ slot' = j /\ phase' = [phase EXCEPT ![j] = "admitted"]
    /\ UNCHANGED <<mutation, exporting, cancelled, live, closed>>

Reject(j) ==
    /\ mutation = j /\ phase[j] = "checking" /\ slot # 0
    /\ mutation' = 0 /\ phase' = [phase EXCEPT ![j] = "rejected"]
    /\ UNCHANGED <<slot, exporting, cancelled, live, closed>>

\* Optional diagnostics can await between Admit and Schedule, but mutation
\* remains held, so close cannot cross that admission decision.
Schedule(j) ==
    /\ mutation = j /\ phase[j] = "admitted"
    /\ exporting' = TRUE /\ mutation' = 0
    /\ phase' = [phase EXCEPT ![j] = "queued"]
    /\ UNCHANGED <<slot, cancelled, live, closed>>

Launch(j) ==
    /\ phase[j] = "queued"
    /\ live' = live \cup {j}
    /\ phase' = [phase EXCEPT ![j] = "booting"]
    /\ UNCHANGED <<mutation, slot, exporting, cancelled, closed>>

Claim(j) ==
    /\ phase[j] = "booting"
    /\ phase' = [phase EXCEPT ![j] = IF j \in cancelled THEN "stopping" ELSE "rendering"]
    /\ UNCHANGED <<mutation, slot, exporting, cancelled, live, closed>>

Cancel(j) ==
    /\ slot = j /\ j \notin cancelled
    /\ cancelled' = cancelled \cup {j}
    /\ slot' = IF ReleaseOnCancel THEN 0 ELSE slot
    /\ UNCHANGED <<phase, mutation, exporting, live, closed>>

\* Normal completion, failure and observed cancellation all proceed to joined
\* process exit. A cancellation request by itself does not remove live work.
Stop(j) ==
    /\ phase[j] = "rendering"
    /\ phase' = [phase EXCEPT ![j] = "stopping"]
    /\ UNCHANGED <<mutation, slot, exporting, cancelled, live, closed>>

Exit(j) ==
    /\ phase[j] = "stopping"
    /\ live' = live \ {j}
    /\ phase' = [phase EXCEPT ![j] = "exited"]
    /\ UNCHANGED <<mutation, slot, exporting, cancelled, closed>>

Finish(j) ==
    /\ phase[j] = "exited"
    /\ slot' = IF slot = j THEN 0 ELSE slot
    /\ exporting' = IF SplitFinish THEN exporting ELSE FALSE
    /\ phase' = [phase EXCEPT ![j] = IF SplitFinish THEN "publishing" ELSE "finished"]
    /\ UNCHANGED <<mutation, cancelled, live, closed>>

LateBusyReset(j) ==
    /\ SplitFinish /\ phase[j] = "publishing"
    /\ exporting' = FALSE
    /\ phase' = [phase EXCEPT ![j] = "finished"]
    /\ UNCHANGED <<mutation, slot, cancelled, live, closed>>

Close ==
    /\ ~closed /\ mutation = 0 /\ slot = 0 /\ ~exporting
    /\ closed' = TRUE
    /\ UNCHANGED <<phase, mutation, slot, exporting, cancelled, live>>

Progress(j) == Admit(j) \/ Reject(j) \/ Schedule(j) \/ Launch(j) \/ Claim(j)
               \/ Stop(j) \/ Exit(j) \/ Finish(j) \/ LateBusyReset(j)
Next == Close \/ (\E j \in Jobs: Reserve(j) \/ Cancel(j) \/ Progress(j))
Spec == Init /\ [][Next]_vars /\ (\A j \in Jobs: WF_vars(Progress(j)))

TypeOK ==
    /\ phase \in [Jobs -> Phases] /\ mutation \in Jobs \cup {0}
    /\ slot \in Jobs \cup {0} /\ exporting \in BOOLEAN
    /\ cancelled \subseteq Jobs /\ live \subseteq Jobs /\ closed \in BOOLEAN

SingleLiveExport == Cardinality(live) <= 1
LiveWorkOwnsSlot == \A j \in live: slot = j
BusyCoversLiveWork == live # {} => exporting
ClosedWithoutWork == closed => (live = {} /\ slot = 0 /\ mutation = 0)
AdmissionsSettle == \A j \in Jobs:
    (phase[j] \notin {"idle", "finished", "rejected"}) ~>
    (phase[j] \in {"finished", "rejected"})

=============================================================================
