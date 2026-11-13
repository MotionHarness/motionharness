------------------------ MODULE StandardAudioLayout ------------------------
EXTENDS Integers, FiniteSets, Sequences

\* Mapping: standard/scene-timeline.tsx owns the gesture/preview;
\* standard/audio-layout.ts owns Place/Arrange and workspace layout state;
\* host/session/audio_layout.rs serializes the disposable sidecar writer.
\* AudioLayoutPackage separately checks VMG collection/import. This finite
\* model is not an automatic refinement proof of TypeScript/Rust.
\*
\* Three references stand for repeated uses of one source. Keys below are
\* specification identities, NOT a requirement to add IDs to author data.
\* Anonymous cached row vectors are usable only with the exact ordered audio
\* snapshot. Existing referenceId reconciliation can be added independently;
\* ambiguous external edits conservatively start a fresh automatic layout.
\* Snapshot equality abstracts a canonical content digest without collisions.
\* Document revision is used for edit CAS, NOT for cache identity. Unrelated
\* marker changes or build generations must not discard an audio layout.
\*
\* Host processing, caller settlement, accepted-view publication, cache reads
\* and disk replacement are separate actions. ObserveHost abstracts the ordered
\* snapshot acceptance checked separately by EditProtocol; it is not disk IO.
\* Scenarios deliberately separate gesture/CAS from restore/write interleavings
\* to keep the state space finite. Each has one external insertion, removal or
\* reorder; the gesture scenario has one submitted drag. Restore permits two
\* manual row edits, one reopen and a media-duration update without config edit.
\* Pending cache writes may succeed, fail, or remain pending forever. Only
\* submitted audio processing/response delivery and view polling receive weak
\* fairness. The last assumption means the page eventually polls a live host;
\* a permanently disconnected page is handled separately by ProjectReconnect.
\* No cache-durability, optimal packing, real-number timing, multitab arbitration,
\* hash implementation, actual disk IO or implementation-refinement proof is made.

CONSTANTS Scenario, Mutation
ASSUME /\ Scenario \in {"gesture", "restore"}
       /\ Mutation \in {"none", "repack-drop", "skip-cas", "index-cache",
                         "late-cache", "trust-cache", "cache-audio", "wait-cache"}

Clips == 1..3
Lanes == 0..2
NoLane == -1
EmptyRows == [id \in Clips |-> NoLane]
Span(start, finish) == [start |-> start, finish |-> finish]
Spans == {window \in [start : 0..3, finish : 1..4] : window.start < window.finish}
InitialAudio == [id \in Clips |-> CASE id = 1 -> Span(0, 2)
                                  [] id = 2 -> IF Scenario = "gesture" THEN Span(1, 2) ELSE Span(2, 3)
                                  [] OTHER -> Span(2, 3)]
InitialHost == [order |-> <<1, 2>>, audio |-> InitialAudio, revision |-> 0]
Present(h) == {h.order[i] : i \in 1..Len(h.order)}
AudioStamp(h) == <<h.order, h.audio>>
Version(h) == <<AudioStamp(h), h.revision>>
Ranges(h, extended) == IF extended THEN [h.audio EXCEPT ![1].finish = 4]
                       ELSE h.audio
Overlap(a, b) == a.start < b.finish /\ b.start < a.finish
Free(rows, ranges, id, lane) ==
    \A other \in Clips \ {id} : rows[other] # lane \/ ~Overlap(ranges[id], ranges[other])
Pick(rows, ranges, id, wanted) ==
    IF wanted \in Lanes /\ Free(rows, ranges, id, wanted) THEN wanted
    ELSE LET free == {lane \in Lanes : Free(rows, ranges, id, lane)}
         IN CHOOSE lane \in free : \A other \in free : lane <= other

\* Put already placed clips first. Only compact explicitly discards their hints.
RECURSIVE Arrange(_, _, _, _)
Arrange(order, ranges, hints, rows) ==
    IF Len(order) = 0 THEN rows
    ELSE LET id == Head(order)
             next == [rows EXCEPT ![id] = Pick(rows, ranges, id, hints[id])]
         IN Arrange(Tail(order), ranges, hints, next)
StableOrder(h, hints) ==
    SelectSeq(h.order, LAMBDA id : hints[id] \in Lanes) \o
    SelectSeq(h.order, LAMBDA id : hints[id] = NoLane)
Layout(h, extended, hints) ==
    Arrange(StableOrder(h, hints), Ranges(h, extended), hints, EmptyRows)
Compact(h, extended) == Layout(h, extended, EmptyRows)
Place(h, rows, id, nextSpan, wanted) ==
    LET next == [h EXCEPT !.audio[id] = nextSpan]
    IN [rows EXCEPT ![id] = Pick(rows, Ranges(next, FALSE), id, wanted)]
Valid(h, extended, rows) ==
    /\ \A id \in Present(h) : rows[id] \in Lanes
    /\ \A id \in Clips \ Present(h) : rows[id] = NoLane
    /\ \A a, b \in Present(h) :
          a # b /\ rows[a] = rows[b] => ~Overlap(Ranges(h, extended)[a], Ranges(h, extended)[b])

Cache(h, rows) == [stamp |-> AudioStamp(h), order |-> h.order,
                   rows |-> [i \in 1..Len(h.order) |-> rows[h.order[i]]]]
Decode(c, h) == [id \in Clips |->
    IF id \in Present(h)
    THEN LET i == CHOOSE i \in 1..Len(h.order) : h.order[i] = id
         IN IF i <= Len(c.rows) THEN c.rows[i] ELSE NoLane
    ELSE NoLane]
InitialRows == Compact(InitialHost, FALSE)
InitialCache == Cache(InitialHost, InitialRows)

VARIABLE state
vars == <<state>>

Init == state = [
    host |-> InitialHost, view |-> InitialHost, extended |-> FALSE, rows |-> InitialRows,
    phase |-> "idle", usedGesture |-> FALSE,
    gesture |-> [id |-> 2, version |-> Version(InitialHost),
                 span |-> InitialAudio[2], wanted |-> 1,
                 preview |-> InitialRows, base |-> InitialRows],
    replyHost |-> InitialHost, accepted |-> FALSE,
    externalUsed |-> FALSE, touched |-> FALSE, layoutEdits |-> 0, compacted |-> FALSE,
    disk |-> InitialCache, read |-> "idle", captured |-> InitialCache,
    dirty |-> FALSE, writing |-> FALSE, pending |-> InitialCache,
    writeFailed |-> FALSE, cacheDone |-> FALSE, reopened |-> FALSE,
    badDrop |-> FALSE, badStationary |-> FALSE, badCAS |-> FALSE,
    badRestore |-> FALSE, badLate |-> FALSE, badAudio |-> FALSE,
    badUncommittedCache |-> FALSE]

Begin(id) ==
    /\ Scenario = "gesture" /\ state.phase = "idle" /\ ~state.usedGesture
    /\ id \in Present(state.view)
    /\ state' = [state EXCEPT !.phase = "dragging", !.usedGesture = TRUE,
          !.touched = TRUE,
          !.gesture = [id |-> id, version |-> Version(state.view),
                       span |-> state.view.audio[id], wanted |-> state.rows[id],
                       preview |-> state.rows, base |-> state.rows]]

Move(nextSpan, wanted) ==
    /\ state.phase = "dragging" /\ Version(state.view) = state.gesture.version
    /\ nextSpan \in Spans /\ wanted \in Lanes
    /\ state' = [state EXCEPT !.gesture.span = nextSpan, !.gesture.wanted = wanted,
          !.gesture.preview = Place(state.view, state.gesture.base,
                                    state.gesture.id, nextSpan, wanted)]

Release ==
    /\ state.phase = "dragging"
    /\ state' = [state EXCEPT !.phase = "submitted",
          !.writing = IF Mutation = "wait-cache" THEN TRUE ELSE @,
          !.pending = IF Mutation = "wait-cache"
                      THEN Cache([state.view EXCEPT !.audio[state.gesture.id] = state.gesture.span],
                                 state.gesture.preview) ELSE @,
          !.badUncommittedCache = @ \/ Mutation = "wait-cache"]

CommitAudio ==
    /\ state.phase = "submitted"
    /\ Mutation # "wait-cache" \/ state.cacheDone
    /\ LET matches == Version(state.host) = state.gesture.version
           accepted == matches \/ Mutation = "skip-cas"
           next == [state.host EXCEPT !.audio[state.gesture.id] = state.gesture.span,
                                      !.revision = @ + 1]
       IN state' = [state EXCEPT !.phase = "reply",
          !.host = IF accepted THEN next ELSE @,
          !.replyHost = IF accepted THEN next ELSE state.host,
          !.accepted = accepted,
          !.badCAS = @ \/ (accepted /\ ~matches)]

RejectAudio ==
    /\ state.phase = "submitted"
    /\ Mutation # "wait-cache" \/ state.cacheDone
    /\ state' = [state EXCEPT !.phase = "reply", !.accepted = FALSE,
          !.replyHost = state.host]

\* A poll may observe the accepted audio before or after its request settles,
\* and may skip straight to a newer Agent snapshot. An old reply cannot install
\* its old layout over that newer view. Only an unchanged preview base is pinned.
ObserveHost ==
    /\ state.view.revision < state.host.revision
    /\ LET own == state.accepted /\ state.host = state.replyHost /\
                  Version(state.view) = state.gesture.version
           sameAudio == AudioStamp(state.host) = AudioStamp(state.view)
           rows == IF own THEN
                        IF Mutation = "repack-drop" THEN Compact(state.host, FALSE)
                        ELSE state.gesture.preview
                   ELSE IF sameAudio THEN state.rows
                   ELSE Compact(state.host, state.extended)
       IN state' = [state EXCEPT !.view = state.host, !.rows = rows,
          !.phase = IF @ = "dragging" THEN "done" ELSE @,
          !.dirty = @ \/ rows # state.rows \/ ~sameAudio,
          !.badDrop = @ \/ (own /\ rows # state.gesture.preview),
          !.badStationary = @ \/ (own /\
              (\E id \in Present(state.view) \ {state.gesture.id} : rows[id] # state.gesture.base[id]))]

\* A reply or timeout settles the caller; neither outcome automatically replays.
DeliverReply ==
    /\ state.phase = "reply"
    /\ state' = [state EXCEPT !.phase = "done"]

ExternalEdit(order) ==
    /\ ~state.externalUsed
    /\ order \in {<<1, 2>>, <<2, 1>>, <<1, 2, 3>>, <<2>>}
    /\ LET next == [state.host EXCEPT !.order = order, !.revision = @ + 1]
       IN state' = [state EXCEPT !.host = next, !.externalUsed = TRUE]

\* Same audio snapshot, different real media duration. Cached hints still need
\* overlap validation. Unknown/changed originals are not audio config edits.
ResolveMedia ==
    /\ Scenario = "restore" /\ ~state.extended
    /\ state' = [state EXCEPT !.extended = TRUE,
          !.rows = Layout(state.view, TRUE, state.rows)]

ManualRow(id, wanted) ==
    /\ Scenario = "restore" /\ state.layoutEdits < 2
    /\ id \in Present(state.view) /\ wanted \in Lanes
    /\ LET row == Pick(state.rows, Ranges(state.view, state.extended), id, wanted)
       IN /\ row # state.rows[id]
          /\ state' = [state EXCEPT !.rows[id] = row, !.touched = TRUE,
                !.layoutEdits = @ + 1, !.dirty = TRUE, !.writeFailed = FALSE]

CompactRows ==
    /\ Scenario = "restore" /\ ~state.compacted
    /\ state' = [state EXCEPT !.compacted = TRUE, !.touched = TRUE,
          !.rows = Compact(state.view, state.extended),
          !.dirty = TRUE, !.writeFailed = FALSE]

ReadCache ==
    /\ Scenario = "restore" /\ state.read = "idle"
    /\ state' = [state EXCEPT !.read = "captured", !.captured = state.disk]

RestoreCache ==
    /\ Scenario = "restore" /\ state.read = "captured"
    /\ LET matches == state.captured.stamp = AudioStamp(state.view)
           allowed == (matches \/ Mutation \in {"index-cache", "cache-audio"}) /\
                      (~state.touched \/ Mutation = "late-cache")
           hints == Decode(state.captured, state.view)
           rows == IF Mutation = "trust-cache" THEN hints
                   ELSE Layout(state.view, state.extended, hints)
       IN state' = [state EXCEPT !.read = "done",
            !.rows = IF allowed THEN rows ELSE @,
            !.host = IF allowed /\ Mutation = "cache-audio"
                     THEN [state.host EXCEPT !.order = state.captured.stamp[1],
                                            !.audio = state.captured.stamp[2]] ELSE @,
            !.badRestore = @ \/ (allowed /\ ~matches),
            !.badLate = @ \/ (allowed /\ state.touched),
            !.badAudio = @ \/ (allowed /\ Mutation = "cache-audio" /\
                              state.captured.stamp # AudioStamp(state.host))]

StartWrite ==
    /\ state.dirty /\ ~state.writing /\ ~state.writeFailed
    /\ state.phase # "dragging" /\ state.phase # "submitted"
    /\ state' = [state EXCEPT !.writing = TRUE, !.dirty = FALSE,
          !.pending = Cache(state.view, state.rows)]

\* One in-flight writer; edits while writing leave dirty set for a later flush.
\* Completion never installs the captured rows into the current workspace.
WriteCache ==
    /\ state.writing
    /\ state' = [state EXCEPT !.writing = FALSE, !.disk = state.pending,
          !.cacheDone = TRUE]

\* Failure stops retries of this value, but a newer queued preference still
\* gets its own write attempt. ManualRow/CompactRows can also re-enable IO.
FailWrite ==
    /\ state.writing
    /\ state' = [state EXCEPT !.writing = FALSE, !.writeFailed = ~state.dirty,
          !.dirty = TRUE, !.cacheDone = TRUE]

Reopen ==
    /\ Scenario = "restore" /\ ~state.reopened
    /\ state' = [state EXCEPT !.reopened = TRUE, !.touched = FALSE,
          !.view = state.host,
          !.rows = Compact(state.host, state.extended), !.read = "idle"]

Next == (\E id \in Clips : Begin(id))
        \/ (\E nextSpan \in Spans, wanted \in Lanes : Move(nextSpan, wanted))
        \/ Release \/ CommitAudio \/ RejectAudio \/ DeliverReply \/ ObserveHost
        \/ (\E order \in {<<1, 2>>, <<2, 1>>, <<1, 2, 3>>, <<2>>} : ExternalEdit(order))
        \/ ResolveMedia
        \/ (\E id \in Clips, wanted \in Lanes : ManualRow(id, wanted))
        \/ CompactRows \/ ReadCache \/ RestoreCache \/ StartWrite \/ WriteCache \/ FailWrite \/ Reopen

Spec == Init /\ [][Next]_vars /\ WF_vars(CommitAudio) /\ WF_vars(DeliverReply)
        /\ WF_vars(ObserveHost)

TypeOK ==
    /\ state.host.order \in {<<1, 2>>, <<2, 1>>, <<1, 2, 3>>, <<2>>}
    /\ state.host.audio \in [Clips -> Spans]
    /\ state.host.revision \in 0..2
    /\ state.view.order \in {<<1, 2>>, <<2, 1>>, <<1, 2, 3>>, <<2>>}
    /\ state.view.audio \in [Clips -> Spans]
    /\ state.view.revision \in 0..2
    /\ state.rows \in [Clips -> Lanes \cup {NoLane}]
    /\ state.phase \in {"idle", "dragging", "submitted", "reply", "done"}
    /\ state.read \in {"idle", "captured", "done"}
    /\ state.layoutEdits \in 0..2
    /\ \A name \in {"extended", "usedGesture", "accepted", "externalUsed", "touched", "dirty", "compacted",
                     "writing", "writeFailed", "cacheDone", "reopened", "badDrop",
                     "badStationary", "badCAS", "badRestore", "badLate", "badAudio",
                     "badUncommittedCache"} : state[name] \in BOOLEAN
NoOverlap == Valid(state.view, state.extended, state.rows)
PreviewIsValid == state.phase = "dragging" /\ Version(state.view) = state.gesture.version =>
    Valid([state.view EXCEPT !.audio[state.gesture.id] = state.gesture.span],
          FALSE, state.gesture.preview)
PreviewKeepsOthers ==
    \A id \in Clips \ {state.gesture.id} : state.gesture.preview[id] = state.gesture.base[id]
PreviewRespectsWantedRow ==
    LET g == state.gesture
        ranges == Ranges([state.view EXCEPT !.audio[g.id] = g.span], FALSE)
    IN state.phase = "dragging" /\ Version(state.view) = g.version /\
       Free(g.base, ranges, g.id, g.wanted) => g.preview[g.id] = g.wanted
ViewIsOrdered == state.view.revision <= state.host.revision
DropMatchesPreview == ~state.badDrop
OtherClipsStay == ~state.badStationary
NoStaleAudioCommit == ~state.badCAS
CacheBoundToSnapshot == ~state.badRestore
CacheCannotOverrideUser == ~state.badLate
CacheCannotEditAudio == ~state.badAudio
OnlyCommittedLayoutCached == ~state.badUncommittedCache
AudioSettles == (state.phase = "submitted") ~> (state.phase = "done")
ViewCatchesUp == (state.view.revision < state.host.revision) ~>
                (state.view.revision = state.host.revision)

=============================================================================
