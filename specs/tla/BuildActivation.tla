--------------------------- MODULE BuildActivation ---------------------------
EXTENDS Naturals, Integers, FiniteSets, TLC

\* Host protocol: session/updates.rs prepare_build(), activate(),
\* refresh_source(), retry_latest(), and retire_builds().
\*
\* Source contents and watcher epochs advance independently. A generation is
\* allocated for each distinct preparation input, not for each source edit.
\* Certified Standard audio-only commits reuse the immutable runtime and update
\* their source snapshot; that admission is checked in StandardAudioUpdate.
\* Compilation and trial rendering are separate steps; document edits, export
\* acquisition and source writes may interleave with either one. Commit models
\* the final source/baseline checks and publication under the mutation lock.
\* The filesystem's writes after the last hash check are outside that commit
\* abstraction: an active image may become stale immediately after publication.
\* Recovery previews, migration errors and disk durability are separate models.
\* The compatible-schema case leaves document values/revision unchanged during
\* activation; only modeled editor operations advance revision. Migration-driven
\* document changes and author trial-render semantics are not checked here.
\*
\* The bounded environment makes at most MaxSources source changes, MaxEdits
\* document edits and one export. Preparation/validation succeed and eventually
\* return; the export eventually releases its task slot. Fairness below models these
\* assumptions, not a guarantee for hung authored code or an unkillable process.
\* Each input stamp is prepared once; retries reuse the compiled generation.
\* MaxEdits <= 2 keeps validation retries below activate()'s three-attempt limit.
\* The displayed generation belongs to a live, unexpired Studio client lease.
\* Heartbeat expiry (300,000 ms in retire_builds) and resuming sleeping clients
\* are outside this retention model.

CONSTANTS MaxSources, MaxEdits, Mutation
ASSUME /\ MaxSources \in 1..2
       /\ MaxEdits \in 0..2
       /\ Mutation \in {"none", "skip-source-check", "skip-document-check",
                         "drop-latest-retention", "drop-export-retention"}

MaxGenerations == 2 * MaxSources
Generations == 0..MaxGenerations
NoGeneration == -1
Phases == {"unused", "preparing", "ready", "validating", "checked", "done"}

VARIABLES disk, epoch, serial, prepared, candidates, builds, preparing,
          validating, active, activeEpoch, displayed, latest, revision, edits,
          exportBusy, exportStarted, collecting, collectedSerial, retained,
          sourceChecksHeld, exportGeneration

vars == <<disk, epoch, serial, prepared, candidates, builds, preparing,
          validating, active, activeEpoch, displayed, latest, revision, edits,
          exportBusy, exportStarted, collecting, collectedSerial, retained,
          sourceChecksHeld, exportGeneration>>

Stamp == <<epoch, disk>>
Current == candidates[active].source = disk /\ activeEpoch = epoch
Fresh(g) == candidates[g].source = disk /\ candidates[g].epoch = epoch
EditorOwned == {active, displayed, latest} \cup
               (IF validating = NoGeneration THEN {} ELSE {validating})
ExportOwned == IF exportBusy THEN {exportGeneration} ELSE {}
Owned == EditorOwned \cup ExportOwned

Init ==
  /\ disk = 0 /\ epoch = 0 /\ serial = 0
  /\ prepared = {<<0, 0>>}
  /\ candidates = [g \in Generations |->
       [source |-> 0, epoch |-> 0, baseline |-> 0,
        phase |-> IF g = 0 THEN "done" ELSE "unused"]]
  /\ builds = {0} /\ preparing = NoGeneration /\ validating = NoGeneration
  /\ active = 0 /\ activeEpoch = 0 /\ displayed = 0 /\ latest = 0
  /\ revision = 0 /\ edits = 0
  /\ exportBusy = FALSE /\ exportStarted = FALSE
  /\ collecting = FALSE /\ collectedSerial = 0 /\ retained = {}
  /\ sourceChecksHeld = TRUE /\ exportGeneration = NoGeneration

SourceWrite ==
  /\ disk < MaxSources
  /\ disk' = disk + 1
  /\ UNCHANGED <<epoch, serial, prepared, candidates, builds, preparing,
       validating, active, activeEpoch, displayed, latest, revision, edits,
       exportBusy, exportStarted, collecting, collectedSerial, retained,
       sourceChecksHeld, exportGeneration>>

WatcherNotification ==
  /\ epoch < disk /\ epoch' = disk
  /\ UNCHANGED <<disk, serial, prepared, candidates, builds, preparing,
       validating, active, activeEpoch, displayed, latest, revision, edits,
       exportBusy, exportStarted, collecting, collectedSerial, retained,
       sourceChecksHeld, exportGeneration>>

EditDocument ==
  /\ edits < MaxEdits /\ ~collecting
  /\ edits' = edits + 1 /\ revision' = revision + 1
  /\ UNCHANGED <<disk, epoch, serial, prepared, candidates, builds, preparing,
       validating, active, activeEpoch, displayed, latest, exportBusy,
       exportStarted, collecting, collectedSerial, retained, sourceChecksHeld,
       exportGeneration>>

StartBuild ==
  /\ preparing = NoGeneration /\ ~Current /\ Stamp \notin prepared
  /\ serial < MaxGenerations
  /\ serial' = serial + 1 /\ preparing' = serial + 1
  /\ prepared' = prepared \cup {Stamp}
  /\ candidates' = [candidates EXCEPT ![serial + 1] =
       [source |-> disk, epoch |-> epoch, baseline |-> revision,
        phase |-> "preparing"]]
  /\ UNCHANGED <<disk, epoch, builds, validating, active, activeEpoch,
       displayed, latest, revision, edits, exportBusy, exportStarted,
       collecting, collectedSerial, retained, sourceChecksHeld, exportGeneration>>

FinishBuild ==
  /\ preparing # NoGeneration
  /\ LET g == preparing IN
       /\ builds' = builds \cup {g}
       /\ candidates' = [candidates EXCEPT ![g].phase = "ready"]
       /\ latest' = IF candidates[g].epoch = epoch THEN g ELSE latest
  /\ preparing' = NoGeneration
  /\ UNCHANGED <<disk, epoch, serial, prepared, validating, active, activeEpoch,
       displayed, revision, edits, exportBusy, exportStarted, collecting,
       collectedSerial, retained, sourceChecksHeld, exportGeneration>>

BeginValidation(g) ==
  /\ validating = NoGeneration /\ g \in builds
  /\ candidates[g].phase = "ready"
  /\ Fresh(g)
  /\ validating' = g
  /\ candidates' = [candidates EXCEPT ![g].phase = "validating",
                                     ![g].baseline = revision]
  /\ UNCHANGED <<disk, epoch, serial, prepared, builds, preparing, active,
       activeEpoch, displayed, latest, revision, edits, exportBusy,
       exportStarted, collecting, collectedSerial, retained, sourceChecksHeld,
       exportGeneration>>

FinishValidation ==
  /\ validating # NoGeneration
  /\ candidates[validating].phase = "validating"
  /\ candidates' = [candidates EXCEPT ![validating].phase = "checked"]
  /\ UNCHANGED <<disk, epoch, serial, prepared, builds, preparing, validating,
       active, activeEpoch, displayed, latest, revision, edits, exportBusy,
       exportStarted, collecting, collectedSerial, retained, sourceChecksHeld,
       exportGeneration>>

ApplyValidation ==
  /\ validating # NoGeneration /\ ~collecting
  /\ candidates[validating].phase = "checked"
  /\ LET g == validating
         allowed == (Fresh(g) \/ Mutation = "skip-source-check")
                    /\ (candidates[g].baseline = revision \/
                        Mutation = "skip-document-check")
     IN /\ active' = IF allowed THEN g ELSE active
        /\ activeEpoch' = IF allowed THEN candidates[g].epoch ELSE activeEpoch
        /\ revision' = IF allowed THEN candidates[g].baseline ELSE revision
        /\ sourceChecksHeld' = (sourceChecksHeld /\ (~allowed \/ Fresh(g)))
        /\ candidates' = [candidates EXCEPT ![g].phase =
              IF allowed \/ ~Fresh(g) THEN "done" ELSE "ready"]
  /\ validating' = NoGeneration
  /\ UNCHANGED <<disk, epoch, serial, prepared, builds, preparing, displayed,
       latest, edits, exportBusy, exportStarted, collecting, collectedSerial,
       retained, exportGeneration>>

RefreshUnchanged ==
  /\ candidates[active].source = disk /\ activeEpoch # epoch
  /\ activeEpoch' = epoch
  /\ UNCHANGED <<disk, epoch, serial, prepared, candidates, builds, preparing,
       validating, active, displayed, latest, revision, edits, exportBusy,
       exportStarted, collecting, collectedSerial, retained, sourceChecksHeld,
       exportGeneration>>

ShowActive ==
  /\ displayed # active /\ displayed' = active
  /\ UNCHANGED <<disk, epoch, serial, prepared, candidates, builds, preparing,
       validating, active, activeEpoch, latest, revision, edits, exportBusy,
       exportStarted, collecting, collectedSerial, retained, sourceChecksHeld,
       exportGeneration>>

\* exportBusy means ownership of the export task slot, not an editing lock.
\* Export owns a generation while editing and activation continue.
\* ExportLifecycle checks task release; snapshot admission
\* and external source writes after the final verification are not modeled.
StartExport ==
  /\ ~exportStarted /\ ~collecting
  /\ exportStarted' = TRUE /\ exportBusy' = TRUE
  /\ exportGeneration' = active
  /\ UNCHANGED <<disk, epoch, serial, prepared, candidates, builds, preparing,
       validating, active, activeEpoch, displayed, latest, revision, edits,
       collecting, collectedSerial, retained, sourceChecksHeld>>

FinishExport ==
  /\ exportBusy /\ exportBusy' = FALSE
  /\ UNCHANGED <<disk, epoch, serial, prepared, candidates, builds, preparing,
       validating, active, activeEpoch, displayed, latest, revision, edits,
       exportStarted, collecting, collectedSerial, retained, sourceChecksHeld,
       exportGeneration>>

CollectSnapshot ==
  /\ ~collecting
  /\ preparing = NoGeneration /\ validating = NoGeneration
  /\ collecting' = TRUE /\ collectedSerial' = serial
  /\ retained' = CASE Mutation = "drop-latest-retention" ->
                          {active, displayed} \cup ExportOwned
                    [] Mutation = "drop-export-retention" -> EditorOwned
                    [] OTHER -> Owned
  /\ UNCHANGED <<disk, epoch, serial, prepared, candidates, builds, preparing,
       validating, active, activeEpoch, displayed, latest, revision, edits,
       exportBusy, exportStarted, sourceChecksHeld, exportGeneration>>

CollectBuilds ==
  /\ collecting /\ collecting' = FALSE
  /\ builds' = IF preparing = NoGeneration /\ validating = NoGeneration
                   /\ serial = collectedSerial THEN builds \cap retained
                ELSE builds
  /\ UNCHANGED <<disk, epoch, serial, prepared, candidates, preparing,
       validating, active, activeEpoch, displayed, latest, revision, edits,
       exportBusy, exportStarted, collectedSerial, retained, sourceChecksHeld,
       exportGeneration>>

StartValidation == \E g \in Generations : BeginValidation(g)
Next == SourceWrite \/ WatcherNotification \/ EditDocument \/ StartBuild
        \/ FinishBuild \/ StartValidation \/ FinishValidation \/ ApplyValidation
        \/ RefreshUnchanged \/ ShowActive \/ StartExport \/ FinishExport
        \/ CollectSnapshot \/ CollectBuilds

Spec == Init /\ [][Next]_vars
        /\ WF_vars(WatcherNotification) /\ WF_vars(StartBuild)
        /\ WF_vars(FinishBuild) /\ WF_vars(StartValidation)
        /\ WF_vars(FinishValidation) /\ WF_vars(ApplyValidation)
        /\ WF_vars(RefreshUnchanged) /\ WF_vars(FinishExport)
        /\ WF_vars(CollectBuilds) /\ WF_vars(ShowActive)

TypeOK ==
  /\ disk \in 0..MaxSources /\ epoch \in 0..disk
  /\ serial \in Generations /\ builds \subseteq Generations
  /\ prepared \subseteq ((0..MaxSources) \X (0..MaxSources))
  /\ candidates \in [Generations -> [source : 0..MaxSources,
       epoch : 0..MaxSources, baseline : 0..MaxEdits, phase : Phases]]
  /\ preparing \in Generations \cup {NoGeneration}
  /\ validating \in Generations \cup {NoGeneration}
  /\ active \in Generations /\ displayed \in Generations /\ latest \in Generations
  /\ activeEpoch \in 0..MaxSources /\ revision \in 0..MaxEdits
  /\ edits \in 0..MaxEdits /\ collectedSerial \in Generations
  /\ retained \subseteq Generations
  /\ exportBusy \in BOOLEAN /\ exportStarted \in BOOLEAN
  /\ collecting \in BOOLEAN /\ sourceChecksHeld \in BOOLEAN
  /\ exportGeneration \in Generations \cup {NoGeneration}

NoStaleActivation == sourceChecksHeld
NoLostEdits == revision = edits
ExportRetainsGeneration == exportBusy => exportGeneration \in builds
RetainsOwnedGenerations == Owned \subseteq builds
EventuallyCurrent == <>[]Current
EventuallyDisplayed == <>[](displayed = active)
=============================================================================
