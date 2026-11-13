--------------------------- MODULE PreviewRecovery ---------------------------
EXTENDS Naturals, FiniteSets

\* Standard preview recovery, complementary to PreviewScheduler's frame drain.
\* Mapping: core/standard/preview-client.ts (ready, deadlines, failure sealing)
\* and studio/standard/index.ts (replacement, retry budget, playback intent).
\* studio/standard/workspace.tsx drives audio/RAF from the actual controller,
\* separately from the cancellable playback intent displayed by the transport.
\* A request abstracts an explicit seek/play or build/display change. Continuous
\* playback targets do not replenish the retry budget. Each request permits one
\* automatic replacement; another explicit request can retry a failed host.
\* Failure and replacement are separate actions. A reply can already be queued
\* when a deadline fires. A replacement releases the old host before a current frame arrives.
\* Parent scheduling/deadlines eventually run while the page is awake. The child
\* may stay unresponsive forever; no fairness requires it to recover or succeed.
\* Host IDs are monotone, with two hosts per bounded request. Close and user
\* actions are optional. No GPU, audio-device, daemon-restart or wall-clock claim.
\* Project connectivity is handled by ProjectReconnect. While disconnected,
\* Studio defers renderer retries; this model assumes a reachable project host.
\* History locking is checked by PreviewScheduler; here recovery is unlocked.

CONSTANTS MaxRequests, AutoRecover, RejectFailedReceipts, ClearCancelledResume, ReleaseBeforeRebuild
ASSUME /\ MaxRequests \in Nat \ {0}
       /\ AutoRecover \in BOOLEAN
       /\ RejectFailedReceipts \in BOOLEAN
       /\ ClearCancelledResume \in BOOLEAN
       /\ ReleaseBeforeRebuild \in BOOLEAN

Hosts == 1..(2 * MaxRequests)
Requests == 1..MaxRequests
VARIABLES request, active, visible, retired, broken, replies, phase, attempts,
          displayed, terminal, closed, wantPlay, playing, resume, badReceipt
vars == <<request, active, visible, retired, broken, replies, phase, attempts,
          displayed, terminal, closed, wantPlay, playing, resume, badReceipt>>

Init ==
    /\ request = 1 /\ active = 1 /\ visible = 0
    /\ retired = {} /\ broken = {}
    /\ replies = [h \in Hosts |-> 0]
    /\ phase = "initializing" /\ attempts = 0 /\ displayed = 0
    /\ terminal = FALSE /\ closed = FALSE
    /\ wantPlay = TRUE /\ playing = TRUE /\ resume = FALSE
    /\ badReceipt = FALSE

Ready ==
    /\ ~closed /\ phase = "initializing" /\ active \notin broken
    /\ phase' = "waiting"
    /\ UNCHANGED <<request, active, visible, retired, broken, replies, attempts,
                   displayed, terminal, closed, wantPlay, playing, resume, badReceipt>>

Produce ==
    /\ ~closed /\ phase = "waiting" /\ active \notin broken
    /\ replies[active] = 0
    /\ replies' = [replies EXCEPT ![active] = request]
    /\ UNCHANGED <<request, active, visible, retired, broken, phase, attempts,
                   displayed, terminal, closed, wantPlay, playing, resume, badReceipt>>

\* Another playback tick, including the first target after an idle interval.
\* Successful frames never replenish the explicit request's retry budget.
FrameTarget ==
    /\ ~closed /\ phase = "displayed"
    /\ phase' = "waiting"
    /\ UNCHANGED <<request, active, visible, retired, broken, replies, attempts,
                   displayed, terminal, closed, wantPlay, playing, resume, badReceipt>>

\* Sleeping/discarded child or a failed scene; detection is not instantaneous.
Break ==
    /\ ~closed /\ active \notin broken /\ phase # "failed"
    /\ broken' = broken \cup {active}
    /\ UNCHANGED <<request, active, visible, retired, replies, phase, attempts,
                   displayed, terminal, closed, wantPlay, playing, resume, badReceipt>>

\* A ready/preparation deadline can also win a race with a queued valid reply.
Failure ==
    /\ ~closed /\ phase \in {"initializing", "waiting"}
    /\ phase' = "failed" /\ broken' = broken \cup {active}
    /\ terminal' = (attempts = 1 \/ ~AutoRecover)
    /\ resume' = ((playing \/ resume) /\ attempts = 0 /\ AutoRecover)
    /\ playing' = FALSE
    /\ UNCHANGED <<request, active, visible, retired, replies, attempts,
                   displayed, closed, wantPlay, badReceipt>>

Recover ==
    /\ ~closed /\ phase = "failed" /\ attempts = 0 /\ AutoRecover
    /\ active < 2 * MaxRequests
    /\ retired' = IF ReleaseBeforeRebuild THEN retired \cup {active} \cup ({visible} \ {0})
                  ELSE IF active = visible THEN retired ELSE retired \cup {active}
    /\ visible' = IF ReleaseBeforeRebuild THEN 0 ELSE visible
    /\ active' = active + 1 /\ attempts' = 1 /\ phase' = "initializing"
    /\ terminal' = FALSE
    /\ UNCHANGED <<request, broken, replies, displayed, closed,
                   wantPlay, playing, resume, badReceipt>>

Receive(h) ==
    /\ replies[h] # 0
    /\ LET accept == ~closed /\ h = active /\ replies[h] = request
                     /\ (~RejectFailedReceipts \/ phase # "failed")
       IN /\ visible' = IF accept THEN h ELSE visible
          /\ displayed' = IF accept THEN request ELSE displayed
          /\ retired' = IF accept /\ visible # 0 /\ visible # h
                        THEN retired \cup {visible} ELSE retired
          /\ phase' = IF accept THEN "displayed" ELSE phase
          /\ terminal' = IF accept THEN FALSE ELSE terminal
          /\ playing' = IF accept /\ resume THEN TRUE ELSE playing
          /\ resume' = IF accept THEN FALSE ELSE resume
          /\ badReceipt' = (badReceipt \/ (accept /\ phase = "failed"))
    /\ replies' = [replies EXCEPT ![h] = 0]
    /\ UNCHANGED <<request, active, broken, attempts, closed, wantPlay>>

\* A new explicit seek/play supersedes recovery; routine clock ticks do not.
UserRequest ==
    /\ ~closed /\ request < MaxRequests
    /\ \E play \in BOOLEAN:
          /\ wantPlay' = play /\ playing' = play
    /\ request' = request + 1 /\ attempts' = 0 /\ resume' = FALSE
    /\ terminal' = FALSE
    /\ active' = IF phase = "failed" THEN active + 1 ELSE active
    /\ retired' = IF phase = "failed" /\ ReleaseBeforeRebuild
                  THEN retired \cup {active} \cup ({visible} \ {0})
                  ELSE IF phase = "failed" /\ active # visible THEN retired \cup {active} ELSE retired
    /\ visible' = IF phase = "failed" /\ ReleaseBeforeRebuild THEN 0 ELSE visible
    /\ phase' = IF phase \in {"initializing", "failed"}
                THEN "initializing" ELSE "waiting"
    /\ UNCHANGED <<broken, replies, displayed, closed, badReceipt>>

Pause ==
    /\ ~closed /\ (wantPlay \/ playing \/ resume)
    /\ wantPlay' = FALSE /\ playing' = FALSE
    /\ resume' = IF ClearCancelledResume THEN FALSE ELSE resume
    /\ UNCHANGED <<request, active, visible, retired, broken, replies, phase,
                   attempts, displayed, terminal, closed, badReceipt>>

Close ==
    /\ ~closed /\ closed' = TRUE /\ phase' = "closed"
    /\ visible' = 0 /\ retired' = 1..active
    /\ wantPlay' = FALSE /\ playing' = FALSE /\ resume' = FALSE
    /\ UNCHANGED <<request, active, broken, replies, attempts, displayed,
                   terminal, badReceipt>>

Next == Ready \/ Produce \/ FrameTarget \/ Break \/ Failure \/ Recover \/ UserRequest \/ Pause
        \/ Close \/ \E h \in Hosts: Receive(h)
Spec == Init /\ [][Next]_vars /\ WF_vars(Failure) /\ WF_vars(Recover)
        /\ \A h \in Hosts: WF_vars(Receive(h))

TypeOK ==
    /\ request \in Requests /\ active \in Hosts /\ visible \in Hosts \cup {0}
    /\ retired \subseteq 1..active /\ broken \subseteq Hosts
    /\ replies \in [Hosts -> Requests \cup {0}]
    /\ phase \in {"initializing", "waiting", "displayed", "failed", "closed"}
    /\ attempts \in 0..1 /\ displayed \in Requests \cup {0}
    /\ terminal \in BOOLEAN /\ closed \in BOOLEAN /\ wantPlay \in BOOLEAN
    /\ playing \in BOOLEAN /\ resume \in BOOLEAN /\ badReceipt \in BOOLEAN
NoFailedReceipt == ~badReceipt
NoPlaybackResurrection == playing => wantPlay
BoundedHosts == Cardinality((1..active) \ retired) <= 1
VisibleHostIsLive == visible = 0 \/ visible \notin retired
ReleasedBeforeRebuild == phase = "initializing" => visible = 0
ClosedCannotResume == closed => (~playing /\ ~resume /\ visible = 0)
FailedHostReplaced == \A h \in Hosts, r \in Requests:
    (active = h /\ request = r /\ phase = "failed" /\ attempts = 0 /\ ~closed)
    ~> (active # h \/ request # r \/ closed)
CurrentRequestSettles == \A r \in Requests:
    (request = r /\ ~closed) ~> (displayed = r \/ terminal \/ request # r \/ closed)

=============================================================================
