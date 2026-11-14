--------------------------- MODULE HubJobsRecovery ---------------------------
EXTENDS Naturals, FiniteSets, TLC
\* Source freezing and account admission are separate from HubJobs sandbox slots.
\* Two submissions share an owner with a one-active limit and two attempts.
\* Create/Retry map to Immediate transactions in hub/store.rs. Complete pins the
\* accepted upload version. Source reads and commits are separate actions, so
\* cancellation, source expiry and manual retry may precede an old result.
\* A transient failure includes transport, timeout and scheduler shutdown.
\* Retry availability is conditional on capacity; no user action is assumed fair.
\* Hash/size/identity failures are permanent. Content hashes, bytes, credentials,
\* diagnostics and execution storage limits are outside this model.
CONSTANTS RecoveryEnabled, IgnoreAdmission, RepinSource, IgnoreFence, RetryPermanent
Jobs == {1,2}
Active == {"uploading", "sourceQueued", "sourceLeased", "buildQueued", "review"}
VARIABLES state, attempt, epoch, accepted, frozen, frozenAttempt, failure,
          requests, cancelled, permanent
vars == <<state, attempt, epoch, accepted, frozen, frozenAttempt, failure,
          requests, cancelled, permanent>>
ActiveCount == Cardinality({j \in Jobs: state[j] \in Active})
Init == /\ state = [j \in Jobs |-> "new"]
        /\ attempt = [j \in Jobs |-> 1] /\ epoch = [j \in Jobs |-> 0]
        /\ accepted = [j \in Jobs |-> 0] /\ frozen = [j \in Jobs |-> 0]
        /\ frozenAttempt = [j \in Jobs |-> 0]
        /\ failure = [j \in Jobs |-> "none"]
        /\ requests = {} /\ cancelled = {} /\ permanent = {}
Create(j) == /\ state[j] = "new" /\ ActiveCount < 1
             /\ state' = [state EXCEPT ![j] = "uploading"]
             /\ UNCHANGED <<attempt,epoch,accepted,frozen,frozenAttempt,failure,requests,cancelled,permanent>>
Complete(j) == /\ state[j] = "uploading"
               /\ state' = [state EXCEPT ![j] = "sourceQueued"]
               /\ accepted' = [accepted EXCEPT ![j] = 1]
               /\ UNCHANGED <<attempt,epoch,frozen,frozenAttempt,failure,requests,cancelled,permanent>>
ReadSource(j) == /\ state[j] = "sourceQueued" /\ epoch[j] < 4
                 /\ state' = [state EXCEPT ![j] = "sourceLeased"]
                 /\ epoch' = [epoch EXCEPT ![j] = @ + 1]
                 /\ requests' = requests \cup {<<j, attempt[j], epoch[j]+1,
                          IF RepinSource /\ attempt[j] = 2 THEN 2 ELSE accepted[j]>>}
                 /\ UNCHANGED <<attempt,accepted,frozen,frozenAttempt,failure,cancelled,permanent>>
FailSource(j,cause) == /\ state[j] = "sourceLeased"
                      /\ state' = [state EXCEPT ![j] = "failed"]
                      /\ failure' = [failure EXCEPT ![j] = cause]
                      /\ permanent' = (IF cause = "identity" THEN permanent \cup {j} ELSE permanent)
                      /\ UNCHANGED <<attempt,epoch,accepted,frozen,frozenAttempt,requests,cancelled>>
Retry(j) == /\ state[j] = "failed" /\ attempt[j] < 2
            /\ ((failure[j] = "transient" /\ RecoveryEnabled) \/ RetryPermanent)
            /\ (IgnoreAdmission \/ ActiveCount < 1)
            /\ state' = [state EXCEPT ![j] = "sourceQueued"]
            /\ attempt' = [attempt EXCEPT ![j] = @ + 1]
            /\ epoch' = [epoch EXCEPT ![j] = @ + 1]
            /\ failure' = [failure EXCEPT ![j] = "none"]
            /\ UNCHANGED <<accepted,frozen,frozenAttempt,requests,cancelled,permanent>>
Expire(j) == /\ state[j] = "sourceLeased" /\ epoch[j] < 3
             /\ state' = [state EXCEPT ![j] = "sourceQueued"]
             /\ epoch' = [epoch EXCEPT ![j] = @ + 1]
             /\ UNCHANGED <<attempt,accepted,frozen,frozenAttempt,failure,requests,cancelled,permanent>>
Cancel(j) == /\ state[j] \notin {"new", "cancelled"}
             /\ state' = [state EXCEPT ![j] = "cancelled"]
             /\ epoch' = [epoch EXCEPT ![j] = @ + 1]
             /\ cancelled' = cancelled \cup {j}
             /\ UNCHANGED <<attempt,accepted,frozen,frozenAttempt,failure,requests,permanent>>
CommitSource(r) == LET j == r[1] IN
                  /\ r \in requests /\ frozen[j] = 0
                  /\ (IgnoreFence \/ (state[j] = "sourceLeased" /\ attempt[j] = r[2] /\ epoch[j] = r[3]))
                  /\ state' = [state EXCEPT ![j] = "buildQueued"]
                  /\ frozen' = [frozen EXCEPT ![j] = r[4]]
                  /\ frozenAttempt' = [frozenAttempt EXCEPT ![j] = r[2]]
                  /\ requests' = requests \ {r}
                  /\ UNCHANGED <<attempt,epoch,accepted,failure,cancelled,permanent>>
FinishBuild(j) == /\ state[j] = "buildQueued"
                  /\ state' = [state EXCEPT ![j] = "review"]
                  /\ UNCHANGED <<attempt,epoch,accepted,frozen,frozenAttempt,failure,requests,cancelled,permanent>>
Next == (\E j \in Jobs: Create(j) \/ Complete(j) \/ ReadSource(j) \/ Retry(j) \/ Expire(j) \/ Cancel(j)
                      \/ FinishBuild(j) \/ (\E c \in {"transient","identity"}: FailSource(j,c)))
        \/ (\E r \in requests: CommitSource(r))
Spec == Init /\ [][Next]_vars
AccountLimit == ActiveCount <= 1
FixedAcceptedVersion == \A j \in Jobs: frozen[j] = 0 \/ frozen[j] = accepted[j]
FencedAttempts == \A j \in Jobs: frozenAttempt[j] = 0 \/ frozenAttempt[j] = attempt[j]
NoCancelledRevival == \A j \in cancelled: state[j] = "cancelled"
NoPermanentRetry == \A j \in permanent: state[j] \in {"failed","cancelled"}
SourceRetryAvailable == \A j \in Jobs:
    state[j] = "failed" /\ failure[j] = "transient" /\ attempt[j] < 2 /\ ActiveCount < 1
    => ENABLED Retry(j)
=============================================================================
