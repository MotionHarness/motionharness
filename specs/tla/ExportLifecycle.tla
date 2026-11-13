------------------------- MODULE ExportLifecycle -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Workers, FrameCount, QueueDepth, SafeCleanup, SafeSupervisor, SafeDurableSuccess
ASSUME /\ Workers # {} /\ FrameCount > 0 /\ QueueDepth > 0
       /\ SafeCleanup \in BOOLEAN /\ SafeSupervisor \in BOOLEAN /\ SafeDurableSuccess \in BOOLEAN

\* One export admitted under Exports::begin's mutex. Other start requests
\* observe locked and are rejected; request admission is not modeled here.
\* Worker capture completion, ordered encoding, cancellation, upload and
\* supervisor exit are separate actions, matching their async boundaries.
\* A worker denotes a live browser surface, including cancelled author work
\* which remains alive until Chrome exits. No GPU or codec math is modeled.
VARIABLES pc, phase, locked, exporting, cancelRequested, failed,
          alive, inFlight, issued, ready, encoded, uploading,
          fileExists, artifactOwned, cleanupPending, durableSuccess, pendingOutcome

vars == <<pc, phase, locked, exporting, cancelRequested, failed,
          alive, inFlight, issued, ready, encoded, uploading,
          fileExists, artifactOwned, cleanupPending, durableSuccess, pendingOutcome>>

Terminal == {"completed", "cancelled", "failed"}
Frames == 1..FrameCount
BusyWorkers == {w \in Workers : inFlight[w] # 0}
Buffered == Cardinality(BusyWorkers) + Cardinality(ready)

Init ==
    /\ pc = "starting" /\ phase = "preparing"
    /\ locked = TRUE /\ exporting = TRUE /\ cancelRequested = FALSE /\ failed = FALSE
    /\ alive = {} /\ inFlight = [w \in Workers |-> 0]
    /\ issued = 0 /\ ready = {} /\ encoded = 0 /\ uploading = FALSE
    /\ fileExists = FALSE /\ artifactOwned = FALSE /\ cleanupPending = FALSE
    /\ durableSuccess = FALSE /\ pendingOutcome = "failed"

Launch ==
    /\ pc = "starting"
    /\ alive' = Workers
    /\ pc' = IF cancelRequested THEN "closing" ELSE "rendering"
    /\ phase' = IF cancelRequested THEN "cancelling" ELSE "rendering"
    /\ UNCHANGED <<locked, exporting, cancelRequested, failed, inFlight,
                   issued, ready, encoded, uploading, fileExists,
                   artifactOwned, cleanupPending, durableSuccess, pendingOutcome>>

Cancel ==
    /\ locked /\ ~cancelRequested
    /\ cancelRequested' = TRUE /\ phase' = "cancelling"
    /\ UNCHANGED <<pc, locked, exporting, failed, alive, inFlight, issued,
                   ready, encoded, uploading, fileExists, artifactOwned,
                   cleanupPending, durableSuccess, pendingOutcome>>

ObserveCancel ==
    /\ pc \in {"rendering", "uploading"} /\ cancelRequested
    /\ pc' = "closing"
    /\ UNCHANGED <<phase, locked, exporting, cancelRequested, failed, alive,
                   inFlight, issued, ready, encoded, uploading, fileExists,
                   artifactOwned, cleanupPending, durableSuccess, pendingOutcome>>

Issue(w) ==
    /\ pc = "rendering" /\ ~cancelRequested
    /\ w \in alive /\ inFlight[w] = 0
    /\ issued < FrameCount /\ Buffered < QueueDepth
    /\ inFlight' = [inFlight EXCEPT ![w] = issued + 1]
    /\ issued' = issued + 1
    /\ UNCHANGED <<pc, phase, locked, exporting, cancelRequested, failed,
                   alive, ready, encoded, uploading, fileExists,
                   artifactOwned, cleanupPending, durableSuccess, pendingOutcome>>

Capture(w) ==
    /\ pc = "rendering" /\ w \in BusyWorkers
    /\ ready' = ready \cup {inFlight[w]}
    /\ inFlight' = [inFlight EXCEPT ![w] = 0]
    /\ UNCHANGED <<pc, phase, locked, exporting, cancelRequested, failed,
                   alive, issued, encoded, uploading, fileExists,
                   artifactOwned, cleanupPending, durableSuccess, pendingOutcome>>

Encode ==
    /\ pc = "rendering" /\ encoded + 1 \in ready
    /\ ready' = ready \ {encoded + 1} /\ encoded' = encoded + 1
    /\ UNCHANGED <<pc, phase, locked, exporting, cancelRequested, failed,
                   alive, inFlight, issued, uploading, fileExists,
                   artifactOwned, cleanupPending, durableSuccess, pendingOutcome>>

BeginUpload ==
    /\ pc = "rendering" /\ encoded = FrameCount /\ ~cancelRequested
    /\ pc' = "uploading" /\ phase' = "saving" /\ uploading' = TRUE
    /\ UNCHANGED <<locked, exporting, cancelRequested, failed, alive,
                   inFlight, issued, ready, encoded, fileExists,
                   artifactOwned, cleanupPending, durableSuccess, pendingOutcome>>

\* Cancellation may arrive after promotion started but before it reports.
EndUpload ==
    /\ pc = "uploading" /\ uploading
    /\ pc' = "closing" /\ uploading' = FALSE
    /\ fileExists' = TRUE /\ artifactOwned' = TRUE
    /\ UNCHANGED <<phase, locked, exporting, cancelRequested, failed, alive,
                   inFlight, issued, ready, encoded, cleanupPending, durableSuccess, pendingOutcome>>

FailWork ==
    /\ pc \in {"starting", "rendering", "uploading"}
    /\ pc' = "closing" /\ failed' = TRUE
    /\ UNCHANGED <<phase, locked, exporting, cancelRequested, alive,
                   inFlight, issued, ready, encoded, uploading, fileExists,
                   artifactOwned, cleanupPending, durableSuccess, pendingOutcome>>

AbortUpload ==
    /\ pc \in {"closing", "finishing"} /\ uploading
    /\ uploading' = FALSE
    /\ UNCHANGED <<pc, phase, locked, exporting, cancelRequested, failed,
                   alive, inFlight, issued, ready, encoded, fileExists,
                   artifactOwned, cleanupPending, durableSuccess, pendingOutcome>>

\* Represents joined process exit (normal or forced), not merely sending abort.
CloseRenderer ==
    /\ pc = "closing"
    /\ alive' = {} /\ inFlight' = [w \in Workers |-> 0] /\ ready' = {}
    /\ pc' = "finishing"
    /\ UNCHANGED <<phase, locked, exporting, cancelRequested, failed,
                   issued, encoded, uploading, fileExists, artifactOwned,
                   cleanupPending, durableSuccess, pendingOutcome>>

Outcome == IF cancelRequested THEN "cancelled"
           ELSE IF fileExists /\ ~failed THEN "completed" ELSE "failed"

\* Exports::finish executes synchronously under the export mutex. A failed
\* remove_file is a returned I/O error, not an indefinitely running operation.
\* SafeCleanup=FALSE reproduces the old take()+? path: it loses the owned
\* pathname and exits before unlocking, although the file still exists.
Finish(removalFails) ==
    LET remove == artifactOwned /\ Outcome # "completed"
        abandoned == remove /\ removalFails /\ ~SafeCleanup
    IN /\ pc = "finishing" /\ ~uploading
       /\ pendingOutcome' = Outcome
       /\ phase' = IF abandoned THEN Outcome ELSE "finalizing"
       /\ pc' = IF abandoned THEN "abandoned" ELSE "persisting"
       /\ locked' = abandoned
       /\ fileExists' = (fileExists /\ ~(remove /\ ~removalFails))
       /\ artifactOwned' = (artifactOwned /\ (~remove \/ (removalFails /\ SafeCleanup)))
       /\ cleanupPending' = (remove /\ removalFails /\ SafeCleanup)
       /\ UNCHANGED <<exporting, cancelRequested, failed, alive, inFlight,
                      issued, ready, encoded, uploading, durableSuccess>>

\* Finish and Persist split synchronous I/O for analysis; the actual mutex
\* hides pendingOutcome from readers until persistence returns. The public
\* phase becomes failed on journal error, retaining ownership for cleanup.
\* SafeDurableSuccess=FALSE publishes completed despite a failed journal.
\* SafeSupervisor=FALSE independently reproduces a skipped store(false).
Persist(journalFails) ==
    /\ pc = "persisting"
    /\ pc' = IF journalFails /\ ~SafeSupervisor THEN "abandoned" ELSE "done"
    /\ exporting' = (journalFails /\ ~SafeSupervisor)
    /\ phase' = IF journalFails /\ SafeDurableSuccess THEN "failed" ELSE pendingOutcome
    /\ durableSuccess' = (~journalFails /\ pendingOutcome = "completed")
    /\ cleanupPending' = (cleanupPending \/ (journalFails /\ artifactOwned /\ SafeDurableSuccess))
    /\ UNCHANGED <<locked, cancelRequested, failed, alive, inFlight,
                   issued, ready, encoded, uploading, fileExists,
                   artifactOwned, pendingOutcome>>

Progress == Launch \/ ObserveCancel \/ Encode \/ BeginUpload \/ EndUpload
            \/ AbortUpload \/ CloseRenderer
            \/ (\E w \in Workers : Issue(w) \/ Capture(w))
            \/ (\E failure \in BOOLEAN : Finish(failure) \/ Persist(failure))
Next == Progress \/ Cancel \/ FailWork

\* Weak fairness of host/worker progress abstracts returned capture/encode/
\* I/O operations or their enforced deadlines and joined process termination.
\* Permanent unkillable processes are outside this liveness assumption;
\* neither arbitrary user cancellation nor successful file deletion is assumed.
Spec == Init /\ [][Next]_vars /\ WF_vars(Progress)

TypeOK ==
    /\ pc \in {"starting", "rendering", "uploading", "closing", "finishing", "persisting", "done", "abandoned"}
    /\ phase \in {"preparing", "rendering", "saving", "cancelling", "finalizing"} \cup Terminal
    /\ <<locked, exporting, cancelRequested, failed, uploading,
         fileExists, artifactOwned, cleanupPending>> \in BOOLEAN \X BOOLEAN \X BOOLEAN \X BOOLEAN \X BOOLEAN \X BOOLEAN \X BOOLEAN \X BOOLEAN
    /\ alive \subseteq Workers /\ inFlight \in [Workers -> 0..FrameCount]
    /\ issued \in 0..FrameCount /\ encoded \in 0..issued /\ ready \subseteq Frames
    /\ durableSuccess \in BOOLEAN /\ pendingOutcome \in Terminal
NoEarlyUnlock == ~locked => (alive = {} /\ ~uploading)
QueueBounded == Buffered <= QueueDepth
OwnedArtifact == fileExists => artifactOwned \/ cleanupPending
CompletionValid == phase = "completed" => (durableSuccess /\ ~cancelRequested /\ fileExists /\ ~failed /\ encoded = FrameCount)
EventuallyReleased == <> (pc = "done" /\ ~locked /\ ~exporting)
=============================================================================
