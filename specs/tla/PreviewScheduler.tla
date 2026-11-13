-------------------------- MODULE PreviewScheduler --------------------------
EXTENDS Naturals, Sequences, FiniteSets

\* Standard preview control protocol, not an implementation of browser pixels.
\* Mapping:
\*   Target/Deliver/Start/Finish: core/standard/preview-host.ts and viewport.ts
\*   Receive: core/standard/preview-client.ts, studio/standard/index.ts
\*   Replace/BeginHistory/EndHistory/Close: studio/standard/index.ts
\* Parent-side transport admission is checked separately by PreviewAdmission.
\* This model overapproximates sends to check host/version safety independently.
\* BeginHistory/EndHistory also abstract a temporary source-readiness gate:
\* clearing that gate resends the current target even without another work
\* version change. Pixel release while rebuilding is covered by Replace.
\*
\* A frame token abstracts its time, document revision and build input. A seek
\* changes epoch; playback may present an earlier complete token in that epoch.
\* Hosts represent either build generations or display-environment replacements.
\* Display replacements include local preview drawing-density/buffering changes;
\* logical project dimensions and authored inputs remain unchanged.
\* Export status is abstracted out: it no longer guards preview targets or
\* receipts. Contention with a background export is outside this protocol.
\* Initialization/failure/retry transitions are checked in PreviewRecovery.
\* The wall-clock duration of watchdogs is outside both models.
\* FIFO channels are reliable while connected. Retirement closes that channel;
\* an already running author callback may finish, but cannot publish afterwards.
\* With a responsive host event loop, preparation eventually succeeds or fails/
\* times out. Synchronous event-loop blockage is outside the progress claim.
\* No assumption is made about pixel allocation, GPU memory or frame duration.
\* Retired hosts are detached surfaces, not proof of physical resource release.
\* A replacement remains laid out with opacity zero while decoding; visibility
\* hidden can stall browser image work. Receive alone reveals its complete frame.
\*
\* In particular, issuing an invalidation is NOT atomic with its delivery.
\* NoStalePresentation compares against the epoch observed by that host;
\* NoStaleReceipt compares against the current parent intent. Double-buffered
\* seeks retain a complete frame; single-buffered seeks update the visible slot
\* while work is pending. Both modes acknowledge only completed current work.
\* Rebuilding (including a buffering preference change) releases the old host.
\* Fixed-mode configurations check each slot policy; browser tests cover the
\* preference wiring and replacement between policies. No pixel atomicity is
\* claimed for the single-buffer mode.

CONSTANTS MaxRequests, MaxHosts, MaxEpoch, RejectStaleReceipts,
          RejectStalePreparations, ReleaseBeforeRebuild, ResendOnResume, DoubleBuffered
ASSUME /\ MaxRequests \in Nat \ {0}
       /\ MaxHosts \in Nat \ {0}
       /\ MaxEpoch \in Nat \ {0}
       /\ RejectStaleReceipts \in BOOLEAN
       /\ RejectStalePreparations \in BOOLEAN
       /\ ReleaseBeforeRebuild \in BOOLEAN
       /\ ResendOnResume \in BOOLEAN
       /\ DoubleBuffered \in BOOLEAN

Requests == 1..MaxRequests
Hosts == 1..MaxHosts
Slots == {1, 2}
NoFrame == 0
Message(id, e) == [id |-> id, epoch |-> e]
Reply(id, result) == [id |-> id, result |-> result]

VARIABLES issued, epoch, activeHost, visibleHost, target, displayed, failed,
          historyLocked, historyUsed, closed, retired, requestEpoch, inbox, hostEpoch,
          pending, running, front, buffers, replies, settled, badReceipt,
          badPresentation

vars == <<issued, epoch, activeHost, visibleHost, target, displayed, failed,
          historyLocked, historyUsed, closed, retired, requestEpoch, inbox, hostEpoch,
          pending, running, front, buffers, replies, settled, badReceipt,
          badPresentation>>

Init ==
    /\ issued = 0 /\ epoch = 0 /\ activeHost = 1 /\ visibleHost = 0
    /\ target = 0 /\ displayed = 0 /\ failed = 0
    /\ historyLocked = FALSE /\ historyUsed = FALSE /\ closed = FALSE
    /\ retired = {}
    /\ requestEpoch = [r \in Requests |-> 0]
    /\ inbox = [h \in Hosts |-> <<>>]
    /\ hostEpoch = [h \in Hosts |-> 0]
    /\ pending = [h \in Hosts |-> 0]
    /\ running = [h \in Hosts |-> 0]
    /\ front = [h \in Hosts |-> 0]
    /\ buffers = [h \in Hosts |-> [slot \in Slots |-> 0]]
    /\ replies = [h \in Hosts |-> <<>>]
    /\ settled = [h \in Hosts |-> 0]
    /\ badReceipt = FALSE /\ badPresentation = FALSE

\* A monotone global request number is a renaming of per-host client IDs.
\* No host changes request order; obsolete pending targets are coalesced.
Target(exact) ==
    /\ ~closed /\ ~historyLocked /\ issued < MaxRequests
    /\ ~exact \/ epoch < MaxEpoch
    /\ LET e == IF exact THEN epoch + 1 ELSE epoch
           r == issued + 1
       IN /\ issued' = r /\ epoch' = e /\ target' = r
          /\ requestEpoch' = [requestEpoch EXCEPT ![r] = e]
          /\ inbox' = [inbox EXCEPT ![activeHost] = Append(@, Message(r, e))]
    /\ UNCHANGED <<activeHost, visibleHost, displayed, failed, historyLocked, historyUsed,
                   closed, retired, hostEpoch, pending, running, front, buffers,
                   replies, settled, badReceipt, badPresentation>>

Replace ==
    /\ ~closed /\ ~historyLocked /\ activeHost < MaxHosts /\ issued < MaxRequests
    /\ LET h == activeHost + 1
           r == issued + 1
       IN /\ activeHost' = h /\ issued' = r /\ target' = r
          /\ requestEpoch' = [requestEpoch EXCEPT ![r] = epoch]
          /\ inbox' = [inbox EXCEPT ![h] = <<Message(r, epoch)>>]
          /\ retired' = IF ReleaseBeforeRebuild
                        THEN retired \cup {activeHost} \cup ({visibleHost} \ {0})
                        ELSE IF activeHost = visibleHost THEN retired ELSE retired \cup {activeHost}
          /\ visibleHost' = IF ReleaseBeforeRebuild THEN 0 ELSE visibleHost
          /\ displayed' = IF ReleaseBeforeRebuild THEN 0 ELSE displayed
    /\ UNCHANGED <<epoch, failed, historyLocked, historyUsed,
                   closed, hostEpoch, pending, running, front, buffers,
                   replies, settled, badReceipt, badPresentation>>

\* One bounded history-operation cycle temporarily suspends preview controls.
\* Background exports neither invalidate preview epochs nor disable targets.
\* Reserve a request so EndHistory can resend the current target time.
BeginHistory ==
    /\ ~closed /\ ~historyLocked /\ ~historyUsed
    /\ issued < MaxRequests /\ epoch < MaxEpoch
    /\ historyLocked' = TRUE /\ historyUsed' = TRUE /\ epoch' = epoch + 1
    /\ target' = 0
    /\ inbox' = [inbox EXCEPT ![activeHost] = Append(@, Message(0, epoch + 1))]
    /\ UNCHANGED <<issued, activeHost, visibleHost, displayed, failed, closed,
                   retired, requestEpoch, hostEpoch, pending, running, front,
                   buffers, replies, settled, badReceipt, badPresentation>>

EndHistory ==
    /\ ~closed /\ historyLocked
    /\ LET r == issued + 1
       IN /\ issued' = IF ResendOnResume THEN r ELSE issued
          /\ target' = IF ResendOnResume THEN r ELSE target
          /\ historyLocked' = FALSE
          /\ requestEpoch' = IF ResendOnResume THEN [requestEpoch EXCEPT ![r] = epoch] ELSE requestEpoch
          /\ inbox' = IF ResendOnResume THEN [inbox EXCEPT ![activeHost] = Append(@, Message(r, epoch))] ELSE inbox
    /\ UNCHANGED <<epoch, activeHost, visibleHost, displayed, failed, historyUsed,
                   closed, retired, hostEpoch, pending, running, front,
                   buffers, replies, settled, badReceipt, badPresentation>>

Deliver(h) ==
    /\ Len(inbox[h]) > 0
    /\ LET message == Head(inbox[h])
       IN /\ hostEpoch' = IF h \in retired THEN hostEpoch
                          ELSE [hostEpoch EXCEPT ![h] = message.epoch]
          /\ pending' = [pending EXCEPT ![h] = IF h \in retired THEN 0 ELSE message.id]
    /\ inbox' = [inbox EXCEPT ![h] = Tail(@)]
    /\ UNCHANGED <<issued, epoch, activeHost, visibleHost, target, displayed,
                   failed, historyLocked, historyUsed, closed, retired, requestEpoch,
                   running, front, buffers, replies, settled, badReceipt,
                   badPresentation>>

Back(h) == IF DoubleBuffered /\ front[h] = 1 THEN 2 ELSE 1

Start(h) ==
    /\ pending[h] # 0 /\ running[h] = 0
    /\ running' = [running EXCEPT ![h] = IF h \in retired THEN 0 ELSE pending[h]]
    /\ pending' = [pending EXCEPT ![h] = 0]
    /\ buffers' = IF h \in retired THEN buffers
                  ELSE [buffers EXCEPT ![h][Back(h)] = 0]
    /\ UNCHANGED <<issued, epoch, activeHost, visibleHost, target, displayed,
                   failed, historyLocked, historyUsed, closed, retired, requestEpoch,
                   inbox, hostEpoch, front, replies, settled, badReceipt,
                   badPresentation>>

Finish(h) ==
    /\ running[h] # 0
    /\ \E success \in BOOLEAN:
       LET r == running[h]
           current == h \notin retired /\
                      (~RejectStalePreparations \/ requestEpoch[r] = hostEpoch[h])
           present == success /\ current
           result == IF ~current THEN "discarded"
                     ELSE IF success THEN "presented" ELSE "error"
       IN /\ buffers' = IF present THEN [buffers EXCEPT ![h][Back(h)] = r]
                        ELSE buffers
          /\ front' = IF present THEN [front EXCEPT ![h] = Back(h)] ELSE front
          /\ replies' = IF h \in retired THEN replies
                        ELSE [replies EXCEPT ![h] = Append(@, Reply(r, result))]
          /\ badPresentation' = (badPresentation \/
                 (present /\ (h \in retired \/ requestEpoch[r] # hostEpoch[h])))
    /\ running' = [running EXCEPT ![h] = 0]
    /\ UNCHANGED <<issued, epoch, activeHost, visibleHost, target, displayed,
                   failed, historyLocked, historyUsed, closed, retired, requestEpoch,
                   inbox, hostEpoch, pending, settled, badReceipt>>

Receive(h) ==
    /\ Len(replies[h]) > 0
    /\ LET reply == Head(replies[h])
           r == reply.id
           usable == ~closed /\ ~historyLocked /\ h = activeHost /\ h \notin retired
                     /\ r > settled[h]
                     /\ (~RejectStaleReceipts \/ requestEpoch[r] = epoch)
           accept == usable /\ reply.result = "presented"
       IN /\ displayed' = IF accept THEN r ELSE displayed
          /\ visibleHost' = IF accept THEN h ELSE visibleHost
          /\ retired' = IF accept /\ visibleHost # 0 /\ visibleHost # h
                        THEN retired \cup {visibleHost} ELSE retired
          /\ failed' = IF usable /\ reply.result = "error" THEN r ELSE failed
          /\ settled' = [settled EXCEPT ![h] = r]
          /\ badReceipt' = (badReceipt \/ (accept /\ requestEpoch[r] # epoch))
    /\ replies' = [replies EXCEPT ![h] = Tail(@)]
    /\ UNCHANGED <<issued, epoch, activeHost, target, historyLocked, historyUsed, closed,
                   requestEpoch, inbox, hostEpoch, pending, running, front,
                   buffers, badPresentation>>

Close ==
    /\ ~closed
    /\ closed' = TRUE /\ retired' = 1..activeHost
    /\ visibleHost' = 0 /\ displayed' = 0 /\ target' = 0
    /\ UNCHANGED <<issued, epoch, activeHost, failed, historyLocked, historyUsed,
                   requestEpoch, inbox, hostEpoch, pending, running, front,
                   buffers, replies, settled, badReceipt, badPresentation>>

Next == Target(FALSE) \/ Target(TRUE) \/ Replace \/ BeginHistory \/ EndHistory \/ Close
        \/ \E h \in Hosts: Deliver(h) \/ Start(h) \/ Finish(h) \/ Receive(h)

\* Only internal work and completion of the history operation are fair. User actions
\* (including Close) are optional; fairness cannot make correctness vacuous by
\* forcing the user to close the preview. MaxRequests bounds input changes.
Spec == Init /\ [][Next]_vars /\ WF_vars(EndHistory)
        /\ \A h \in Hosts:
              WF_vars(Deliver(h)) /\ WF_vars(Start(h))
              /\ WF_vars(Finish(h)) /\ WF_vars(Receive(h))

TypeOK ==
    /\ issued \in 0..MaxRequests /\ epoch \in 0..MaxEpoch
    /\ activeHost \in Hosts /\ visibleHost \in Hosts \cup {0}
    /\ target \in Requests \cup {0} /\ displayed \in Requests \cup {0}
    /\ failed \in Requests \cup {0}
    /\ historyLocked \in BOOLEAN /\ historyUsed \in BOOLEAN /\ closed \in BOOLEAN
    /\ retired \subseteq 1..activeHost
    /\ requestEpoch \in [Requests -> 0..MaxEpoch]
    /\ inbox \in [Hosts -> Seq([id: Requests \cup {0}, epoch: 0..MaxEpoch])]
    /\ hostEpoch \in [Hosts -> 0..MaxEpoch]
    /\ pending \in [Hosts -> Requests \cup {0}]
    /\ running \in [Hosts -> Requests \cup {0}]
    /\ front \in [Hosts -> Slots \cup {0}]
    /\ buffers \in [Hosts -> [Slots -> Requests \cup {0}]]
    /\ replies \in [Hosts -> Seq([id: Requests, result: {"presented", "discarded", "error"}])]
    /\ settled \in [Hosts -> Requests \cup {0}]
    /\ badReceipt \in BOOLEAN /\ badPresentation \in BOOLEAN

NoStaleReceipt == ~badReceipt
NoStalePresentation == ~badPresentation
VisibleFrameComplete == visibleHost = 0 \/
    (visibleHost \notin retired /\ front[visibleHost] # 0 /\
     buffers[visibleHost][front[visibleHost]] # 0)
BufferedFrameComplete == DoubleBuffered => VisibleFrameComplete
VisibleHostLive == visibleHost = 0 \/ visibleHost \notin retired
WithinBufferLimit == DoubleBuffered \/
    (\A h \in Hosts: front[h] \in {0, 1} /\ buffers[h][2] = 0)
BoundedHosts == Cardinality((1..activeHost) \ retired) <= 1
ClosedCannotPublish == ~closed \/ (visibleHost = 0 /\ displayed = 0)
CurrentTargetSettles == \A r \in Requests:
    (target = r /\ ~historyLocked /\ ~closed) ~>
    (target # r \/ displayed = r \/ failed = r \/ historyLocked \/ closed)
EventuallyDrained == <>[](\A h \in Hosts:
    pending[h] = 0 /\ running[h] = 0 /\ inbox[h] = <<>> /\ replies[h] = <<>>)

ReadyGateResendsTarget == (historyUsed /\ ~historyLocked /\ ~closed) => target # 0

=============================================================================
