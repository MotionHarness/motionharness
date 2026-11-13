------------------------- MODULE StudioExportDelivery -------------------------

\* One Studio export with a file already selected. The host can complete
\* before its acceptance reply is handled. The first state read can fail,
\* and another job can become the latest before the UI sees this one finish.
\* Polling can still read the accepted job by ID and start the browser write.
\* A received start reply, a live page, eventual polling, and a successful
\* write are assumed. Lost start replies and disk failures are outside this
\* model. ExportAdmission governs the host's separate slot.
CONSTANTS BindOnReceipt, ReadById
ASSUME BindOnReceipt \in BOOLEAN /\ ReadById \in BOOLEAN

VARIABLES host, receipt, firstRead, bound, observed, written, replaced
vars == <<host, receipt, firstRead, bound, observed, written, replaced>>

Init == /\ host = "idle" /\ receipt = FALSE /\ firstRead = "pending"
        /\ bound = FALSE /\ observed = FALSE /\ written = FALSE /\ replaced = FALSE

Start == /\ host = "idle" /\ host' = "rendering"
         /\ UNCHANGED <<receipt, firstRead, bound, observed, written, replaced>>

Acknowledge == /\ host # "idle" /\ ~receipt
               /\ receipt' = TRUE /\ bound' = BindOnReceipt
               /\ UNCHANGED <<host, firstRead, observed, written, replaced>>

Complete == /\ host = "rendering" /\ host' = "completed"
            /\ UNCHANGED <<receipt, firstRead, bound, observed, written, replaced>>

ReadAfterStart(outcome) ==
    /\ receipt /\ firstRead = "pending" /\ firstRead' = outcome
    /\ bound' = (bound \/ (~BindOnReceipt /\ outcome = "ok"))
    /\ UNCHANGED <<host, receipt, observed, written, replaced>>

ReplaceLatest == /\ host = "completed" /\ ~replaced /\ replaced' = TRUE
                 /\ UNCHANGED <<host, receipt, firstRead, bound, observed, written>>

ObserveCompletion == /\ host = "completed" /\ ~observed /\ (~replaced \/ ReadById)
                     /\ observed' = TRUE
                     /\ UNCHANGED <<host, receipt, firstRead, bound, written, replaced>>

Write == /\ bound /\ observed /\ ~written /\ written' = TRUE
         /\ UNCHANGED <<host, receipt, firstRead, bound, observed, replaced>>

Next == Start \/ Acknowledge \/ Complete \/ ReplaceLatest \/ ObserveCompletion \/ Write
        \/ (\E outcome \in {"ok", "failed"}: ReadAfterStart(outcome))
Spec == Init /\ [][Next]_vars /\ WF_vars(ObserveCompletion) /\ WF_vars(Write)

FailedReadKeepsDestination == firstRead = "failed" => bound
WritesOnlyAcceptedArtifact == written => receipt /\ observed /\ host = "completed"
AcceptedCompletionSaves == (receipt /\ host = "completed") ~> written

=============================================================================
