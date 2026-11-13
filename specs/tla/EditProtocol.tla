----------------------------- MODULE EditProtocol -----------------------------
EXTENDS Naturals, FiniteSets

\* Two bounded scenarios share the same host/client version vocabulary:
\* - writes: two queued Studio edits and one independently inspected Agent edit;
\* - reads: two concurrent refreshes with separate capture, delivery and failure.
\* Mapping: transport.ts createStudioCommands/createOperationTransport;
\* project-session.ts request/accept/refresh; host/session.rs mutation/revision CAS.
\*
\* Version is <<build generation, document revision>>. A single build change
\* stands for schema invalidation. sourceRevision/history.revision remain fixed
\* in this model; real accept() also orders those ranks before request serial.
\* Same-version diagnostics are modeled independently. Host compare-and-commit
\* is atomic under its mutation mutex; durable storage is RecoveryJournal's job.
\* Local edits capture version zero together. Implicit queued edits can advance
\* only along their own acknowledged predecessor; explicit gestures keep zero.
\* An Agent inspection may observe a later host version before submitting.
\* A response can be lost after commit, which settles the caller with an error;
\* timeout is not evidence that the host did not commit and causes no replay.
\*
\* Fairness assumes submitted operations eventually return or time out, and
\* local queue continuations run. It assumes neither successful writes nor
\* successful delivery. View heartbeat ownership is outside these refreshes.
\* Current refresh() does not fence late failure notifications. The reads
\* configuration uses "stale-read-error" and checks snapshot ordering, not
\* NoStaleDisconnect. That known transient-status issue is outside the current
\* serious-fix scope; no claim is made that all modeled properties hold today.

CONSTANTS Scenario, ExplicitQueued, Mutation
ASSUME /\ Scenario \in {"writes", "reads"}
       /\ ExplicitQueued \in BOOLEAN
       /\ Mutation \in {"none", "skip-cas", "blind-rebase", "replay-write",
                          "accept-stale", "stale-read-error"}

Ops == {"first", "queued", "agent"}
ReadIds == 1..2
Versions == (0..1) \X (0..4)
Zero == <<0, 0>>
Version(h) == <<h.build, h.revision>>
Before(a, b) == a[1] < b[1] \/ (a[1] = b[1] /\ a[2] < b[2])
Max(a, b) == IF a > b THEN a ELSE b

VARIABLES host, client, writes, reads, casPreserved, rebasesAuthorized,
          snapshotOrderPreserved, connectionOrderPreserved
vars == <<host, client, writes, reads, casPreserved, rebasesAuthorized,
          snapshotOrderPreserved, connectionOrderPreserved>>

Init ==
    /\ host = [build |-> 0, revision |-> 0, diagnostic |-> 0]
    /\ client = [version |-> Zero, diagnostic |-> 0, serial |-> 0, connected |-> TRUE]
    /\ writes = [phase |-> [op \in Ops |-> "queued"],
                  expected |-> [op \in Ops |-> Zero],
                  reply |-> [op \in Ops |-> Zero],
                  accepted |-> [op \in Ops |-> FALSE],
                  submissions |-> [op \in Ops |-> 0], advance |-> Zero]
    /\ reads = [i \in ReadIds |-> [phase |-> "idle", version |-> Zero, diagnostic |-> 0]]
    /\ casPreserved = TRUE /\ rebasesAuthorized = TRUE
    /\ snapshotOrderPreserved = TRUE /\ connectionOrderPreserved = TRUE

ChangeBuild ==
    /\ host.build = 0 /\ host' = [host EXCEPT !.build = 1]
    /\ UNCHANGED <<client, writes, reads, casPreserved, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

SendInitial(op) ==
    /\ Scenario = "writes" /\ op \in {"first", "agent"}
    /\ writes.phase[op] = "queued"
    /\ writes' = [writes EXCEPT !.phase[op] = "sent", !.submissions[op] = 1,
                    !.expected[op] = IF op = "agent" THEN Version(host) ELSE Zero]
    /\ UNCHANGED <<host, client, reads, casPreserved, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

SendQueued ==
    /\ Scenario = "writes" /\ writes.phase["queued"] = "queued"
    /\ writes.phase["first"] \in {"done", "failed"}
    /\ LET authorized == client.version = writes.advance /\ client.version[1] = 0
           send == writes.phase["first"] = "done" /\
                   (ExplicitQueued \/ authorized \/ Mutation = "blind-rebase")
       IN /\ writes' = [writes EXCEPT
                   !.phase["queued"] = IF send THEN "sent" ELSE "failed",
                   !.submissions["queued"] = IF send THEN 1 ELSE 0,
                   !.expected["queued"] = IF send /\ ~ExplicitQueued
                                           THEN <<0, client.version[2]>> ELSE Zero]
          /\ rebasesAuthorized' = (rebasesAuthorized /\
                    (~send \/ ExplicitQueued \/ authorized))
    /\ UNCHANGED <<host, client, reads, casPreserved,
                   snapshotOrderPreserved, connectionOrderPreserved>>

ProcessWrite(op) ==
    /\ Scenario = "writes" /\ writes.phase[op] = "sent"
    /\ LET matches == writes.expected[op] = Version(host)
           accept == matches \/ Mutation = "skip-cas"
           reply == IF accept THEN <<host.build, host.revision + 1>> ELSE Version(host)
       IN /\ host' = IF accept THEN [host EXCEPT !.revision = @ + 1] ELSE host
          /\ writes' = [writes EXCEPT !.phase[op] = "reply", !.reply[op] = reply,
                                       !.accepted[op] = accept]
          /\ casPreserved' = (casPreserved /\ (~accept \/ matches))
    /\ UNCHANGED <<client, reads, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

DeliverWrite(op, lost) ==
    /\ Scenario = "writes" /\ writes.phase[op] = "reply"
    /\ LET success == writes.accepted[op] /\ ~lost
           reply == writes.reply[op]
       IN /\ writes' = [writes EXCEPT
                    !.phase[op] = IF success THEN "done" ELSE "failed",
                    !.advance = IF op = "first" /\ success THEN reply ELSE @]
          /\ client' = IF success /\ ~Before(reply, client.version)
                        THEN [client EXCEPT !.version = reply] ELSE client
    /\ UNCHANGED <<host, reads, casPreserved, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

\* Models a poll observed between acknowledging the first local edit and
\* preparing its queued successor. It never authorizes rebasing that successor.
ObserveHost ==
    /\ Scenario = "writes" /\ Before(client.version, Version(host))
    /\ client' = [client EXCEPT !.version = Version(host)]
    /\ UNCHANGED <<host, writes, reads, casPreserved, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

ReplayLostWrite ==
    /\ Scenario = "writes" /\ Mutation = "replay-write"
    /\ writes.phase["first"] = "failed" /\ writes.accepted["first"]
    /\ writes.submissions["first"] = 1
    /\ writes' = [writes EXCEPT !.phase["first"] = "sent", !.submissions["first"] = 2]
    /\ UNCHANGED <<host, client, reads, casPreserved, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

SubmitRead(i) ==
    /\ Scenario = "reads" /\ reads[i].phase = "idle"
    /\ i = 1 \/ reads[1].phase # "idle"
    /\ reads' = [reads EXCEPT ![i].phase = "pending"]
    /\ UNCHANGED <<host, client, writes, casPreserved, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

CaptureRead(i) ==
    /\ Scenario = "reads" /\ reads[i].phase = "pending"
    /\ reads' = [reads EXCEPT ![i] = [phase |-> "reply", version |-> Version(host),
                                      diagnostic |-> host.diagnostic]]
    /\ UNCHANGED <<host, client, writes, casPreserved, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

DeliverRead(i) ==
    /\ Scenario = "reads" /\ reads[i].phase = "reply"
    /\ LET reply == reads[i]
           ordered == ~Before(reply.version, client.version) /\
                      (reply.version # client.version \/ i >= client.serial)
           accept == ordered \/ Mutation = "accept-stale"
       IN /\ client' = IF accept THEN
                 [version |-> reply.version, diagnostic |-> reply.diagnostic,
                  serial |-> Max(client.serial, i), connected |-> TRUE] ELSE client
          /\ snapshotOrderPreserved' = (snapshotOrderPreserved /\ (~accept \/ ordered))
    /\ reads' = [reads EXCEPT ![i].phase = "done"]
    /\ UNCHANGED <<host, writes, casPreserved, rebasesAuthorized, connectionOrderPreserved>>

FailRead(i) ==
    /\ Scenario = "reads" /\ reads[i].phase \in {"pending", "reply"}
    /\ LET current == i >= client.serial
           disconnect == current \/ Mutation = "stale-read-error"
       IN /\ client' = IF disconnect THEN [client EXCEPT !.connected = FALSE] ELSE client
          /\ connectionOrderPreserved' = (connectionOrderPreserved /\ (~disconnect \/ current))
    /\ reads' = [reads EXCEPT ![i].phase = "done"]
    /\ UNCHANGED <<host, writes, casPreserved, rebasesAuthorized, snapshotOrderPreserved>>

ReadHostEdit ==
    /\ Scenario = "reads" /\ host.revision = 0
    /\ host' = [host EXCEPT !.revision = 1]
    /\ UNCHANGED <<client, writes, reads, casPreserved, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

ChangeDiagnostic ==
    /\ Scenario = "reads" /\ host.diagnostic = 0
    /\ host' = [host EXCEPT !.diagnostic = 1]
    /\ UNCHANGED <<client, writes, reads, casPreserved, rebasesAuthorized,
                   snapshotOrderPreserved, connectionOrderPreserved>>

WriteReply(op) == \E lost \in BOOLEAN: DeliverWrite(op, lost)
ReadProgress(i) == CaptureRead(i) \/ DeliverRead(i) \/ FailRead(i)
Next == ChangeBuild \/ ObserveHost \/ SendQueued \/ ReplayLostWrite
        \/ (\E op \in Ops: SendInitial(op) \/ ProcessWrite(op) \/ WriteReply(op))
        \/ (\E i \in ReadIds: SubmitRead(i) \/ ReadProgress(i))
        \/ ReadHostEdit \/ ChangeDiagnostic

Spec == Init /\ [][Next]_vars /\ WF_vars(SendQueued)
        /\ (\A op \in Ops: WF_vars(SendInitial(op)) /\ WF_vars(ProcessWrite(op))
                              /\ WF_vars(WriteReply(op)))
        /\ (\A i \in ReadIds: WF_vars(SubmitRead(i)) /\ WF_vars(ReadProgress(i)))

TypeOK ==
    /\ host \in [build: 0..1, revision: 0..4, diagnostic: 0..1]
    /\ client \in [version: Versions, diagnostic: 0..1, serial: 0..2, connected: BOOLEAN]
    /\ writes \in [phase: [Ops -> {"queued", "sent", "reply", "done", "failed"}],
                    expected: [Ops -> Versions], reply: [Ops -> Versions],
                    accepted: [Ops -> BOOLEAN], submissions: [Ops -> 0..2], advance: Versions]
    /\ reads \in [ReadIds -> [phase: {"idle", "pending", "reply", "done"},
                               version: Versions, diagnostic: 0..1]]
    /\ casPreserved \in BOOLEAN /\ rebasesAuthorized \in BOOLEAN
    /\ snapshotOrderPreserved \in BOOLEAN /\ connectionOrderPreserved \in BOOLEAN

CompareAndCommit == casPreserved
NoBlindRebase == rebasesAuthorized
ExplicitVersionsPreserved == ~ExplicitQueued \/ writes.expected["queued"] = Zero
NoAutomaticReplay == \A op \in Ops: writes.submissions[op] <= 1
NoStaleSnapshot == snapshotOrderPreserved
NoStaleDisconnect == connectionOrderPreserved
WritesSettle == Scenario = "writes" => <> (\A op \in Ops: writes.phase[op] \in {"done", "failed"})
ReadsSettle == Scenario = "reads" => <> (\A i \in ReadIds: reads[i].phase = "done")
=============================================================================
