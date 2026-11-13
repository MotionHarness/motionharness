----------------------------- MODULE StudioControl -----------------------------
EXTENDS Naturals, FiniteSets, TLC

\* Studio control admission and completion: host/session.rs, host/studio.rs,
\* studio/project-session.ts and frame-commit.ts. Preparation itself and frame
\* scheduling remain covered separately by BuildActivation/PreviewScheduler.
\* A control waits for source preparation and the addressed view before it is
\* admitted. Its build identity is then fixed. Changes may still race execution
\* or a delayed acknowledgement; those must fail rather than confirm old work.
\* Explicit build/generation/document preconditions are checked before pinning
\* that identity; a mismatching request terminates without admission. The native
\* seek-frame-commit regression covers that boundary, including generation.
\* host/studio.rs WorkVersion shares field mapping across these checks; admission
\* and acknowledgement remain distinct checks at the modeled transition points.
\* Delivery/ack retries reuse the command ID and the browser completion ledger.
\* Source changes and controls are bounded; internal preparation/view work and
\* the control deadline eventually run. A browser may never render/ack: timeout
\* is a valid terminal outcome, not a guarantee of successful playback.
\* This model covers source-dependent controls (seek/play), not pause:
\* cancellation may stop the addressed view while new source is invalid.
\* Pause still checks explicit preconditions and requires a stopped receipt.
\* Deliver/Confirm run independently of a pending application-state read:
\* project-session.ts has a separate state refresh promise and heartbeat pump.
\* A suspended browser can still time out; this is not an assumption that hidden
\* pages always execute timers. The held-state-read regression connects this
\* scheduling assumption to the transport implementation without changing the
\* admitted version, execution ledger, or acknowledgement guards modeled here.

CONSTANTS MaxControls, MaxGeneration, Mutation
ASSUME /\ MaxControls \in 1..2 /\ MaxGeneration \in 1..2
       /\ Mutation \in {"none", "skip-ack-guard", "replay-command"}
Controls == 1..MaxControls
Generations == 1..MaxGeneration
Phases == {"idle", "preparing", "queued", "received", "executed", "ack", "done"}
VARIABLES source, active, view, issued, phase, target, frame, executed,
          ackLost, succeeded, failed, badAck, badReplay
vars == <<source, active, view, issued, phase, target, frame, executed,
          ackLost, succeeded, failed, badAck, badReplay>>

Init == /\ source = 1 /\ active = 1 /\ view = 1 /\ issued = 0
        /\ phase = "idle" /\ target = 0 /\ frame = 0
        /\ executed = {} /\ ackLost = {} /\ succeeded = {} /\ failed = {}
        /\ badAck = FALSE /\ badReplay = FALSE
SourceWrite == /\ source < MaxGeneration /\ source' = source + 1
               /\ UNCHANGED <<active, view, issued, phase, target, frame,
                     executed, ackLost, succeeded, failed, badAck, badReplay>>
Prepare == /\ active # source /\ active' = source
           /\ UNCHANGED <<source, view, issued, phase, target, frame,
                 executed, ackLost, succeeded, failed, badAck, badReplay>>
Show == /\ view # active /\ view' = active
        /\ UNCHANGED <<source, active, issued, phase, target, frame,
              executed, ackLost, succeeded, failed, badAck, badReplay>>
Request == /\ phase \in {"idle", "done"} /\ issued < MaxControls
           /\ issued' = issued + 1 /\ phase' = "preparing"
           /\ target' = 0 /\ frame' = 0
           /\ UNCHANGED <<source, active, view, executed, ackLost,
                 succeeded, failed, badAck, badReplay>>
Admit == /\ phase = "preparing" /\ source = active /\ view = active
         /\ phase' = "queued" /\ target' = active
         /\ UNCHANGED <<source, active, view, issued, frame, executed,
               ackLost, succeeded, failed, badAck, badReplay>>
Deliver == /\ phase = "queued"
           /\ phase' = IF issued \in executed /\ Mutation # "replay-command"
                        THEN "ack" ELSE "received"
           /\ UNCHANGED <<source, active, view, issued, target, frame, executed,
                 ackLost, succeeded, failed, badAck, badReplay>>
Execute == /\ phase = "received"
           /\ source = target /\ active = target /\ view = target
           /\ badReplay' = (badReplay \/ issued \in executed)
           /\ executed' = executed \cup {issued} /\ phase' = "executed"
           /\ UNCHANGED <<source, active, view, issued, target, frame,
                 ackLost, succeeded, failed, badAck>>
Present == /\ phase = "executed"
           /\ frame' = target /\ phase' = "ack"
           /\ UNCHANGED <<source, active, view, issued, target, executed,
                 ackLost, succeeded, failed, badAck, badReplay>>
LoseAck == /\ phase = "ack" /\ issued \notin ackLost
           /\ ackLost' = ackLost \cup {issued} /\ phase' = "queued"
           /\ UNCHANGED <<source, active, view, issued, target, frame,
                 executed, succeeded, failed, badAck, badReplay>>
Confirm == /\ phase = "ack"
           /\ LET current == source = target /\ active = target /\ view = target
                             /\ frame = target
                  accepted == current \/ Mutation = "skip-ack-guard"
              IN /\ succeeded' = IF accepted THEN succeeded \cup {issued} ELSE succeeded
                 /\ failed' = IF accepted THEN failed ELSE failed \cup {issued}
                 /\ badAck' = (badAck \/ (accepted /\ ~current))
           /\ phase' = "done"
           /\ UNCHANGED <<source, active, view, issued, target, frame,
                 executed, ackLost, badReplay>>
Timeout == /\ phase \notin {"idle", "done"}
           /\ failed' = failed \cup {issued} /\ phase' = "done"
           /\ UNCHANGED <<source, active, view, issued, target, frame, executed,
                 ackLost, succeeded, badAck, badReplay>>
Next == SourceWrite \/ Prepare \/ Show \/ Request \/ Admit \/ Deliver \/ Execute
        \/ Present \/ LoseAck \/ Confirm \/ Timeout
Spec == Init /\ [][Next]_vars /\ WF_vars(Prepare) /\ WF_vars(Show)
        /\ WF_vars(Admit) /\ WF_vars(Deliver) /\ WF_vars(Execute)
        /\ WF_vars(Present) /\ WF_vars(Confirm) /\ WF_vars(Timeout)
TypeOK == /\ source \in Generations /\ active \in Generations /\ view \in Generations
          /\ issued \in 0..MaxControls /\ phase \in Phases
          /\ target \in Generations \cup {0} /\ frame \in Generations \cup {0}
          /\ executed \subseteq Controls /\ ackLost \subseteq Controls
          /\ succeeded \subseteq Controls /\ failed \subseteq Controls
          /\ badAck \in BOOLEAN /\ badReplay \in BOOLEAN
NoStaleSuccess == ~badAck
NoReplay == ~badReplay
SingleOutcome == succeeded \cap failed = {}
EventuallySettled == \A c \in Controls : (issued = c) ~> (c \in succeeded \cup failed)
=============================================================================
