-------------------------- MODULE BackgroundExport --------------------------
EXTENDS Naturals, FiniteSets

\* Background export snapshot/retention protocol introduced by the editable
\* export change. This checks current behavior, not the old editing lock.
\* Admission maps to session/export.rs: expected-version check, clone and
\* Exports::begin run while holding Session::mutation. Edits, restore commits
\* and collection also hold that mutex. Worker mounting and frame completion
\* are separate actions and can interleave with all later editing.
\*
\* Snapshot generation identifies copied build output, whose module/assets are
\* immutable; revision and asset abstract document values and content-addressed
\* originals. Standard's copied assets are protected by generation retention;
\* Pro's originals also need retained_assets() in Checkpoints::collect.
\* Standard parameter-only commits may share a generation. Audio is resolved
\* from each frozen document, not from the compiled module's old parameters;
\* StandardAudioUpdate checks that adapter separately.
\* A restore allocates a fresh build generation and can reuse an old asset.
\* Its durable preparation/receipts are covered separately by RecoveryJournal.
\* Existing history/undo/client pins can retain more than this model retains;
\* omitting those extra pins makes the export retention check conservative.
\*
\* GC capture and sweep are separate steps under mutation ownership. Worker
\* shutdown may occur between them, but a new export cannot be admitted there.
\* Building candidates outside mutation, lease expiry, disk I/O failure and
\* arbitrary external writes into built/content-addressed files are excluded.
\* Admission abstracts current_runtime/verified_document_stamp succeeding;
\* it does not prove isolation from an external write after the last hash read.
\* The two capture workers keep independent bindings, and frames encode in
\* order. Capture/cleanup eventually returns or the supervisor terminates the
\* worker; MaxChanges bounds edits and one collection bounds the environment.
\*
\* The three false constants are hypothetical broken controls. They are NOT
\* findings against the current implementation, which enables all protections.
CONSTANTS MaxChanges, FrameCount, Workers,
          FreezeDocument, KeepExportBuild, KeepExportAsset
ASSUME /\ MaxChanges \in 1..2 /\ FrameCount \in 1..3 /\ Workers # {}
       /\ FreezeDocument \in BOOLEAN /\ KeepExportBuild \in BOOLEAN
       /\ KeepExportAsset \in BOOLEAN

Versions == [generation: 0..MaxChanges, revision: 0..MaxChanges, asset: 0..MaxChanges]
InitialVersion == [generation |-> 0, revision |-> 0, asset |-> 0]
Frames == 1..FrameCount
OwnedPhases == {"running", "cancelling", "cleaning"}
WorkerStates == {"absent", "ready", "busy", "stopped"}

VARIABLES active, changes, builds, assets, owner, request, expected, candidate,
          snapshot, admitted, phase, workers, binding, assigned, issued,
          captured, output, encoded, collected, keepBuilds, keepAssets,
          badAdmission
vars == <<active, changes, builds, assets, owner, request, expected, candidate,
          snapshot, admitted, phase, workers, binding, assigned, issued,
          captured, output, encoded, collected, keepBuilds, keepAssets,
          badAdmission>>

Init ==
    /\ active = InitialVersion /\ changes = 0
    /\ builds = {0} /\ assets = {0} /\ owner = "none"
    /\ request = "idle" /\ expected = InitialVersion /\ candidate = InitialVersion
    /\ snapshot = InitialVersion /\ admitted = InitialVersion /\ phase = "absent"
    /\ workers = [w \in Workers |-> "absent"]
    /\ binding = [w \in Workers |-> InitialVersion]
    /\ assigned = [w \in Workers |-> 0] /\ issued = 0
    /\ captured = {} /\ output = [f \in Frames |-> InitialVersion] /\ encoded = 0
    /\ collected = FALSE /\ keepBuilds = {} /\ keepAssets = {}
    /\ badAdmission = FALSE

Submit ==
    /\ request = "idle" /\ request' = "waiting" /\ expected' = active
    /\ UNCHANGED <<active, changes, builds, assets, owner, candidate, snapshot,
                   admitted, phase, workers, binding, assigned, issued, captured,
                   output, encoded, collected, keepBuilds, keepAssets, badAdmission>>

AcquireAdmission ==
    /\ request = "waiting" /\ owner = "none"
    /\ owner' = "admission" /\ request' = "checking" /\ candidate' = active
    /\ UNCHANGED <<active, changes, builds, assets, expected, snapshot, admitted,
                   phase, workers, binding, assigned, issued, captured, output,
                   encoded, collected, keepBuilds, keepAssets, badAdmission>>

Admit ==
    /\ request = "checking" /\ owner = "admission"
    /\ LET valid == candidate = expected
       IN /\ request' = IF valid THEN "accepted" ELSE "rejected"
          /\ phase' = IF valid THEN "running" ELSE "absent"
          /\ snapshot' = IF valid THEN candidate ELSE snapshot
          /\ admitted' = IF valid THEN candidate ELSE admitted
          /\ badAdmission' = (badAdmission \/ (valid /\ candidate # active))
    /\ owner' = "none"
    /\ UNCHANGED <<active, changes, builds, assets, expected, candidate, workers,
                   binding, assigned, issued, captured, output, encoded,
                   collected, keepBuilds, keepAssets>>

\* Abstracts parameter edits, replacing an original, source activation and
\* checkpoint restore. Every publication is atomic under mutation ownership.
Edit(kind) ==
    /\ owner = "none" /\ changes < MaxChanges
    /\ LET g == IF kind \in {"build", "restore"} THEN active.generation + 1 ELSE active.generation
           r == IF kind = "build" THEN active.revision ELSE active.revision + 1
           a == IF kind = "restore" THEN 0
                ELSE IF kind \in {"asset", "build"} THEN changes + 1 ELSE active.asset
       IN /\ active' = [generation |-> g, revision |-> r, asset |-> a]
          /\ builds' = builds \cup {g} /\ assets' = assets \cup {a}
    /\ changes' = changes + 1
    /\ UNCHANGED <<owner, request, expected, candidate, snapshot, admitted, phase,
                   workers, binding, assigned, issued, captured, output, encoded,
                   collected, keepBuilds, keepAssets, badAdmission>>

Mount(w) ==
    /\ phase = "running" /\ workers[w] = "absent"
    /\ workers' = [workers EXCEPT ![w] = "ready"]
    /\ binding' = [binding EXCEPT ![w] =
         [generation |-> snapshot.generation,
          revision |-> IF FreezeDocument THEN snapshot.revision ELSE active.revision,
          asset |-> IF FreezeDocument THEN snapshot.asset ELSE active.asset]]
    /\ UNCHANGED <<active, changes, builds, assets, owner, request, expected,
                   candidate, snapshot, admitted, phase, assigned, issued,
                   captured, output, encoded, collected, keepBuilds, keepAssets,
                   badAdmission>>

Issue(w) ==
    /\ phase = "running" /\ workers[w] = "ready" /\ issued < FrameCount
    /\ workers' = [workers EXCEPT ![w] = "busy"]
    /\ assigned' = [assigned EXCEPT ![w] = issued + 1] /\ issued' = issued + 1
    /\ UNCHANGED <<active, changes, builds, assets, owner, request, expected,
                   candidate, snapshot, admitted, phase, binding, captured,
                   output, encoded, collected, keepBuilds, keepAssets, badAdmission>>

Complete(w) ==
    /\ workers[w] = "busy" /\ phase \in {"running", "cancelling"}
    /\ workers' = [workers EXCEPT ![w] = "ready"]
    /\ captured' = captured \cup {assigned[w]}
    /\ output' = [output EXCEPT ![assigned[w]] = binding[w]]
    /\ assigned' = [assigned EXCEPT ![w] = 0]
    /\ UNCHANGED <<active, changes, builds, assets, owner, request, expected,
                   candidate, snapshot, admitted, phase, binding, issued,
                   encoded, collected, keepBuilds, keepAssets, badAdmission>>

Encode ==
    /\ phase = "running" /\ encoded + 1 \in captured
    /\ encoded' = encoded + 1
    /\ UNCHANGED <<active, changes, builds, assets, owner, request, expected,
                   candidate, snapshot, admitted, phase, workers, binding,
                   assigned, issued, captured, output, collected, keepBuilds,
                   keepAssets, badAdmission>>

Cancel ==
    /\ phase = "running" /\ phase' = "cancelling"
    /\ UNCHANGED <<active, changes, builds, assets, owner, request, expected,
                   candidate, snapshot, admitted, workers, binding, assigned,
                   issued, captured, output, encoded, collected, keepBuilds,
                   keepAssets, badAdmission>>

BeginCleanup ==
    /\ (phase = "running" /\ encoded = FrameCount) \/ phase = "cancelling"
    /\ phase' = "cleaning"
    /\ UNCHANGED <<active, changes, builds, assets, owner, request, expected,
                   candidate, snapshot, admitted, workers, binding, assigned,
                   issued, captured, output, encoded, collected, keepBuilds,
                   keepAssets, badAdmission>>

\* This is confirmed worker/process exit, not sending a cancellation request.
StopWorker(w) ==
    /\ phase = "cleaning" /\ workers[w] \in {"ready", "busy"}
    /\ workers' = [workers EXCEPT ![w] = "stopped"]
    /\ assigned' = [assigned EXCEPT ![w] = 0]
    /\ UNCHANGED <<active, changes, builds, assets, owner, request, expected,
                   candidate, snapshot, admitted, phase, binding, issued,
                   captured, output, encoded, collected, keepBuilds, keepAssets,
                   badAdmission>>

Finish ==
    /\ phase = "cleaning"
    /\ \A w \in Workers : workers[w] \in {"absent", "stopped"}
    /\ phase' = "done"
    /\ UNCHANGED <<active, changes, builds, assets, owner, request, expected,
                   candidate, snapshot, admitted, workers, binding, assigned,
                   issued, captured, output, encoded, collected, keepBuilds,
                   keepAssets, badAdmission>>

CollectSnapshot ==
    /\ owner = "none" /\ ~collected
    /\ owner' = "collection" /\ collected' = TRUE
    /\ keepBuilds' = {active.generation} \cup
         (IF phase \in OwnedPhases /\ KeepExportBuild THEN {snapshot.generation} ELSE {})
    /\ keepAssets' = {active.asset} \cup
         (IF phase \in OwnedPhases /\ KeepExportAsset THEN {snapshot.asset} ELSE {})
    /\ UNCHANGED <<active, changes, builds, assets, request, expected, candidate,
                   snapshot, admitted, phase, workers, binding, assigned, issued,
                   captured, output, encoded, badAdmission>>

CollectSweep ==
    /\ owner = "collection"
    /\ builds' = builds \cap keepBuilds /\ assets' = assets \cap keepAssets
    /\ owner' = "none"
    /\ UNCHANGED <<active, changes, request, expected, candidate, snapshot,
                   admitted, phase, workers, binding, assigned, issued, captured,
                   output, encoded, collected, keepBuilds, keepAssets, badAdmission>>

WorkerProgress(w) == Mount(w) \/ Issue(w) \/ Complete(w) \/ StopWorker(w)
Next == Submit \/ AcquireAdmission \/ Admit
        \/ (\E kind \in {"data", "asset", "build", "restore"} : Edit(kind))
        \/ (\E w \in Workers : WorkerProgress(w))
        \/ Encode \/ Cancel \/ BeginCleanup \/ Finish \/ CollectSnapshot \/ CollectSweep
Spec == Init /\ [][Next]_vars
        /\ WF_vars(AcquireAdmission) /\ WF_vars(Admit)
        /\ WF_vars(CollectSweep) /\ WF_vars(Encode)
        /\ WF_vars(BeginCleanup) /\ WF_vars(Finish)
        /\ (\A w \in Workers : WF_vars(WorkerProgress(w)))

TypeOK ==
    /\ active \in Versions /\ changes \in 0..MaxChanges
    /\ builds \subseteq 0..MaxChanges /\ assets \subseteq 0..MaxChanges
    /\ owner \in {"none", "admission", "collection"}
    /\ request \in {"idle", "waiting", "checking", "accepted", "rejected"}
    /\ expected \in Versions /\ candidate \in Versions
    /\ snapshot \in Versions /\ admitted \in Versions
    /\ phase \in {"absent", "running", "cancelling", "cleaning", "done"}
    /\ workers \in [Workers -> WorkerStates] /\ binding \in [Workers -> Versions]
    /\ assigned \in [Workers -> 0..FrameCount] /\ issued \in 0..FrameCount
    /\ captured \subseteq Frames /\ output \in [Frames -> Versions]
    /\ encoded \in 0..FrameCount /\ collected \in BOOLEAN
    /\ keepBuilds \subseteq 0..MaxChanges /\ keepAssets \subseteq 0..MaxChanges
    /\ badAdmission \in BOOLEAN

AdmissionMatchesVersion == ~badAdmission
SnapshotImmutable == request = "accepted" => snapshot = admitted
FramesFromSnapshot == \A f \in captured : output[f] = admitted
ExportBuildRetained == phase \in OwnedPhases => snapshot.generation \in builds
ExportAssetRetained == phase \in OwnedPhases => snapshot.asset \in assets
CurrentResourcesRetained == active.generation \in builds /\ active.asset \in assets
NoWorkerAfterRelease == phase = "done" =>
    \A w \in Workers : workers[w] \in {"absent", "stopped"}
RequestSettles == (request = "waiting") ~> (request \in {"accepted", "rejected"})
ExportSettles == (phase \in OwnedPhases) ~> (phase = "done")
=============================================================================
