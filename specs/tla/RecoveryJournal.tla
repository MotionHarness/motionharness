-------------------------- MODULE RecoveryJournal --------------------------
EXTENDS Naturals, FiniteSets

\* Durable activation/restore protocol, mapped to recovery.rs recover(),
\* finish_activation(), commit_standard_audio(), and checkpoints.rs
\* apply_journal(). Files are config+document, or a bounded source/document
\* restore set. Receipt positions stand for recovery/preview/handoff manifests,
\* or the checkpoint history index. Each write is a separate durable step.
\* Checkpoint configuration covers replacement files and current journals with
\* a recorded nextIndex. File deletion persistence and legacy journals without
\* nextIndex are excluded; this is not a general power-loss proof.
\*
\* File values abstract content identities: 0=recorded baseline, 1=target,
\* 2=an unrelated external edit. Target bytes are immutable objects prepared
\* before the journal. A completed file replacement is atomic and durable;
\* crashes during replacement leave either its before or after boundary.
\* Deleting the journal is modeled after directory synchronization; a crash
\* before durable deletion may replay the all-after state, which is idempotent.
\*
\* External edits occur while a host with a pending journal is stopped. A
\* single owner performs each live recovery attempt. Arbitrary other processes
\* writing between a hash read and rename are explicitly outside this model:
\* the implementation's hash checks do not provide filesystem compare-and-swap.
\* Objects/receipts are not corrupted externally. Crash count is bounded, and
\* restart and successful I/O eventually get scheduled. Permanent I/O failures
\* and manual conflict resolution are outside the progress claim; a detected
\* conflict is a terminal reported outcome that retains the durable journal.

CONSTANTS FileCount, ReceiptCount, MaxCrashes, CheckConflicts, KeepJournal
ASSUME /\ FileCount \in 1..3 /\ ReceiptCount \in 1..3
       /\ MaxCrashes \in 0..2
       /\ CheckConflicts \in BOOLEAN /\ KeepJournal \in BOOLEAN

Files == 1..FileCount
Receipts == 1..ReceiptCount
Terminal == {"done", "aborted", "conflict"}

VARIABLES pc, disk, receipts, objects, journal, checked, applied, written,
          crashes, foreign, badReceipt

vars == <<pc, disk, receipts, objects, journal, checked, applied, written,
          crashes, foreign, badReceipt>>

AllAfter == \A f \in Files : disk[f] = 1
AllReceipts == \A r \in Receipts : receipts[r] = 1
HasWrites == (\E f \in Files : disk[f] = 1) \/ (\E r \in Receipts : receipts[r] = 1)

Init ==
    /\ pc = "preparing" /\ disk = [f \in Files |-> 0]
    /\ receipts = [r \in Receipts |-> 0] /\ objects = {}
    /\ journal = FALSE /\ checked = 0 /\ applied = 0 /\ written = 0
    /\ crashes = 0 /\ foreign = {} /\ badReceipt = FALSE

PrepareObject(f) ==
    /\ pc = "preparing" /\ f \notin objects
    /\ objects' = objects \cup {f}
    /\ UNCHANGED <<pc, disk, receipts, journal, checked, applied, written,
                   crashes, foreign, badReceipt>>

WriteJournal ==
    /\ pc = "preparing" /\ objects = Files
    /\ journal' = TRUE /\ pc' = "checking"
    /\ UNCHANGED <<disk, receipts, objects, checked, applied, written,
                   crashes, foreign, badReceipt>>

\* Preflight checks every affected file before installing any target bytes.
CheckFile ==
    /\ pc = "checking" /\ checked < FileCount
    /\ LET conflict == disk[checked + 1] = 2 /\ CheckConflicts
       IN /\ pc' = IF conflict THEN "conflict" ELSE "checking"
          /\ checked' = IF conflict THEN checked ELSE checked + 1
    /\ UNCHANGED <<disk, receipts, objects, journal, applied, written,
                   crashes, foreign, badReceipt>>

BeginApply ==
    /\ pc = "checking" /\ checked = FileCount
    /\ pc' = "applying"
    /\ UNCHANGED <<disk, receipts, objects, journal, checked, applied, written,
                   crashes, foreign, badReceipt>>

\* An already-after file is harmless to replay. No third content identity is
\* permitted by the real preflight; the conflict mutant removes that check.
WriteFile ==
    /\ pc = "applying" /\ applied < FileCount
    /\ disk' = [disk EXCEPT ![applied + 1] = 1]
    /\ applied' = applied + 1
    /\ UNCHANGED <<pc, receipts, objects, journal, checked, written,
                   crashes, foreign, badReceipt>>

BeginReceipts ==
    /\ pc = "applying" /\ applied = FileCount
    /\ pc' = "receipts"
    /\ journal' = KeepJournal
    /\ UNCHANGED <<disk, receipts, objects, checked, applied, written,
                   crashes, foreign, badReceipt>>

WriteReceipt ==
    /\ pc = "receipts" /\ written < ReceiptCount
    /\ receipts' = [receipts EXCEPT ![written + 1] = 1]
    /\ written' = written + 1
    /\ badReceipt' = (badReceipt \/ ~AllAfter)
    /\ UNCHANGED <<pc, disk, objects, journal, checked, applied,
                   crashes, foreign>>

RemoveJournal ==
    /\ pc = "receipts" /\ written = ReceiptCount
    /\ journal' = FALSE /\ pc' = "done"
    /\ UNCHANGED <<disk, receipts, objects, checked, applied, written,
                   crashes, foreign, badReceipt>>

Crash ==
    /\ pc # "down" /\ pc # "conflict" /\ crashes < MaxCrashes
    /\ pc' = "down" /\ crashes' = crashes + 1
    /\ checked' = 0 /\ applied' = 0 /\ written' = 0
    /\ UNCHANGED <<disk, receipts, objects, journal, foreign, badReceipt>>

\* One unrelated offline edit is sufficient to exercise conflict handling at
\* every partial-write boundary. It can affect either an old or an applied file.
ExternalEdit(f) ==
    /\ pc = "down" /\ journal /\ foreign = {}
    /\ disk' = [disk EXCEPT ![f] = 2] /\ foreign' = {f}
    /\ UNCHANGED <<pc, receipts, objects, journal, checked, applied, written,
                   crashes, badReceipt>>

Restart ==
    /\ pc = "down"
    /\ pc' = IF journal THEN "checking"
              ELSE IF AllAfter /\ AllReceipts THEN "done" ELSE "aborted"
    /\ UNCHANGED <<disk, receipts, objects, journal, checked, applied, written,
                   crashes, foreign, badReceipt>>

Progress == (\E f \in Files : PrepareObject(f)) \/ WriteJournal \/ CheckFile
            \/ BeginApply \/ WriteFile \/ BeginReceipts \/ WriteReceipt
            \/ RemoveJournal \/ Restart
Next == Progress \/ Crash \/ (\E f \in Files : ExternalEdit(f))
Spec == Init /\ [][Next]_vars /\ WF_vars(Progress)

TypeOK ==
    /\ pc \in {"preparing", "checking", "applying", "receipts", "down"} \cup Terminal
    /\ disk \in [Files -> 0..2] /\ receipts \in [Receipts -> 0..1]
    /\ objects \subseteq Files /\ journal \in BOOLEAN
    /\ checked \in 0..FileCount /\ applied \in 0..FileCount
    /\ written \in 0..ReceiptCount /\ crashes \in 0..MaxCrashes
    /\ foreign \subseteq Files /\ Cardinality(foreign) <= 1
    /\ badReceipt \in BOOLEAN

JournalHasObjects == journal => objects = Files
JournalCoversPartialWrite == HasWrites /\ ~(AllAfter /\ AllReceipts) => journal
ExternalEditsPreserved == \A f \in foreign : disk[f] = 2
ReceiptsFollowFiles == ~badReceipt
CompletedConsistently == pc = "done" => (AllAfter /\ AllReceipts /\ ~journal)
ConflictRetainsJournal == pc = "conflict" => (journal /\ foreign # {})
EventuallyResolved == <>[](pc \in Terminal)
=============================================================================
