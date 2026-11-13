-------------------------- MODULE PreviewAdmission --------------------------
EXTENDS Naturals, Sequences, FiniteSets

\* Parent-side admission for one Standard preview instance.
\* Target/Send/Receive: core/standard/preview-client.ts.
\* Deliver/Finish: the independent preview-host/viewport event loop. A heavy
\* synchronous callback can finish before that loop delivers the next message;
\* therefore coalescing only after Deliver cannot bound the transport queue.
\* Invalidation changes parent intent without releasing an outstanding request.
\* A stale reply still releases admission, even though it cannot be presented.
\* PreviewScheduler covers versions, replacement and buffering independently;
\* PreviewRecovery covers nonresponsive callbacks, failures and watchdogs.
\* Here channels are reliable and a responsive host eventually finishes work.
\* There is no bound on frame duration or claim of zero presentation latency.

CONSTANTS MaxRequests, CoalesceBeforeSend, SettleStaleReplies
ASSUME /\ MaxRequests \in Nat \ {0}
       /\ CoalesceBeforeSend \in BOOLEAN
       /\ SettleStaleReplies \in BOOLEAN
Requests == 1..MaxRequests

VARIABLES issued, epoch, target, requestEpoch, inFlight, inbox, running,
          replies, settled, displayed, closed
vars == <<issued, epoch, target, requestEpoch, inFlight, inbox, running,
          replies, settled, displayed, closed>>

Init == /\ issued = 0 /\ epoch = 0 /\ target = 0
        /\ requestEpoch = [r \in Requests |-> 0]
        /\ inFlight = {} /\ inbox = <<>> /\ running = 0 /\ replies = <<>>
        /\ settled = 0 /\ displayed = 0 /\ closed = FALSE

Target(exact) ==
    /\ ~closed /\ issued < MaxRequests
    /\ LET r == issued + 1
           e == IF exact THEN epoch + 1 ELSE epoch
       IN /\ issued' = r /\ epoch' = e /\ target' = r
          /\ requestEpoch' = [requestEpoch EXCEPT ![r] = e]
          /\ inFlight' = IF CoalesceBeforeSend THEN inFlight ELSE inFlight \cup {r}
          /\ inbox' = IF CoalesceBeforeSend THEN inbox ELSE Append(inbox, r)
    /\ UNCHANGED <<running, replies, settled, displayed, closed>>

Send ==
    /\ ~closed /\ CoalesceBeforeSend /\ target > settled /\ inFlight = {}
    /\ inFlight' = {target} /\ inbox' = Append(inbox, target)
    /\ UNCHANGED <<issued, epoch, target, requestEpoch, running, replies,
                   settled, displayed, closed>>

Deliver ==
    /\ Len(inbox) > 0 /\ running = 0
    /\ running' = Head(inbox) /\ inbox' = Tail(inbox)
    /\ UNCHANGED <<issued, epoch, target, requestEpoch, inFlight, replies,
                   settled, displayed, closed>>

Finish ==
    /\ running # 0
    /\ replies' = Append(replies, running) /\ running' = 0
    /\ UNCHANGED <<issued, epoch, target, requestEpoch, inFlight, inbox,
                   settled, displayed, closed>>

Receive ==
    /\ Len(replies) > 0
    /\ LET r == Head(replies)
           current == requestEpoch[r] = epoch
           release == SettleStaleReplies \/ current
       IN /\ inFlight' = IF release THEN inFlight \ {r} ELSE inFlight
          /\ settled' = IF release /\ r > settled THEN r ELSE settled
          /\ displayed' = IF ~closed /\ current THEN r ELSE displayed
    /\ replies' = Tail(replies)
    /\ UNCHANGED <<issued, epoch, target, requestEpoch, inbox, running, closed>>

Invalidate ==
    /\ ~closed /\ target # 0
    /\ epoch' = epoch + 1 /\ target' = 0
    /\ UNCHANGED <<issued, requestEpoch, inFlight, inbox, running, replies,
                   settled, displayed, closed>>

Close ==
    /\ ~closed /\ closed' = TRUE /\ target' = 0
    /\ UNCHANGED <<issued, epoch, requestEpoch, inFlight, inbox, running,
                   replies, settled, displayed>>

Next == Target(FALSE) \/ Target(TRUE) \/ Send \/ Deliver \/ Finish \/ Receive
        \/ Invalidate \/ Close
Spec == Init /\ [][Next]_vars /\ WF_vars(Send) /\ WF_vars(Deliver)
        /\ WF_vars(Finish) /\ WF_vars(Receive)

TypeOK == /\ issued \in 0..MaxRequests /\ epoch \in 0..(2 * MaxRequests)
          /\ target \in Requests \cup {0}
          /\ requestEpoch \in [Requests -> 0..(2 * MaxRequests)]
          /\ inFlight \subseteq Requests /\ inbox \in Seq(Requests)
          /\ running \in Requests \cup {0} /\ replies \in Seq(Requests)
          /\ settled \in Requests \cup {0} /\ displayed \in Requests \cup {0}
          /\ closed \in BOOLEAN
AtMostOneFrame == Cardinality(inFlight) <= 1
CurrentTargetSettles == \A r \in Requests:
    (target = r /\ ~closed) ~> (target # r \/ displayed = r \/ closed)
EventuallyDrained == <>[](inFlight = {} /\ inbox = <<>> /\ running = 0 /\ replies = <<>>)

=============================================================================
