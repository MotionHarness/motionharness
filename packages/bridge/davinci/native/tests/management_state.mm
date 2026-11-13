// Exercise the production controller without creating windows, running a CLI,
// or connecting to Resolve. Headless mode is deliberately disabled: it exits
// before the management view's completion and recovery transitions.
#define main hotion_status_program_main
#include "../status.mm"
#undef main

@interface StateProbe : ManagementController
@property(nonatomic, strong) NSMutableArray<NSDictionary*>* calls;
@property(nonatomic, copy) NSString* shownMessage;
@property(nonatomic) BOOL quitRequested;
@property(nonatomic) NSUInteger directoryChoices;
@end

@implementation StateProbe
- (void)invoke:(NSString*)action request:(NSDictionary*)request {
  self.lastCommand = action;
  [self.calls addObject:@{@"action":action, @"request":[request copy]}];
}
- (void)show:(NSString*)message { self.shownMessage = message; }
- (void)quit { self.quitRequested = YES; }
- (void)chooseDirectory:(BOOL)duplicate { if (duplicate) self.directoryChoices++; }
@end

@interface LegacyStatusProbe : StatusController
@property(nonatomic,strong) NSMutableArray<NSDictionary*>* calls;
@property(nonatomic,copy) NSString* shownMessage;
@property(nonatomic) BOOL quitRequested;
@end
@implementation LegacyStatusProbe
- (void)invoke:(NSString*)action request:(NSDictionary*)request { [self.calls addObject:@{@"action":action,@"request":[request copy]}]; }
- (void)show:(NSString*)message { self.shownMessage=message; }
- (void)quit { self.quitRequested=YES; }
@end

// Minimal view doubles exercise real show/layout dispatch without creating
// an NSWindow or bringing an application to the foreground.
@interface LayoutViewProbe : NSObject
@property(nonatomic) NSRect frame;
@property(nonatomic, copy) NSString* stringValue;
@property(nonatomic) NSUInteger frameWrites;
- (NSRect)frameRectForContentRect:(NSRect)content;
- (void)setFrame:(NSRect)frame display:(BOOL)display;
- (NSScreen*)screen;
@end
@implementation LayoutViewProbe
- (NSRect)frameRectForContentRect:(NSRect)content { return content; }
- (void)setFrame:(NSRect)frame display:(BOOL)display { (void)display; self.frame = frame; self.frameWrites++; }
- (NSScreen*)screen { return nil; }
@end

namespace {
void check(bool condition, const char* message) {
  if (!condition) { fprintf(stderr, "Management state failed: %s\n", message); exit(1); }
}

NSDictionary* selection(NSString* media = @"media") {
  return @{@"scope":@{@"databaseId":@"database",@"projectId":@"project"},
    @"timelineId":@"timeline",@"itemId":@"item",@"mediaPoolItemId":media,
    @"bindingId":@"binding",@"sourceId":@"source",@"artifactId":@"artifact"};
}

NSDictionary* context(NSDictionary* target, BOOL present = YES, NSDictionary* active = nil, NSDictionary* taskScope = nil) {
  const BOOL busy = active != nil;
  return @{@"selection":target,@"title":@"Editable source",@"status":present ? @"linked" : @"source-missing",
    @"message":present ? @"可以编辑工程" : @"找不到源工程",@"scopeLabel":@"当前工程的素材引用",@"history":@[],
    @"activeTask":active ?: NSNull.null,
    @"activeTaskScope":active ? (taskScope ?: @{@"kind":@"selected-binding",@"canControl":@YES,@"bindingIds":@[@"binding"],@"message":@"当前所选素材任务"}) : NSNull.null,
    @"actions":@{@"edit":@{@"enabled":@(present)},@"update":@{@"enabled":@(present && !busy)},
      @"restore":@{@"enabled":@(!busy)},@"duplicate":@{@"enabled":@(present && !busy)},
      @"relink":@{@"enabled":@(!busy)},@"repairAssociation":@{@"enabled":@(!busy)}}};
}

StateProbe* controller(BOOL present = YES) {
  StateProbe* probe = [StateProbe new];
  probe.calls = [NSMutableArray new];
  probe.action = @"manage";
  probe.request = [@{@"selection":selection(),@"workspace":@"/isolated-workspace"} mutableCopy];
  probe.headless = NO;
  probe.hidden = NO;
  probe.lastCommand = @"entry-inspect";
  [probe received:context(selection(), present)];
  check(!probe.busy && !probe.uncertain && !probe.panel, "fixture starts ready without a panel");
  return probe;
}

NSDictionary* last(StateProbe* probe) { return probe.calls.lastObject; }

void expectAction(StateProbe* probe, NSString* action) {
  check([last(probe)[@"action"] isEqual:action], "unexpected CLI action");
}

void independentCopyLoadsInstancesOnlyOnClick() {
  StateProbe* probe = controller();
  NSMutableDictionary* target = [selection() mutableCopy];
  [target removeObjectForKey:@"timelineId"]; [target removeObjectForKey:@"itemId"];
  target[@"path"] = @"/bridge/render.mov";
  probe.sidebarMore = YES; probe.request[@"selection"] = target;
  NSMutableDictionary* initial = [context(target) mutableCopy];
  initial[@"instancesLoaded"] = @NO; initial[@"instances"] = @[];
  probe.lastCommand = @"entry-inspect"; [probe received:initial];
  check(probe.calls.count == 0, "opening More scanned timeline instances");
  [probe duplicate:nil];
  expectAction(probe, @"entry-inspect");
  check([last(probe)[@"request"][@"includeInstances"] boolValue] && probe.choosingDuplicate,
    "explicit copy did not request instance choices");
  check([last(probe)[@"request"][@"selection"] isEqual:target], "copy lookup changed the bound media");
  check(probe.directoryChoices == 0, "copy chose a directory before fixing the instance");
  NSMutableDictionary* choices = [initial mutableCopy];
  choices[@"instancesLoaded"] = @YES;
  choices[@"instances"] = @[@{@"timelineId":@"timeline-copy", @"itemId":@"clip-copy", @"mediaPoolItemId":@"media"}];
  [probe received:choices];
  check(probe.directoryChoices == 1 && !probe.choosingDuplicate, "copy lookup did not continue to the directory picker");
  check([probe.duplicateSelection[@"itemId"] isEqual:@"clip-copy"] && [probe.duplicateSelection[@"bindingId"] isEqual:@"binding"],
    "copy lookup lost the original binding or chosen instance");
}

void timeoutThenFailed() {
  StateProbe* probe = controller();
  [probe primary:@"update"];
  NSDictionary* submitted = last(probe)[@"request"];
  check([submitted[@"selection"] isEqual:selection()], "update lost its captured target");
  check(asString(submitted[@"idempotencyKey"]).length > 0, "update needs an idempotency key");
  [probe primary:@"update"];
  check(probe.calls.count == 1, "repeat click submitted another update");
  [probe received:failure(@"OUTCOME_UNKNOWN", @"请求超时")];
  check(probe.uncertain && !probe.busy, "lost acknowledgement did not lock mutations");
  [probe primary:@"update"];
  check(probe.calls.count == 1, "uncertain request allowed another update");
  [probe checkTask:nil];
  expectAction(probe, @"task");
  check([last(probe)[@"request"][@"idempotencyKey"] isEqual:submitted[@"idempotencyKey"]], "lookup changed request key");
  [probe received:@{@"id":@"task-one",@"phase":@"failed",@"operation":@"update",@"error":@{@"message":@"源工程发生变化"}}];
  expectAction(probe, @"entry-inspect");
  check(!probe.uncertain && probe.busy && !probe.taskId && !probe.submission, "known failure left the request locked");
  [probe received:context(selection())];
  check(!probe.busy && [probe available:@"update"] && probe.failed, "failed task did not restore fresh capabilities");
  check([probe.shownMessage isEqual:@"源工程发生变化"], "fresh context hid the task error");
}

void existingTaskFailure() {
  StateProbe* probe = controller();
  [probe begin];
  [probe received:context(selection(), YES, @{@"id":@"existing",@"phase":@"rendering"})];
  check(probe.busy && ![probe available:@"update"], "existing task was not observed");
  probe.lastCommand = @"task";
  [probe received:@{@"id":@"existing",@"phase":@"failed",@"error":@"素材已离线"}];
  expectAction(probe, @"entry-inspect");
  [probe received:context(selection())];
  check(!probe.busy && !probe.uncertain && [probe available:@"update"], "old busy capabilities survived failure");
  check([probe.shownMessage isEqual:@"素材已离线"], "string task error disappeared");
}

void missingAcknowledgement() {
  StateProbe* probe = controller();
  [probe primary:@"update"];
  [probe received:failure(@"OUTCOME_UNKNOWN", @"请求超时")];
  [probe checkTask:nil];
  [probe received:failure(@"TASK_MISSING", @"没有找到任务")];
  check(!probe.uncertain && !probe.busy && !probe.submission, "confirmed absent task remained uncertain");
  [probe refresh:nil];
  expectAction(probe, @"entry-inspect");
}

void existingUnknownRecovery() {
  StateProbe* probe = controller();
  [probe begin];
  [probe received:context(selection(), YES, @{@"id":@"unknown",@"phase":@"outcome-unknown",@"error":@{@"message":@"等待核实"}})];
  check(probe.uncertain && probe.recoveryNeeded && !probe.busy, "initial unknown task lost recovery state");
  [probe checkTask:nil];
  expectAction(probe, @"recover");
  check([last(probe)[@"request"][@"taskId"] isEqual:@"unknown"] && [last(probe)[@"request"][@"action"] isEqual:@"check"], "recovery changed task or performed an unconfirmed resume");
  [probe received:@{@"id":@"unknown",@"phase":@"completed",@"operation":@"update",@"results":@[]}];
  expectAction(probe, @"entry-inspect");
  check(!probe.uncertain && !probe.recoveryNeeded, "confirmed completion retained unknown flags");
  check(!asDictionary(last(probe)[@"request"][@"selection"])[@"artifactId"], "completion retained stale artifact identity");
}

void relinkReceiptRecovery() {
  StateProbe* probe = controller(NO);
  NSDictionary* confirmed = @{@"sourceId":@"source",@"projectPath":@"/new-source",@"expectedRevision":@4,
    @"expectedContentVersion":@"content",@"idempotencyKey":@"same-confirmation",@"selection":selection(),@"workspace":@"/isolated-workspace"};
  probe.submission = confirmed;
  probe.submissionCommand = @"relink";
  probe.mutationPending = YES;
  probe.lastCommand = @"relink";
  [probe setWorking:YES message:@"正在提交"];
  [probe received:failure(@"OUTCOME_UNKNOWN", @"请求超时")];
  [probe checkTask:nil];
  expectAction(probe, @"relink");
  check([last(probe)[@"request"] isEqual:confirmed], "synchronous receipt recovery changed the confirmed request");
  [probe received:@{@"source":@{@"id":@"source",@"revision":@5}}];
  expectAction(probe, @"entry-inspect");
  check(!probe.uncertain && !probe.submission && !probe.submissionCommand, "relink did not clear recovered request");
  [probe received:context(selection())];
  check([probe available:@"edit"] && [probe available:@"update"] && !probe.busy, "source repair retained missing-source capabilities");
  check([probe.shownMessage isEqual:@"源工程位置已更新"], "source repair success was hidden by refresh");
}

NSDictionary* relinkValidationError(NSString* code, NSString* stage, id retryable, NSString* message) {
  return @{@"ok":@NO,@"error":@{@"code":code,@"stage":stage,@"retryable":retryable,@"message":message,
    @"details":@{},@"nextStep":@"重新读取 inspect / timeline，并使用新的预期版本和幂等键提交；结果不明时先 recover 核对。"}};
}
StateProbe* pendingRelink() {
  StateProbe* probe = controller(NO);
  probe.submission = @{@"sourceId":@"source",@"projectPath":@"/new-source",@"expectedRevision":@4,
    @"expectedContentVersion":@"content",@"idempotencyKey":@"same-confirmation",@"selection":selection(),@"workspace":@"/isolated-workspace"};
  probe.submissionCommand = @"relink"; probe.mutationPending = YES; probe.lastCommand = @"relink";
  [probe setWorking:YES message:@"正在提交"]; return probe;
}
void relinkValidationRefusalAllowsFreshPreparation() {
  for (NSDictionary* error in @[
    relinkValidationError(@"VERSION_CONFLICT",@"validation",@NO,@"源定位版本已改变。"),
    relinkValidationError(@"VERSION_CONFLICT",@"validation",@NO,@"所点击片段的原生身份已改变，未使用后来的选择。"),
    relinkValidationError(@"BINDING_CONFLICT",@"validation",@NO,@"该工程位置属于另一个源。")
  ]) {
    StateProbe* probe = pendingRelink(); [probe received:error];
    expectAction(probe,@"entry-inspect");
    check(!probe.uncertain && !probe.recoveryNeeded && !probe.mutationPending && !probe.submission && !probe.submissionCommand,
      "confirmed pre-write relink refusal retained an impossible receipt retry");
    check([last(probe)[@"request"][@"selection"][@"itemId"] isEqual:@"item"], "relink refusal switched native target");
    [probe received:context(selection(),NO)];
    check(!probe.busy && [probe available:@"relink"] && probe.failed, "source conflict did not permit a fresh directory selection");
    check([probe.shownMessage isEqual:error[@"error"][@"message"]], "fresh source context hid the validation rejection");
    [probe prepare:@"relink" extra:@{@"projectPath":@"/different-source"}]; expectAction(probe,@"entry-prepare");
    check(!probe.mutationPending && !probe.submission, "new directory preparation silently submitted a relink");
  }
}
void ambiguousRelinkErrorsKeepTheExactReceiptRequest() {
  for (NSDictionary* error in @[
    failure(@"OUTCOME_UNKNOWN",@"等待超时"), failure(@"VERSION_CONFLICT",@"缺少验证阶段"),
    relinkValidationError(@"VERSION_CONFLICT",@"resolve",@NO,@"无法读取身份"),
    relinkValidationError(@"VERSION_CONFLICT",@"storage",@NO,@"无法读取清单"),
    relinkValidationError(@"INTERNAL_ERROR",@"validation",@NO,@"读取失败"),
    relinkValidationError(@"PROCESS_TIMEOUT",@"validation",@NO,@"读取超时"),
    relinkValidationError(@"PERMISSION_DENIED",@"storage",@NO,@"读取失败"),
    relinkValidationError(@"VERSION_CONFLICT",@"validation",@YES,@"等待重试"),
    relinkValidationError(@"VERSION_CONFLICT",@"validation",@0,@"无类型保证")
  ]) {
    StateProbe* probe = pendingRelink(); NSDictionary* original = probe.submission;
    [probe received:error];
    check(probe.uncertain && probe.mutationPending && [probe.submission isEqual:original] && probe.calls.count == 0,
      "ambiguous relink error unlocked mutations or refreshed before receipt recovery");
    [probe checkTask:nil]; expectAction(probe,@"relink");
    check([last(probe)[@"request"] isEqual:original], "ambiguous relink retry lost its original receipt request");
  }
  StateProbe* priorUnknown = pendingRelink(); NSDictionary* original = priorUnknown.submission;
  [priorUnknown received:failure(@"OUTCOME_UNKNOWN",@"等待超时")]; [priorUnknown checkTask:nil];
  [priorUnknown received:relinkValidationError(@"VERSION_CONFLICT",@"validation",@NO,@"源定位版本已改变。")];
  check(priorUnknown.uncertain && [priorUnknown.submission isEqual:original], "later validation error erased an earlier unknown outcome");
}
void recoveryContinuesKnownTask() {
  for (NSString* phase in @[@"queued", @"rendering"]) {
    StateProbe* probe = controller();
    [probe begin];
    [probe received:context(selection(), YES, @{@"id":@"recovering",@"phase":@"outcome-unknown"})];
    [probe checkTask:nil];
    expectAction(probe, @"recover");
    [probe received:@{@"id":@"recovering",@"phase":phase,@"operation":@"update"}];
    check(probe.busy && !probe.finished && !probe.uncertain && !probe.recoveryNeeded,
      "recovery into an active phase retained the unknown lock");
    check([probe.taskId isEqual:@"recovering"] && !probe.cancelRequested,
      "recovery lost the known task needed for cancellation");
    const auto calls = probe.calls.count;
    [probe primary:@"update"];
    check(probe.calls.count == calls, "an active recovered task accepted another update");
  }
}

void independentTargetRefresh() {
  for (BOOL sameItem : {YES, NO}) {
    StateProbe* probe = controller();
    probe.lastCommand = @"task";
    [probe setWorking:YES message:@"复制中"];
    NSDictionary* result = @{@"independent":@YES,@"applied":@YES,
      @"item":@{@"id":sameItem ? @"item" : @"unrelated-item",@"timelineId":@"timeline"},
      @"actual":@{@"scope":selection()[@"scope"],@"mediaPoolItemId":@"new-media"}};
    [probe received:@{@"id":@"copy-task",@"phase":@"completed",@"operation":@"duplicate",@"results":@[result]}];
    expectAction(probe, @"entry-inspect");
    NSDictionary* selected = last(probe)[@"request"][@"selection"];
    check([selected[@"mediaPoolItemId"] isEqual:sameItem ? @"new-media" : @"media"], "duplicate switched the wrong instance identity");
    check([selected[@"itemId"] isEqual:@"item"] && [selected[@"timelineId"] isEqual:@"timeline"], "duplicate changed stable timeline identity");
    check(!selected[@"bindingId"] && !selected[@"sourceId"] && !selected[@"artifactId"], "duplicate retained old binding identity");
  }
}

void prepareKeepsTargetAndNoMutation() {
  StateProbe* probe = controller();
  [probe prepare:@"repair-association" extra:@{}];
  expectAction(probe, @"entry-prepare");
  check([last(probe)[@"request"][@"selection"] isEqual:selection()], "repair preflight lost its fixed target");
  check(!probe.mutationPending && !probe.submission, "prepare itself submitted a mutation");
  [probe prepare:@"duplicate" extra:@{@"projectPath":@"/another-copy"}];
  check(probe.calls.count == 1, "preflight allowed a second concurrent request");
  [probe received:failure(@"VERSION_CONFLICT", @"所选片段已改变")];
  check(!probe.busy && !probe.uncertain && !probe.submission, "read-only conflict invented an accepted mutation");
}

void refreshFailureCannotReuseStaleTarget() {
  for (BOOL copied : {NO, YES}) {
    StateProbe* probe = controller();
    if (copied) {
      probe.lastCommand = @"task";
      [probe received:@{@"id":@"copy-task",@"phase":@"completed",@"operation":@"duplicate",@"results":@[
        @{@"independent":@YES,@"applied":@YES,@"item":@{@"id":@"item",@"timelineId":@"timeline"},
          @"actual":@{@"scope":selection()[@"scope"],@"mediaPoolItemId":@"new-media"}}]}];
    } else [probe refresh:nil];
    expectAction(probe, @"entry-inspect");
    [probe received:failure(@"RESOLVE_UNAVAILABLE", @"达芬奇暂未连接")];
    check(!probe.busy && !probe.uncertain && ![probe available:@"edit"] && ![probe available:@"update"],
      "failed refresh restored capabilities from an earlier context");
    NSString* expectedMedia = copied ? @"new-media" : @"media";
    check([asDictionary([probe selectionRequest][@"selection"])[@"mediaPoolItemId"] isEqual:expectedMedia],
      "failed refresh restored a pre-duplicate media target");
    const auto calls = probe.calls.count;
    [probe primary:@"update"];
    check(probe.calls.count == calls, "failed refresh allowed an update with stale capabilities");
    [probe refresh:nil];
    expectAction(probe, @"entry-inspect");
    check([last(probe)[@"request"][@"selection"][@"mediaPoolItemId"] isEqual:expectedMedia],
      "retry drifted from the captured target");
    [probe received:context(selection(expectedMedia))];
    check(!probe.busy && [probe available:@"update"], "successful refresh did not restore capabilities");
  }
}

void refreshAdoptsOnlyCurrentArtifactVersion() {
  StateProbe* probe = controller();
  [probe refresh:nil];
  expectAction(probe, @"entry-inspect");
  NSMutableDictionary* stable = [selection() mutableCopy];
  [stable removeObjectForKey:@"artifactId"];
  check([last(probe)[@"request"][@"selection"] isEqual:stable],
    "read-only refresh pinned an obsolete artifact or discarded stable target identity");
  NSMutableDictionary* current = [selection() mutableCopy];
  current[@"artifactId"] = @"artifact-updated-by-agent";
  [probe received:context(current)];
  [probe primary:@"update"];
  expectAction(probe, @"update");
  check([last(probe)[@"request"][@"selection"] isEqual:current],
    "update did not pin the freshly inspected artifact");

  StateProbe* prepare = controller();
  [prepare refresh:nil];
  [prepare received:context(current)];
  [prepare prepare:@"restore" extra:@{@"artifactId":@"historical-artifact"}];
  expectAction(prepare, @"entry-prepare");
  check([last(prepare)[@"request"][@"selection"] isEqual:current],
    "operation preparation did not pin the freshly inspected target");
  check([last(prepare)[@"request"][@"artifactId"] isEqual:@"historical-artifact"],
    "target refresh changed the explicitly chosen historical version");
}

void closedPendingWindowKeepsTask() {
  StateProbe* probe = controller();
  [probe primary:@"update"];
  NSWindow* absentWindow = probe.panel;
  [probe windowShouldClose:absentWindow];
  check(probe.hidden && !probe.quitRequested, "closing pending management discarded the accepted request");
  probe.lastCommand = @"task";
  [probe received:@{@"id":@"closing-task",@"phase":@"completed",@"operation":@"update",@"results":@[]}];
  check(probe.quitRequested, "hidden terminal status process did not finish");
}
NSDictionary* observingScope(BOOL multiple = NO) {
  return @{@"kind":multiple ? @"multiple-targets" : @"other-targets",@"canControl":@NO,
    @"bindingIds":multiple ? @[@"binding",@"other"] : @[@"other"],
    @"message":multiple ? @"此任务涉及 2 个素材" : @"同源其他目标任务"};
}
void observedTasksNeverClaimSelectedCompletion() {
  for (BOOL multiple : {NO, YES}) for (NSString* phase in @[@"completed",@"cancelled",@"failed"]) {
    StateProbe* probe=controller(); [probe begin];
    NSDictionary* active=@{@"id":@"other-task",@"phase":@"rendering",@"operation":multiple ? @"sync" : @"update"};
    [probe received:context(selection(),YES,active,observingScope(multiple))];
    check(probe.observingOnly && probe.busy && !probe.mutationPending,"other task became a selected mutation");
    [probe cancelTask]; check(!probe.cancelRequested,"selected panel cancelled an observed task");
    probe.lastCommand=@"task";
    [probe received:@{@"id":@"other-task",@"phase":phase,@"operation":multiple ? @"sync" : @"update",
      @"results":@[@{@"bindingId":@"other",@"artifactId":@"other-video",@"applied":@YES}]}];
    expectAction(probe,@"entry-inspect");
    NSMutableDictionary* expected=[selection() mutableCopy];[expected removeObjectForKey:@"artifactId"];
    check([last(probe)[@"request"][@"selection"] isEqual:expected],"other task completion changed selected identity");
    check(!probe.completedMessage && !probe.observingOnly && !probe.taskId,"observed completion retained another task success");
    [probe received:context(selection())];
    check(!probe.busy && [probe available:@"update"],"observed terminal task did not restore selected actions");
    check([probe.shownMessage isEqual:@"可以编辑工程"],"another task falsely reported selected video updated");
  }
}
void observedUnknownAllowsOnlyFreshInspection() {
  for (NSDictionary* scope in @[observingScope(),observingScope(YES),@{}]) {
    StateProbe* probe=controller();[probe begin];
    [probe received:context(selection(),YES,@{@"id":@"unknown-other",@"phase":@"outcome-unknown",@"operation":@"sync"},scope)];
    check(probe.observingOnly && probe.uncertain && !probe.recoveryNeeded && !probe.busy,"observed unknown gained recovery permission");
    const auto before=probe.calls.count;
    [probe cancelTask];[probe checkTask:nil];[probe resumeTask:nil];[probe primary:@"update"];
    check(probe.calls.count==before && !probe.cancelRequested,"observed unknown was controlled from selected clip");
    [probe refresh:nil];expectAction(probe,@"entry-inspect");
    check(!probe.observingOnly && !probe.uncertain && !probe.taskId,"refresh retained observed task authority");
    [probe received:context(selection())];check([probe available:@"update"] && !probe.busy,"selected target stayed blocked");
  }
}
void hiddenRenderObservationDoesNotReportAppliedVideo() {
  StateProbe* probe=controller();[probe begin];
  [probe received:context(selection(),YES,@{@"id":@"render-only",@"phase":@"rendering",@"operation":@"render"},observingScope())];
  [probe windowShouldClose:probe.panel];check(probe.hidden && !probe.quitRequested,"hidden observer abandoned task");
  probe.lastCommand=@"task";
  [probe received:@{@"id":@"render-only",@"phase":@"completed",@"operation":@"render",@"results":@[]}];
  check(probe.quitRequested,"hidden terminal observer remained idle");
  check(![asString(probe.finalResponse[@"statusMessage"]) containsString:@"更新完成"]
    && ![asString(probe.finalResponse[@"statusMessage"]) containsString:@"画面已更新"],"render-only completion claimed native application");
}
NSMutableDictionary* legacyRequest(NSString* action) {
  return [@{@"action":action,@"workspaceKey":@"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",@"sourceId":@"source",@"bindingId":@"binding",@"workspace":@"/isolated-workspace",@"clicked":@{@"projectId":@"project",@"timelineId":@"timeline",@"itemId":@"item"}} mutableCopy];
}
NSDictionary* legacyResolved(NSString* action, NSDictionary* target) {
  return @{@"resolved":@YES,@"action":action,@"request":[action isEqual:@"edit"] ? @{@"selection":target,@"bindingId":@"binding"} : @{@"selection":target}};
}
void legacyEditResolvesBeforeOpening() {
  LegacyStatusProbe* p=[LegacyStatusProbe new];p.calls=[NSMutableArray new];p.action=@"legacy";p.request=legacyRequest(@"edit");
  [p begin];check(p.calls.count==1 && [p.calls[0][@"action"] isEqual:@"legacy-entry"],"legacy edit skipped identity resolution");
  [p received:legacyResolved(@"edit",selection())];
  check(p.calls.count==2 && [p.calls[1][@"action"] isEqual:@"edit"],"legacy edit did not reach normal edit route");
  check([p.calls[1][@"request"][@"selection"] isEqual:selection()] && [p.calls[1][@"request"][@"workspace"] isEqual:@"/isolated-workspace"],"legacy edit lost captured identity or workspace");
  check(!p.calls[1][@"request"][@"workspaceKey"] && !p.calls[1][@"request"][@"clicked"],"legacy fields leaked into edit schema");
}
void legacyMoreReachesMissingSourceManagement() {
  StateProbe* p=[StateProbe new];p.calls=[NSMutableArray new];p.action=@"legacy";p.request=legacyRequest(@"more");
  [p begin];expectAction(p,@"legacy-entry");
  [p received:legacyResolved(@"manage",selection())];expectAction(p,@"entry-inspect");
  NSMutableDictionary* expected=[selection() mutableCopy];[expected removeObjectForKey:@"artifactId"];
  check(p.calls.count==2 && [p.request[@"selection"] isEqual:expected],"legacy more lost pinned target");
  [p received:context(selection(),NO)];
  check(!p.busy && [p available:@"relink"] && ![p available:@"edit"],"legacy more cannot recover missing source");
  check([p.action isEqual:@"manage"] && !p.panel,"legacy more did not reuse management controller");
}
void legacyChangedClickFailsClosed() {
  for (NSString* field in @[@"projectId",@"timelineId",@"itemId",@"bindingId",@"sourceId"]) {
    StateProbe* p=[StateProbe new];p.calls=[NSMutableArray new];p.action=@"legacy";p.request=legacyRequest(@"more");[p begin];
    NSMutableDictionary* changed=[selection() mutableCopy];
    if ([field isEqual:@"projectId"]) { NSMutableDictionary* scope=[changed[@"scope"] mutableCopy];scope[@"projectId"]=@"other-project";changed[@"scope"]=scope; }
    else changed[field]=@"other";
    [p received:legacyResolved(@"manage",changed)];
    check(p.calls.count==1 && p.failed,"legacy mismatch dispatched another operation");
    check([asDictionary(p.finalResponse[@"error"])[@"code"] isEqual:@"INVALID_RESPONSE"],"legacy mismatch hid identity error");
    check([p.action isEqual:@"legacy"] && !p.request[@"selection"],"legacy mismatch adopted changed target");
  }
  LegacyStatusProbe* missing=[LegacyStatusProbe new];missing.calls=[NSMutableArray new];missing.action=@"legacy";missing.request=legacyRequest(@"edit");[missing.request removeObjectForKey:@"clicked"];
  [missing begin];check(missing.failed && missing.calls.count==0,"missing clicked identity reached CLI");
  LegacyStatusProbe* rejected=[LegacyStatusProbe new];rejected.calls=[NSMutableArray new];rejected.action=@"legacy";rejected.request=legacyRequest(@"edit");[rejected begin];
  [rejected received:failure(@"VERSION_CONFLICT",@"点击旧入口后所选实例已改变")];
  check(rejected.failed && rejected.calls.count==1 && [rejected.action isEqual:@"legacy"],"click conflict opened another source");
}
StateProbe* reviewController() {
  StateProbe* probe = [StateProbe new]; probe.calls = [NSMutableArray new]; probe.action = @"manage";
  probe.config = @{@"ofxSelectionReviewProtocol":@1};
  probe.request = [@{@"captureSelection":@YES, @"entryWindowId":@"5C25B0D5-4B17-45B8-B6EC-77D619D1EB6B", @"workspace":@"/isolated-workspace"} mutableCopy];
  return probe;
}
void failedTaskRecordKeepsTerminalRecovery() {
  // Same public task shape as the real proxy rejection: a failed job with its
  // own error, request, progress and validation journal, not failure(...).
  NSDictionary* job = @{@"id":@"task-proxy-rejection",@"taskId":@"task-proxy-rejection",@"operation":@"update",
    @"request":@{@"bindingId":@"binding",@"idempotencyKey":@"proxy-request"},@"phase":@"failed",
    @"cancelRequested":@NO,@"progress":@{@"completed":@0,@"total":@1,@"stage":@"failed"},@"results":@[],
    @"journal":@{@"validationTarget":@"binding"},
    @"error":@{@"code":@"PROXY_UNSUPPORTED",@"message":@"素材已关联代理，当前自动替换路径尚未验收。",
      @"stage":@"validation",@"retryable":@NO,@"details":@{},@"nextStep":@"检查请求参数并重试。"}};
  for (NSDictionary* response in @[job,@{@"ok":@YES,@"result":job},@{@"ok":@YES,@"data":job}]) {
    check(!responseOperationError(response), "task error was mistaken for a command failure");
    StateProbe* probe = controller(); [probe primary:@"update"];
    // A prior query timeout must also unlock once the actual failed job arrives.
    [probe received:failure(@"OUTCOME_UNKNOWN",@"等待超时")]; [probe checkTask:nil];
    [probe received:response];
    expectAction(probe,@"entry-inspect");
    check(!probe.uncertain && !probe.recoveryNeeded && !probe.mutationPending && !probe.taskId && !probe.submission,
      "confirmed terminal failure stayed in uncertain recovery");
    check([last(probe)[@"request"][@"selection"][@"mediaPoolItemId"] isEqual:@"media"], "terminal refresh lost its fixed target");
    [probe received:context(selection())];
    check(!probe.busy && [probe available:@"edit"] && [probe available:@"update"] && probe.failed,
      "fresh capabilities were not restored after the failed task");
    check([probe.shownMessage isEqual:job[@"error"][@"message"]], "terminal refresh hid the proxy rejection");
    const NSUInteger before = probe.calls.count; [probe refresh:nil];
    check(probe.calls.count == before + 1 && [last(probe)[@"action"] isEqual:@"entry-inspect"], "failed task cannot be refreshed after proxy removal");
  }
  check(responseOperationError(@{@"ok":@NO,@"result":job,@"error":@{@"code":@"PROCESS_FAILED"}}) != nil,
    "an actual command failure was mistaken for a terminal task");
}
void managementEditRequiresConfirmedMatchingSource() {
  for (BOOL reused : {NO, YES}) {
    StateProbe* probe = controller(); [probe primary:@"edit"];
    check([probe.shownMessage isEqual:@"正在打开工程…"] && !probe.finished, "sending edit prematurely claimed the editor opened");
    const NSUInteger calls = probe.calls.count;
    NSDictionary* fixed = [probe.request[@"selection"] copy];
    [probe received:@{@"ok":@YES, @"result":@{@"opened":@YES,@"sourceId":@"source",@"reused":@(reused)}}];
    check(!probe.failed && probe.finished && !probe.busy && [probe.shownMessage isEqual:@"已打开编辑器"], "confirmed edit fell back to a generic receipt");
    check([probe.request[@"selection"] isEqual:fixed] && probe.calls.count == calls, "confirmed edit changed target or submitted another request");
  }
  for (NSDictionary* response in @[
    failure(@"BUILD_FAILED", @"工程无法打开"),
    @{@"opened":@NO,@"sourceId":@"source"}, @{@"opened":@1,@"sourceId":@"source"},
    @{@"ok":@YES}, @{@"opened":@YES}, @{@"opened":@YES,@"sourceId":@"other-source"},
    @{@"ok":@NO,@"opened":@YES,@"sourceId":@"source"}
  ]) {
    StateProbe* probe = controller(); [probe primary:@"edit"];
    const NSUInteger calls = probe.calls.count;
    [probe received:response];
    check(probe.failed && ![probe.shownMessage isEqual:@"已打开编辑器"], "unconfirmed or failed edit claimed success");
    check([probe.request[@"selection"] isEqual:selection()] && probe.calls.count == calls, "unconfirmed edit redirected the fixed selection");
  }
}
void reviewCapturesOnceThenPinsEveryAction() {
  for (NSString* operation in @[@"edit", @"update"]) {
    StateProbe* probe = reviewController(); [probe begin];
    check(probe.calls.count == 1 && [last(probe)[@"action"] isEqual:@"entry-inspect"], "review opening dispatched a mutation");
    check([last(probe)[@"request"] isEqual:@{@"currentSelection":@YES,@"workspace":@"/isolated-workspace"}], "capture request leaked window identity or a target");
    check([probe.shownMessage containsString:@"核对工程"] && ![probe available:@"edit"], "capture skipped the user review prompt");
    [probe begin]; [probe primary:@"update"];
    check(probe.calls.count == 1, "repeat capture queued another read or mutation");
    [probe received:context(selection())];
    check(probe.calls.count == 1 && !probe.busy && !probe.failed, "capture automatically opened or updated the source");
    check(!probe.request[@"captureSelection"] && !probe.request[@"entryWindowId"] && [probe.request[@"selection"] isEqual:selection()], "capture did not freeze its result");
    [probe refresh:nil];
    NSMutableDictionary* expected = [selection() mutableCopy]; [expected removeObjectForKey:@"artifactId"];
    check([last(probe)[@"request"] isEqual:@{@"selection":expected,@"workspace":@"/isolated-workspace"}], "refresh followed a later UI selection");
    [probe received:context(selection())]; [probe primary:operation];
    expectAction(probe, operation);
    check([last(probe)[@"request"][@"selection"] isEqual:selection()] && !last(probe)[@"request"][@"entryWindowId"], "explicit action lost the reviewed target");
  }
}
void reviewFailureAndIncompleteContextNeverEnableActions() {
  for (NSDictionary* response in @[
    failure(@"SELECTION_UNAVAILABLE", @"请只选中一个片段"),
    failure(@"VERSION_CONFLICT", @"读取期间选择已改变"),
    @{}, context(@{}),
    @{@"selection":selection(),@"title":@"Title",@"scopeLabel":@"Scope",@"actions":@{@"edit":@{@"enabled":@YES}}},
    @{@"selection":selection(),@"actions":@{@"edit":@{@"enabled":@YES},@"update":@{@"enabled":@YES}}}
  ]) {
    StateProbe* probe = reviewController(); [probe begin]; [probe received:response];
    check(probe.failed && !probe.busy && ![probe available:@"edit"] && ![probe available:@"update"], "capture failure enabled actions");
    [probe primary:@"edit"]; [probe primary:@"update"]; [probe refresh:nil];
    check(probe.calls.count == 1, "failed initial capture silently followed a later selection");
  }
  StateProbe* changed = reviewController(); [changed begin]; [changed received:context(selection())]; [changed refresh:nil];
  [changed received:context(selection(@"other-media"))];
  check(changed.failed && ![changed available:@"edit"] && [changed.request[@"selection"][@"mediaPoolItemId"] isEqual:@"media"], "refresh adopted a different native target");
}
void reviewProtocolRejectsMixedAuthority() {
  StateProbe* probe = reviewController();
  check(!selectionReviewError(probe.config, @"manage", probe.request), "valid review request was refused");
  check([asDictionary(selectionReviewError(@{}, @"manage", probe.request)[@"error"])[@"code"] isEqual:@"INSTALL_INCOMPATIBLE"], "legacy config accepted review requests");
  for (NSString* key in @[@"selection",@"ofxSource",@"bindingId",@"sourceId",@"idempotencyKey",@"currentSelection",@"clicked",@"taskId"]) {
    NSMutableDictionary* mixed = [probe.request mutableCopy]; mixed[key] = @{};
    check(selectionReviewError(probe.config, @"manage", mixed).count > 0, "review accepted mixed authority");
  }
  for (id value in @[@NO,@1,@"true",NSNull.null]) {
    NSMutableDictionary* invalid = [probe.request mutableCopy]; invalid[@"captureSelection"] = value;
    check(selectionReviewError(probe.config, @"manage", invalid).count > 0, "review accepted a non-boolean capture flag");
  }
  check(selectionReviewError(probe.config, @"edit", probe.request).count > 0, "capture allowed automatic edit");
  NSMutableDictionary* invalid = [probe.request mutableCopy]; invalid[@"entryWindowId"] = @"copied-binding";
  check(selectionReviewError(probe.config, @"manage", invalid).count > 0, "review accepted a non-UUID window key");
}

void managementTextPreservesItsOwnLayout() {
  NSString* message = @"侧栏仍提供旧版视频路径，无法确认当前目标。请从「工作区 → 脚本 → Utility → MotionHarness 桥接组件 → 管理所选片段」继续编辑或更新。";
  for (StatusController* controller in @[[StatusController new], [ManagementController new]]) {
    const BOOL management = [controller isKindOfClass:ManagementController.class];
    LayoutViewProbe* panel = [LayoutViewProbe new]; panel.frame = NSMakeRect(100, 100, 410, 210);
    LayoutViewProbe* label = [LayoutViewProbe new]; label.frame = NSMakeRect(22, 89, 366, 44);
    LayoutViewProbe* progress = [LayoutViewProbe new]; progress.frame = NSMakeRect(22, 25, 16, 16);
    controller.panel = (QuietPanel*)panel;
    controller.message = (NSTextField*)label;
    controller.progress = (NSProgressIndicator*)progress;
    const NSRect panelBefore = panel.frame, labelBefore = label.frame, progressBefore = progress.frame;
    [controller show:message];
    check([label.stringValue isEqual:message], "production show did not update the complete message");
    if (management) {
      check(panel.frameWrites == 0 && NSEqualRects(panel.frame, panelBefore)
        && NSEqualRects(label.frame, labelBefore) && NSEqualRects(progress.frame, progressBefore),
        "management show entered the passive window layout");
      ManagementController* managed = (ManagementController*)controller;
      managed.busy = YES; managed.cancelRequested = YES;
      [managed show:message];
      check([label.stringValue containsString:@"正在取消任务"] && panel.frameWrites == 0
        && NSEqualRects(label.frame, labelBefore) && NSEqualRects(progress.frame, progressBefore),
        "management cancellation text changed its control layout");
    } else {
      check(panel.frameWrites == 1 && panel.frame.size.width == 356 && label.frame.size.height > 49,
        "passive status show stopped adapting to long text");
    }
  }
}

void passiveErrorsKeepRecoveryInstructionsVisible() {
  NSString* message = @"侧栏仍提供旧版视频路径，无法确认当前目标。请从「工作区 → 脚本 → Utility → MotionHarness 桥接组件 → 管理所选片段」继续编辑或更新。";
  check([conciseMessage(message) isEqual:message], "stale OFX recovery instructions were shortened");
  const CGFloat height = passiveMessageHeight(message);
  check(height > 49, "long recovery message still uses the old three-line box");
  check(passiveMessageHeight(@"正在打开工程…") == 49, "short progress message enlarged the compact panel");
  NSString* longMessage = [@"请核对当前素材并从固定菜单继续。" stringByPaddingToLength:220 withString:@"请核对当前素材并从固定菜单继续。" startingAtIndex:0];
  check(passiveMessageHeight(longMessage) > height, "message height does not grow with wrapped text");
  for (NSString* code in @[@"OFX_SOURCE_STALE", @"OUTCOME_UNKNOWN", @"APPLY_OUTCOME_UNKNOWN"]) {
    LegacyStatusProbe* probe = [LegacyStatusProbe new];
    probe.calls = [NSMutableArray new]; probe.action = @"update";
    [probe received:failure(code, message)];
    check(probe.finished && probe.failed && [probe.shownMessage isEqual:message], "passive error lost its full instructions");
    NSString* hint = passiveStatusHint(probe.finished, probe.failed);
    check(![hint containsString:@"不会取消任务"] && ![hint containsString:@"未创建"] && ![hint containsString:@"没有任务"],
      "error hint invented task acceptance or cancellation state");
    check(probe.calls.count == 0, "displaying a passive error launched another request");
  }
}
}  // namespace

int main() {
  @autoreleasepool {
    failedTaskRecordKeepsTerminalRecovery();
    independentCopyLoadsInstancesOnlyOnClick();
    managementEditRequiresConfirmedMatchingSource();
    reviewCapturesOnceThenPinsEveryAction();
    reviewFailureAndIncompleteContextNeverEnableActions();
    reviewProtocolRejectsMixedAuthority();
    managementTextPreservesItsOwnLayout();
    passiveErrorsKeepRecoveryInstructionsVisible();
    legacyEditResolvesBeforeOpening();
    legacyMoreReachesMissingSourceManagement();
    legacyChangedClickFailsClosed();
    timeoutThenFailed();
    existingTaskFailure();
    missingAcknowledgement();
    existingUnknownRecovery();
    relinkReceiptRecovery();
    relinkValidationRefusalAllowsFreshPreparation();
    ambiguousRelinkErrorsKeepTheExactReceiptRequest();
    recoveryContinuesKnownTask();
    independentTargetRefresh();
    prepareKeepsTargetAndNoMutation();
    refreshFailureCannotReuseStaleTarget();
    refreshAdoptsOnlyCurrentArtifactVersion();
    closedPendingWindowKeepsTask();
    observedTasksNeverClaimSelectedCompletion();
    observedUnknownAllowsOnlyFreshInspection();
    hiddenRenderObservationDoesNotReportAppliedVideo();
    puts("Management state passed: duplicate clicks, lost acknowledgements, terminal refresh, synchronous receipts, fixed target, association preflight and hidden completion.");
  }
  return 0;
}
