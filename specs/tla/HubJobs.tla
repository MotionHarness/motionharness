------------------------------- MODULE HubJobs -------------------------------
EXTENDS Naturals, FiniteSets, TLC
\* Maps to hub/store.rs claim_execution, fenced, cancel, expire,
\* confirmed_reclaimed, retry and decide. Adapter create_pending and closed
\* map to creating and closed. Unknown observations never prove disappearance.
\* StopBuild and StartValidation map to execution.rs ensure_validation.
\* Two jobs/versions, at most two attempts, 1024/1536 MiB and a 2048 MiB budget.
\* File and OAuth correctness are outside this model. No progress guarantee is
\* assumed for unavailable providers or filesystem cleanup. Trusted cleanup
\* retains the logical slot and executes no template code. alive/validators
\* abstract template execution. Rust regressions exercise
\* stale leases, memory admission, exact slot generations and old reviews.
\* Source recovery and account admission are checked in HubJobsRecovery.
CONSTANTS IgnoreFence, EarlyRelease, IgnoreBudget, OldReview, Resurrect, OverlapValidation
Jobs == {1,2}
VARIABLES state, epoch, memory, slots, alive, creating, closed, unknown,
          accepted, pending, reviewed, reviewHead, head, highest, withdrawn, validators, buildStopped
vars == <<state, epoch, memory, slots, alive, creating, closed, unknown,
          accepted, pending, reviewed, reviewHead, head, highest, withdrawn, validators, buildStopped>>
Used(s) == (IF 1 \in s THEN memory[1] ELSE 0) + (IF 2 \in s THEN memory[2] ELSE 0)
Init == /\ state = [j \in Jobs |-> "queued"] /\ epoch = [j \in Jobs |-> 1]
        /\ memory = [j \in Jobs |-> 1024] /\ slots = {} /\ alive = {}
        /\ creating = {} /\ closed = {} /\ unknown = {}
        /\ accepted = [j \in Jobs |-> 0] /\ pending = {} /\ reviewed = {}
        /\ reviewHead = [j \in Jobs |-> 0] /\ head = 0 /\ highest = 0
        /\ withdrawn = FALSE /\ validators = {} /\ buildStopped = {}
Claim(j) == /\ state[j] = "queued" /\ j \notin slots
            /\ (IgnoreBudget \/ Used(slots) + memory[j] <= 2048)
            /\ Cardinality(slots) < 2
            /\ state' = [state EXCEPT ![j] = "leased"] /\ slots' = slots \cup {j}
            /\ creating' = creating \cup {j} /\ closed' = closed \ {j}
            /\ buildStopped' = buildStopped \ {j}
            /\ UNCHANGED <<epoch,memory,alive,unknown,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,validators>>
Created(j) == /\ j \in creating /\ j \notin closed
              /\ creating' = creating \ {j} /\ alive' = alive \cup {j}
              /\ UNCHANGED <<state,epoch,memory,slots,closed,unknown,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,validators,buildStopped>>
CreateSettledAbsent(j) == /\ j \in creating /\ j \in closed /\ j \notin unknown
                         /\ creating' = creating \ {j}
                         /\ UNCHANGED <<state,epoch,memory,slots,alive,closed,unknown,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,validators,buildStopped>>
CancelOrExpire(j) == /\ state[j] = "leased" /\ epoch[j] = 1
                    /\ state' = [state EXCEPT ![j] = "failed"]
                    /\ epoch' = [epoch EXCEPT ![j] = 2]
                    /\ UNCHANGED <<memory,slots,alive,creating,closed,unknown,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,validators,buildStopped>>
Stop(j) == /\ j \in slots /\ j \notin unknown
           /\ closed' = closed \cup {j} /\ alive' = alive \ {j}
           /\ validators' = validators \ {j}
           /\ UNCHANGED <<state,epoch,memory,slots,creating,unknown,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,buildStopped>>
Reclaim(j) == /\ j \in slots
              /\ (EarlyRelease \/ (j \in closed /\ j \notin alive /\ j \notin creating /\ j \notin validators /\ j \notin unknown))
              /\ slots' = slots \ {j}
              /\ UNCHANGED <<state,epoch,memory,alive,creating,closed,unknown,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,validators,buildStopped>>
RetryOOM(j) == /\ state[j] = "failed" /\ j \notin slots /\ memory[j] = 1024
               /\ state' = [state EXCEPT ![j] = "queued"]
               /\ memory' = [memory EXCEPT ![j] = 1536]
               /\ UNCHANGED <<epoch,slots,alive,creating,closed,unknown,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,validators,buildStopped>>
ObserveUnknown(j) == /\ j \in slots /\ unknown' = unknown \cup {j}
                     /\ UNCHANGED <<state,epoch,memory,slots,alive,creating,closed,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,validators,buildStopped>>
ObserveKnown(j) == /\ j \in unknown /\ unknown' = unknown \ {j}
                   /\ UNCHANGED <<state,epoch,memory,slots,alive,creating,closed,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,validators,buildStopped>>
Submit(j,e) == /\ accepted[j] = 0 /\ j \notin alive /\ j \notin creating /\ j \notin validators
               /\ (IgnoreFence \/ (state[j] = "leased" /\ e = epoch[j] /\ j \in slots /\ j \in closed))
               /\ state' = [state EXCEPT ![j] = "review"]
               /\ accepted' = [accepted EXCEPT ![j] = e] /\ pending' = pending \cup {j}
               /\ UNCHANGED <<epoch,memory,slots,alive,creating,closed,unknown,reviewed,reviewHead,head,highest,withdrawn,validators,buildStopped>>
Review(j) == /\ j \in pending /\ j \notin reviewed
             /\ reviewed' = reviewed \cup {j} /\ reviewHead' = [reviewHead EXCEPT ![j] = head]
             /\ UNCHANGED <<state,epoch,memory,slots,alive,creating,closed,unknown,accepted,pending,head,highest,withdrawn,validators,buildStopped>>
Approve(j) == /\ j \in reviewed /\ j \in pending
              /\ (Resurrect \/ ~withdrawn) /\ (OldReview \/ reviewHead[j] = head)
              /\ head' = IF OldReview \/ j > head THEN j ELSE head
              /\ highest' = IF j > highest THEN j ELSE highest
              /\ pending' = pending \ {j}
              /\ UNCHANGED <<state,epoch,memory,slots,alive,creating,closed,unknown,accepted,reviewed,reviewHead,withdrawn,validators,buildStopped>>
Withdraw == /\ ~withdrawn /\ withdrawn' = TRUE /\ head' = 0
            /\ UNCHANGED <<state,epoch,memory,slots,alive,creating,closed,unknown,accepted,pending,reviewed,reviewHead,highest,validators,buildStopped>>
StopBuild(j) == /\ j \in alive /\ j \notin unknown
                /\ alive' = alive \ {j} /\ buildStopped' = buildStopped \cup {j}
                /\ UNCHANGED <<state,epoch,memory,slots,creating,closed,unknown,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,validators>>
StartValidation(j) == /\ j \in slots /\ state[j] = "leased" /\ j \notin validators /\ j \notin closed
                      /\ (OverlapValidation \/ (j \in buildStopped /\ j \notin alive /\ j \notin creating))
                      /\ validators' = validators \cup {j}
                      /\ UNCHANGED <<state,epoch,memory,slots,alive,creating,closed,unknown,accepted,pending,reviewed,reviewHead,head,highest,withdrawn,buildStopped>>
Next == (\E j \in Jobs: Claim(j) \/ StopBuild(j) \/ StartValidation(j) \/ Created(j) \/ CreateSettledAbsent(j) \/ CancelOrExpire(j) \/ Stop(j) \/ Reclaim(j) \/ RetryOOM(j) \/ ObserveUnknown(j) \/ ObserveKnown(j) \/ Review(j) \/ Approve(j) \/ (\E e \in 1..2: Submit(j,e))) \/ Withdraw
Spec == Init /\ [][Next]_vars
MemoryBudget == Used(slots) <= 2048
NoEarlyRelease == alive \cup creating \cup validators \subseteq slots
NoAuthorWithValidator == alive \cap validators = {}
FencedResults == \A j \in Jobs: accepted[j] = 0 \/ accepted[j] = epoch[j]
NoHeadRegression == head = 0 \/ head = highest
NoResurrection == withdrawn => head = 0
=============================================================================
