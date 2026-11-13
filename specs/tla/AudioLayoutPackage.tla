------------------------ MODULE AudioLayoutPackage -------------------------
EXTENDS Naturals

\* Package-level companion to StandardAudioLayout. Rows abstract valid row
\* vectors; their geometry and audio-edit independence are checked separately.
\* Mapping: Standard's existing layout writer saves the sidecar, then receives
\* confirmation. GUI prepare awaits that writer; CLI pack never contacts a
\* Studio. archive::collect freezes source, reads only saved optional metadata,
\* assembles the VMG and rechecks source before publication. archive::open
\* restores only matching supported metadata, never authored audio.
\*
\* One audio change and two local row edits per observed audio may interleave
\* with persistence, confirmation and packaging. Disk replacement and its
\* response are distinct: pending/failed IO cannot count as confirmed saving.
\* Cache IO may never return; the existing request timeout can fail GUI export.
\* A failed old write must still allow a queued newer preference one attempt.
\* CLI must settle even with a live page's pending writer. Fairness applies to
\* internal package steps and timeout, not successful IO or browser replies.
\* A confirmed preference can be superseded by later writes; this is not a
\* cross-page ownership/transaction protocol. Hash collisions, filesystem
\* durability, ZIP integrity and real IO are outside this finite model.
\* EmptyAudio=0 models a fresh empty project, =1 clears audio during work,
\* and =2 keeps the nonempty scenarios. Empty work has no row preference to
\* save and cannot fail export because an obsolete writer is pending/failed.
\* Existing matching empty metadata may still travel as an optional field.
\* Initial confirmed=saved deliberately represents an already acknowledged
\* layout: StartWrite does not rewrite that identical initial value. Store
\* tests connect this assumption to first sync and late older-write handling.

CONSTANTS GuiExport, EmptyAudio, Mutation
ASSUME /\ GuiExport \in BOOLEAN
       /\ EmptyAudio \in 0..2
       /\ Mutation \in {"none", "skip-save", "drop-layout", "skip-match",
                         "skip-final-check", "trust-import", "no-timeout", "stall-newer", "wait-empty"}

None == 3
VARIABLE s
vars == <<s>>

Init == s = [audio |-> 0, viewAudio |-> 0, edits |-> 0, changed |-> FALSE,
    phase |-> "idle", writer |-> "idle", pendingAudio |-> 0, pendingRows |-> 0,
    savedAudio |-> 0, savedRows |-> 0, confirmedAudio |-> 0, confirmedRows |-> 0,
    frozenAudio |-> 0, packageRows |-> None, packageStamp |-> 0,
    imported |-> FALSE, importedRows |-> None, importedAudio |-> 0,
    badUnconfirmed |-> FALSE, badOmission |-> FALSE, badPair |-> FALSE,
    badPublish |-> FALSE, badRestore |-> FALSE, badStall |-> FALSE,
    badEmptyFailure |-> FALSE]

NoAudio == s.viewAudio = EmptyAudio

EditRows ==
    /\ ~NoAudio /\ s.edits < 2
    /\ s' = [s EXCEPT !.edits = @ + 1,
          !.writer = IF @ = "failed" THEN "idle" ELSE @]
ChangeAudio ==
    /\ ~s.changed
    /\ s' = [s EXCEPT !.audio = 1, !.changed = TRUE]
ObserveAudio ==
    /\ s.viewAudio # s.audio
    /\ s' = [s EXCEPT !.viewAudio = s.audio, !.edits = 0,
          !.writer = IF @ = "failed" THEN "idle" ELSE @]
StartWrite ==
    /\ ~NoAudio /\ s.writer = "idle"
    /\ <<s.viewAudio, s.edits>> # <<s.confirmedAudio, s.confirmedRows>>
    /\ s' = [s EXCEPT !.writer = "pending", !.pendingAudio = s.viewAudio,
          !.pendingRows = s.edits]
WriteDisk ==
    /\ s.writer = "pending"
    /\ s' = [s EXCEPT !.writer = "written", !.savedAudio = s.pendingAudio,
          !.savedRows = s.pendingRows]
AcknowledgeWrite ==
    /\ s.writer = "written"
    /\ s' = [s EXCEPT !.writer = "idle", !.confirmedAudio = s.pendingAudio,
          !.confirmedRows = s.pendingRows]
FailWrite ==
    /\ s.writer \in {"pending", "written"}
    /\ LET newer == <<s.viewAudio, s.edits>> # <<s.pendingAudio, s.pendingRows>>
           stalled == ~newer \/ Mutation = "stall-newer"
       IN s' = [s EXCEPT !.writer = IF stalled THEN "failed" ELSE "idle",
          !.badStall = @ \/ (newer /\ stalled)]
Request ==
    /\ s.phase = "idle"
    /\ s' = [s EXCEPT !.phase = IF GuiExport THEN "saving" ELSE "ready"]
Saved == <<s.viewAudio, s.edits>> = <<s.confirmedAudio, s.confirmedRows>>
Prepared == (NoAudio /\ Mutation # "wait-empty") \/ (s.writer = "idle" /\ Saved)
Ready ==
    /\ s.phase = "saving"
    /\ Prepared \/ Mutation = "skip-save"
    /\ s' = [s EXCEPT !.phase = "ready",
          !.badUnconfirmed = @ \/ ~(NoAudio \/ (s.writer = "idle" /\ Saved))]
SaveFailed ==
    /\ s.phase = "saving" /\ s.writer = "failed"
    /\ ~NoAudio \/ Mutation = "wait-empty"
    /\ s' = [s EXCEPT !.phase = "failed", !.badEmptyFailure = @ \/ NoAudio]
Timeout ==
    /\ s.phase = "saving" /\ Mutation # "no-timeout"
    /\ ~NoAudio \/ Mutation = "wait-empty"
    /\ s' = [s EXCEPT !.phase = "failed", !.badEmptyFailure = @ \/ NoAudio]
Freeze ==
    /\ s.phase = "ready"
    /\ s' = [s EXCEPT !.phase = "frozen", !.frozenAudio = s.audio]
Assemble ==
    /\ s.phase = "frozen"
    /\ LET matches == s.savedAudio = s.frozenAudio
           rows == IF Mutation = "drop-layout" THEN None
                   ELSE IF matches \/ Mutation = "skip-match" THEN s.savedRows ELSE None
       IN s' = [s EXCEPT !.phase = "assembled", !.packageRows = rows,
          !.packageStamp = s.savedAudio,
          !.badPair = @ \/ (rows # None /\ ~matches),
          !.badOmission = @ \/ (matches /\ rows # s.savedRows)]
Publish ==
    /\ s.phase = "assembled"
    /\ LET matches == s.audio = s.frozenAudio
           accept == matches \/ Mutation = "skip-final-check"
       IN s' = [s EXCEPT !.phase = IF accept THEN "packed" ELSE "failed",
          !.badPublish = @ \/ (accept /\ ~matches)]
Import(valid) ==
    /\ s.phase = "packed" /\ ~s.imported /\ valid \in BOOLEAN
    /\ LET stamp == IF valid THEN s.packageStamp ELSE 1 - s.frozenAudio
           allowed == s.packageRows # None /\
                      (stamp = s.frozenAudio \/ Mutation = "trust-import")
       IN s' = [s EXCEPT !.imported = TRUE, !.importedAudio = s.frozenAudio,
          !.importedRows = IF allowed THEN s.packageRows ELSE None,
          !.badRestore = @ \/ (allowed /\ stamp # s.frozenAudio)]

Next == EditRows \/ ChangeAudio \/ ObserveAudio \/ StartWrite \/ WriteDisk
        \/ AcknowledgeWrite \/ FailWrite \/ Request \/ Ready \/ SaveFailed
        \/ Timeout \/ Freeze \/ Assemble \/ Publish \/ (\E valid \in BOOLEAN : Import(valid))
Spec == Init /\ [][Next]_vars /\ WF_vars(Ready) /\ WF_vars(SaveFailed)
        /\ WF_vars(Timeout) /\ WF_vars(Freeze) /\ WF_vars(Assemble) /\ WF_vars(Publish)
TypeOK == /\ s.audio \in 0..1 /\ s.viewAudio \in 0..1 /\ s.edits \in 0..2
          /\ s.writer \in {"idle", "pending", "written", "failed"}
          /\ s.savedAudio \in 0..1 /\ s.savedRows \in 0..2
          /\ s.confirmedAudio \in 0..1 /\ s.confirmedRows \in 0..2
          /\ s.phase \in {"idle", "saving", "ready", "frozen", "assembled", "packed", "failed"}
          /\ s.packageRows \in 0..3 /\ s.importedRows \in 0..3
GuiSaveConfirmed == ~s.badUnconfirmed
NewerRowsCanSave == ~s.badStall
EmptyLayoutIndependent == ~s.badEmptyFailure
NoLostManualLayout == ~s.badOmission
MetadataMatchesWork == ~s.badPair
WorkRecheckedBeforePublish == ~s.badPublish
OnlyMatchingMetadataRestored == ~s.badRestore
RestorationCannotEditAudio == s.imported => s.importedAudio = s.frozenAudio
PackageSettles == s.phase # "idle" ~> (s.phase \in {"packed", "failed"})

=============================================================================
