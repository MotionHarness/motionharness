-------------------------- MODULE ProjectReconnect --------------------------
EXTENDS Naturals

\* Browser-side recovery of the registered project entry, shared by Standard
\* and Pro. Mapping: studio/project-recovery.ts, standard/index.ts, and the
\* Pro product adapter in cli/node/composition-studio.tsx.
\* The browser cannot start a stopped native daemon. HostReturn is optional;
\* progress is required only while the service is reachable. A stopped daemon
\* invalidates session URLs but preserves the registered entry and project data.
\* Requests, replies, checking drafts and navigation are separate actions. Page
\* heartbeat availability rearms a bounded retry burst after the host returns.
\* A draft includes unconfirmed marker edits and active marker gestures.
\* Standard also guards active audio gestures; an unchanged marker form is not a draft.
\* A failed/ambiguous edit is never replayed against the replacement session.
\* Time/viewport storage and pixels are outside this model. The parent event
\* loop and network requests eventually settle when the browser is awake.

CONSTANTS InstallRecovery, WakeOnReturn, ReplayWrites, GuardDrafts
ASSUME /\ InstallRecovery \in BOOLEAN
       /\ WakeOnReturn \in BOOLEAN
       /\ ReplayWrites \in BOOLEAN
       /\ GuardDrafts \in BOOLEAN
VARIABLES alive, outageUsed, returned, currentSession, connected, attempts,
          phase, pending, draft, ambiguousEdit, replayed, closed, navigated,
          badNavigation, probe, waitingForHost
vars == <<alive, outageUsed, returned, currentSession, connected, attempts,
          phase, pending, draft, ambiguousEdit, replayed, closed, navigated,
          badNavigation, probe, waitingForHost>>

Init ==
    /\ alive = TRUE /\ outageUsed = FALSE /\ returned = FALSE
    /\ currentSession = TRUE /\ connected = TRUE /\ attempts = 0
    /\ phase = "idle" /\ pending = FALSE /\ draft = FALSE
    /\ ambiguousEdit = FALSE /\ replayed = FALSE
    /\ closed = FALSE /\ navigated = FALSE /\ badNavigation = FALSE
    /\ probe = "idle" /\ waitingForHost = FALSE

HostStops ==
    /\ ~closed /\ ~outageUsed
    /\ alive' = FALSE /\ outageUsed' = TRUE /\ currentSession' = FALSE
    /\ connected' = FALSE
    /\ UNCHANGED <<returned, attempts, phase, pending, draft, ambiguousEdit,
                   replayed, closed, navigated, badNavigation, probe, waitingForHost>>

HostReturn ==
    /\ ~alive /\ ~closed
    /\ alive' = TRUE /\ returned' = TRUE
    /\ UNCHANGED <<outageUsed, currentSession, connected, attempts, phase, pending, draft,
                   ambiguousEdit, replayed, closed, navigated, badNavigation, probe, waitingForHost>>

\* Returning is not atomic with discovery. A short outage may fit entirely
\* between heartbeats; an earlier positive reply may arrive after a stop.
Heartbeat ==
    /\ ~closed /\ probe = "idle"
    /\ probe' = IF alive THEN "up" ELSE "down"
    /\ UNCHANGED <<alive, outageUsed, returned, currentSession, connected, attempts,
                   phase, pending, draft, ambiguousEdit, replayed, closed, navigated,
                   badNavigation, waitingForHost>>

HeartbeatReply ==
    /\ probe # "idle"
    /\ probe' = "idle"
    /\ attempts' = IF ~closed /\ WakeOnReturn /\ probe = "up" /\ waitingForHost
                    THEN 0 ELSE attempts
    /\ UNCHANGED <<alive, outageUsed, returned, currentSession, connected,
                   phase, pending, draft, ambiguousEdit, replayed, closed, navigated,
                   badNavigation, waitingForHost>>

Start ==
    /\ InstallRecovery /\ ~closed /\ ~connected /\ ~pending
    /\ phase # "attention" /\ attempts < 3
    /\ attempts' = attempts + 1 /\ pending' = TRUE /\ phase' = "opening"
    /\ UNCHANGED <<alive, outageUsed, returned, currentSession, connected, draft,
                   ambiguousEdit, replayed, closed, navigated, badNavigation, probe, waitingForHost>>

Reply ==
    /\ pending /\ phase = "opening"
    /\ phase' = IF closed THEN "closed" ELSE IF alive THEN "checking" ELSE "idle"
    /\ pending' = (~closed /\ alive)
    /\ waitingForHost' = IF closed THEN waitingForHost ELSE ~alive
    /\ UNCHANGED <<alive, outageUsed, returned, currentSession, connected, attempts,
                   draft, ambiguousEdit, replayed, closed, navigated, badNavigation, probe>>

\* The guard rechecks local input after pending writes settle; never replays them.
Navigate ==
    /\ ~closed /\ pending /\ phase = "checking"
    /\ LET accept == ~GuardDrafts \/ (~draft /\ ~ambiguousEdit)
       IN /\ phase' = IF accept THEN "idle" ELSE "attention"
          /\ currentSession' = IF accept THEN TRUE ELSE currentSession
          /\ connected' = IF accept THEN alive ELSE connected
          /\ navigated' = (navigated \/ accept)
          /\ badNavigation' = (badNavigation \/ (accept /\ (closed \/ draft \/ ambiguousEdit)))
    /\ pending' = FALSE
    /\ replayed' = (replayed \/ (ReplayWrites /\ ambiguousEdit))
    /\ UNCHANGED <<alive, outageUsed, returned, attempts, draft, ambiguousEdit, closed, probe, waitingForHost>>

Edit ==
    /\ ~closed /\ ~draft /\ draft' = TRUE
    /\ UNCHANGED <<alive, outageUsed, returned, currentSession, connected, attempts,
                   phase, pending, ambiguousEdit, replayed, closed, navigated, badNavigation, probe, waitingForHost>>

LostEditReply ==
    /\ ~closed /\ ~alive /\ ~ambiguousEdit /\ ambiguousEdit' = TRUE
    /\ UNCHANGED <<alive, outageUsed, returned, currentSession, connected, attempts,
                   phase, pending, draft, replayed, closed, navigated, badNavigation, probe, waitingForHost>>

Close ==
    /\ ~closed /\ closed' = TRUE /\ connected' = FALSE
    /\ phase' = "closed" /\ pending' = FALSE
    /\ UNCHANGED <<alive, outageUsed, returned, currentSession, attempts, draft,
                   ambiguousEdit, replayed, navigated, badNavigation, probe, waitingForHost>>

Next == HostStops \/ HostReturn \/ Heartbeat \/ HeartbeatReply \/ Start \/ Reply \/ Navigate \/ Edit \/ LostEditReply \/ Close
Spec == Init /\ [][Next]_vars /\ WF_vars(Start) /\ WF_vars(Reply) /\ WF_vars(Navigate)
        /\ WF_vars(Heartbeat) /\ WF_vars(HeartbeatReply)

TypeOK ==
    /\ alive \in BOOLEAN /\ outageUsed \in BOOLEAN /\ returned \in BOOLEAN
    /\ currentSession \in BOOLEAN /\ connected \in BOOLEAN /\ attempts \in 0..3
    /\ phase \in {"idle", "opening", "checking", "attention", "closed"}
    /\ pending \in BOOLEAN /\ draft \in BOOLEAN /\ ambiguousEdit \in BOOLEAN
    /\ replayed \in BOOLEAN /\ closed \in BOOLEAN /\ navigated \in BOOLEAN
    /\ badNavigation \in BOOLEAN
    /\ probe \in {"idle", "up", "down"} /\ waitingForHost \in BOOLEAN
NoAutomaticReplay == ~replayed
NoUnsafeNavigation == ~badNavigation
ConnectedToCurrentSession == connected => (alive /\ currentSession /\ ~closed)
ReturnedHostSettles == (returned /\ alive /\ ~closed) ~>
                      (connected \/ phase = "attention" \/ closed)

=============================================================================
