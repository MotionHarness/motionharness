// The selected-item management view shares the small status process. All
// requests still use the public CLI and the same durable task implementation.
namespace {
BOOL managementIdentifier(id value) {
  NSString* text = asString(value);
  return [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length > 0;
}
BOOL completeManagementContext(NSDictionary* payload, NSDictionary* pinned) {
  NSDictionary* selected = asDictionary(payload[@"selection"]), *scope = asDictionary(selected[@"scope"]);
  if (!managementIdentifier(scope[@"databaseId"]) || !managementIdentifier(scope[@"projectId"])) return NO;
  const BOOL mediaOnly = managementIdentifier(selected[@"path"]) && !selected[@"timelineId"] && !selected[@"itemId"];
  if ((pinned[@"path"] && ![pinned[@"path"] isEqual:selected[@"path"]]) || (mediaOnly && (!managementIdentifier(selected[@"bindingId"]) || !managementIdentifier(selected[@"sourceId"])))) return NO;
  for (NSString* key in (mediaOnly ? @[@"mediaPoolItemId"] : @[@"timelineId", @"itemId", @"mediaPoolItemId"]))
    if (!managementIdentifier(selected[key]) || (pinned[key] && ![pinned[key] isEqual:selected[key]])) return NO;
  for (NSString* key in @[@"timelineId", @"itemId"]) if (pinned[key] && ![pinned[key] isEqual:selected[key]]) return NO;
  if (pinned[@"scope"] && ![pinned[@"scope"] isEqual:scope]) return NO;
  for (NSString* key in @[@"bindingId", @"sourceId"])
    if (pinned[key] && ![pinned[key] isEqual:selected[key]]) return NO;
  if (!managementIdentifier(payload[@"title"]) || !managementIdentifier(payload[@"scopeLabel"])) return NO;
  NSDictionary* actions = asDictionary(payload[@"actions"]);
  for (NSString* name in @[@"edit", @"update"]) {
    id enabled = asDictionary(actions[name])[@"enabled"];
    if (!enabled || CFGetTypeID((__bridge CFTypeRef)enabled) != CFBooleanGetTypeID()) return NO;
    if ([enabled boolValue] && (!managementIdentifier(selected[@"bindingId"]) || !managementIdentifier(selected[@"sourceId"]))) return NO;
  }
  return YES;
}
} // namespace

@interface ManagementController : StatusController
@property(nonatomic) BOOL sidebarMore;
@property(nonatomic, strong) NSDictionary* duplicateSelection;
@property(nonatomic) BOOL choosingDuplicate;
@property(nonatomic, strong) NSButton* historyButton;
@property(nonatomic, strong) NSButton* relocateButton;
@property(nonatomic, strong) NSButton* repairButton;
@property(nonatomic, strong) NSButton* duplicateButton;
@property(nonatomic, strong) NSDictionary* context;
@property(nonatomic, strong) NSDictionary* submission;
@property(nonatomic, copy) NSString* submissionCommand;
@property(nonatomic, copy) NSString* lastCommand;
@property(nonatomic, copy) NSString* taskId;
@property(nonatomic, copy) NSString* completedMessage;
@property(nonatomic) BOOL completedFailed;
@property(nonatomic) BOOL busy;
@property(nonatomic) BOOL uncertain;
@property(nonatomic) BOOL mutationPending;
@property(nonatomic) BOOL recoveryNeeded;
@property(nonatomic) BOOL observingOnly;
@property(nonatomic) BOOL cancelRequested;
@property(nonatomic) BOOL captureAttempted;
@property(nonatomic) BOOL capturingSelection;
@property(nonatomic, strong) NSTextField* titleLabel;
@property(nonatomic, strong) NSTextField* scopeLabel;
@property(nonatomic, strong) NSButton* editButton;
@property(nonatomic, strong) NSButton* updateButton;
@property(nonatomic, strong) NSButton* moreButton;
@property(nonatomic, strong) NSButton* sidebarHelpButton;
@end

@implementation ManagementController
- (void)applicationDidFinishLaunching:(NSNotification*)notification {
  self.sidebarMore = self.request[@"ofxSource"] != nil || asDictionary(self.request[@"selection"])[@"path"] != nil;
  [super applicationDidFinishLaunching:notification];
  [self.panel setContentSize:NSMakeSize(410, 240)];
  self.panel.acceptsInteraction = YES; // Clicking can focus controls; showing the panel cannot.
  for (NSView* view in self.panel.contentView.subviews) {
    if ([view isKindOfClass:NSTextField.class] && view != self.message) view.hidden = YES;
  }
  self.titleLabel = [NSTextField labelWithString:bridgeText(@"所选 MotionHarness 片段")];
  self.titleLabel.frame = NSMakeRect(22, 199, 366, 22);
  self.titleLabel.font = [NSFont systemFontOfSize:15 weight:NSFontWeightSemibold];
  self.titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  [self.panel.contentView addSubview:self.titleLabel];
  self.message.frame = NSMakeRect(58, 128, 330, 62);
  self.progress.frame = NSMakeRect(22, 156, 22, 22);
  self.scopeLabel = [NSTextField wrappingLabelWithString:@""];
  self.scopeLabel.frame = NSMakeRect(22, 90, 366, 33);
  self.scopeLabel.font = [NSFont systemFontOfSize:11];
  self.scopeLabel.textColor = NSColor.secondaryLabelColor;
  self.scopeLabel.maximumNumberOfLines = 2;
  [self.panel.contentView addSubview:self.scopeLabel];
  self.editButton = [NSButton buttonWithTitle:bridgeText(@"编辑工程") target:self action:@selector(edit:)];
  self.updateButton = [NSButton buttonWithTitle:bridgeText(@"更新画面") target:self action:@selector(update:)];
  self.moreButton = [NSButton buttonWithTitle:bridgeText(@"更多…") target:self action:@selector(more:)];
  self.editButton.frame = NSMakeRect(22, 48, 166, 30);
  self.updateButton.frame = NSMakeRect(198, 48, 118, 30);
  self.moreButton.frame = NSMakeRect(326, 48, 62, 30);
  for (NSButton* button in @[self.editButton, self.updateButton, self.moreButton]) [self.panel.contentView addSubview:button];
  self.sidebarHelpButton = [NSButton buttonWithTitle:bridgeText(@"添加侧栏入口 · 图文步骤") target:self action:@selector(sidebarHelp:)];
  self.sidebarHelpButton.frame = NSMakeRect(22, 12, 260, 26);
  self.sidebarHelpButton.bordered = NO;
  self.sidebarHelpButton.alignment = NSTextAlignmentLeft;
  self.sidebarHelpButton.contentTintColor = NSColor.linkColor;
  self.sidebarHelpButton.enabled = asString(self.config[@"sidebarGuidePath"]).length > 0;
  [self.panel.contentView addSubview:self.sidebarHelpButton];
  if (self.sidebarMore) {
    [self.panel setContentSize:NSMakeSize(410, 330)];
    self.titleLabel.frame = NSMakeRect(22, 289, 366, 22);
    self.message.frame = NSMakeRect(58, 218, 330, 62);
    self.progress.frame = NSMakeRect(22, 246, 22, 22);
    self.scopeLabel.frame = NSMakeRect(22, 180, 366, 33);
    self.editButton.hidden = YES;
    self.moreButton.title = bridgeText(@"任务与状态…");
    self.moreButton.frame = NSMakeRect(22, 64, 176, 30);
    self.updateButton.frame = NSMakeRect(210, 64, 176, 30);
    self.sidebarHelpButton.frame = NSMakeRect(22, 20, 260, 26);
    self.historyButton = [NSButton buttonWithTitle:bridgeText(@"恢复历史版本…") target:self action:@selector(history:)];
    self.relocateButton = [NSButton buttonWithTitle:bridgeText(@"重新定位工程…") target:self action:@selector(relocate:)];
    self.repairButton = [NSButton buttonWithTitle:bridgeText(@"修复关联…") target:self action:@selector(repair:)];
    self.duplicateButton = [NSButton buttonWithTitle:bridgeText(@"创建独立副本…") target:self action:@selector(duplicate:)];
    NSArray* buttons = @[self.historyButton, self.relocateButton, self.repairButton, self.duplicateButton];
    for (NSUInteger i = 0; i < buttons.count; ++i) {
      NSButton* button = buttons[i]; button.frame = NSMakeRect(i % 2 ? 210 : 22, i < 2 ? 138 : 104, 176, 30);
      [self.panel.contentView addSubview:button];
    }
  }
  [self refreshControls];
  [self.panel center];
}

- (void)sidebarHelp:(id)sender {
  (void)sender;
  NSString* path = asString(self.config[@"sidebarGuidePath"]);
  if (!path.isAbsolutePath || ![[NSFileManager defaultManager] fileExistsAtPath:path]) {
    [self show:bridgeText(@"图文步骤暂不可用，请更新桥接组件后重试。")]; return;
  }
  if (![NSWorkspace.sharedWorkspace openURL:[NSURL fileURLWithPath:path]])
    [self show:bridgeText(@"未能打开图文步骤，请从 Studio 导出区查看帮助。")];
}

- (BOOL)available:(NSString*)operation {
  return [asDictionary(asDictionary(self.context[@"actions"])[operation])[@"enabled"] boolValue];
}

- (void)refreshControls {
  self.editButton.enabled = !self.busy && !self.uncertain && [self available:@"edit"];
  self.updateButton.enabled = !self.busy && !self.uncertain && [self available:@"update"];
  const BOOL cancellable = self.busy && self.taskId.length && !self.uncertain && !self.observingOnly;
  self.updateButton.title = cancellable ? (self.cancelRequested ? bridgeText(@"正在取消…") : bridgeText(@"取消任务")) : bridgeText(@"更新画面");
  if (cancellable) self.updateButton.enabled = !self.cancelRequested;
  self.moreButton.enabled = !self.busy;
  for (NSString* name in @[@"edit", @"update"]) {
    NSButton* button = [name isEqualToString:@"edit"] ? self.editButton : self.updateButton;
    button.toolTip = conciseMessage(asDictionary(asDictionary(self.context[@"actions"])[name])[@"reason"]);
  }
  if (self.sidebarMore) {
    self.updateButton.hidden = !cancellable;
    NSArray* buttons = @[self.historyButton ?: NSNull.null, self.relocateButton ?: NSNull.null, self.repairButton ?: NSNull.null, self.duplicateButton ?: NSNull.null];
    NSArray* names = @[@"restore", @"relink", @"repairAssociation", @"duplicate"];
    for (NSUInteger i = 0; i < buttons.count; ++i) if (buttons[i] != NSNull.null) {
      NSButton* button = buttons[i]; NSString* key = names[i];
      button.enabled = !self.busy && !self.uncertain && !self.observingOnly && [self available:key];
      button.toolTip = conciseMessage(asDictionary(asDictionary(self.context[@"actions"])[key])[@"reason"]);
    }
  }
  if (cancellable) self.updateButton.toolTip = bridgeText(@"请求取消，并核对已经完成的结果。");
}

- (void)setWorking:(BOOL)working message:(NSString*)message {
  self.busy = working;
  self.finished = !working;
  self.progress.hidden = !working;
  if (working) [self.progress startAnimation:nil]; else [self.progress stopAnimation:nil];
  if (message.length) [self show:message];
  [self refreshControls];
}

- (void)begin {
  if (self.capturingSelection) return;
  if (self.request[@"ofxSource"]) {
    self.sidebarMore = YES;
    [self setWorking:YES message:bridgeText(@"正在核对素材关联…")];
    [self invoke:@"entry-inspect" request:self.request]; return;
  }
  if (self.request[@"captureSelection"]) {
    self.context = @{};
    if (self.captureAttempted || selectionReviewError(self.config, self.action, self.request)) {
      [self complete:failure(@"SELECTION_UNAVAILABLE", bridgeText(@"未能固定当前选择。请关闭此窗口，选中一个片段后重新打开。"))
        message:bridgeText(@"未能固定当前选择。请关闭此窗口，选中一个片段后重新打开。") failed:YES]; return;
    }
    self.captureAttempted = YES; self.capturingSelection = YES;
    NSMutableDictionary* capture = [NSMutableDictionary dictionaryWithObject:@YES forKey:@"currentSelection"];
    if (self.request[@"workspace"]) capture[@"workspace"] = self.request[@"workspace"];
    [self setWorking:YES message:bridgeText(@"正在读取当前选择，请核对工程后操作…")];
    [self invoke:@"entry-inspect" request:capture]; return;
  }
  if ([self.action isEqualToString:@"legacy"]) { [self setWorking:YES message:bridgeText(@"正在定位旧片段的工程…")]; [super begin]; return; }
  if (self.observingOnly) {
    self.observingOnly = NO; self.taskId = nil; self.uncertain = NO;
    self.recoveryNeeded = NO; self.mutationPending = NO;
  }
  // Keep the fixed native target but discard old action capabilities while it
  // is being read again. A failed refresh must not re-enable stale controls.
  NSMutableDictionary* selected = [asDictionary(self.request[@"selection"]) mutableCopy];
  // Another controller can update this same binding while the panel is open.
  // Refresh reads its current version; preparation/submission still carry the
  // newly inspected artifact and fingerprints. Stable source identity stays pinned.
  [selected removeObjectForKey:@"artifactId"];
  self.request[@"selection"] = selected;
  self.context = @{};
  self.cancelRequested = NO;
  [self setWorking:YES message:bridgeText(@"正在读取所选片段…")];
  [self invoke:@"entry-inspect" request:self.request];
}

- (void)invoke:(NSString*)action request:(NSDictionary*)request {
  self.lastCommand = action;
  [super invoke:action request:request];
}

- (NSMutableDictionary*)selectionRequest {
  NSMutableDictionary* request = [NSMutableDictionary dictionaryWithObject:asDictionary(self.context[@"selection"] ?: self.request[@"selection"]) forKey:@"selection"];
  if (self.request[@"workspace"]) request[@"workspace"] = self.request[@"workspace"];
  return request;
}

- (void)edit:(id)sender { (void)sender; [self primary:@"edit"]; }
- (void)update:(id)sender {
  (void)sender;
  if (self.busy && self.taskId.length && !self.uncertain) [self cancelTask];
  else [self primary:@"update"];
}

// This view owns its fixed control layout; inherited status text updates must
// not resize or reposition the management panel's controls.
- (void)layoutMessage {}

- (void)show:(NSString*)message {
  [super show:self.busy && self.cancelRequested ? bridgeText(@"正在取消任务，等待确认处理结果…") : message];
}

- (void)cancelTask {
  if (!self.busy || !self.taskId.length || self.cancelRequested || self.uncertain || self.observingOnly) return;
  self.cancelRequested = YES;
  [self refreshControls]; [self show:bridgeText(@"正在取消任务…")];
  NSString* taskId = self.taskId;
  NSMutableDictionary* request = [NSMutableDictionary dictionaryWithObject:taskId forKey:@"taskId"];
  if (self.request[@"workspace"]) request[@"workspace"] = self.request[@"workspace"];
  // Cancellation acknowledges a request; only the existing poll can establish
  // the terminal outcome. Do not start a second polling chain from its reply.
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @autoreleasepool {
      NSDictionary* response = runCommand(self.config, @"cancel", request, self.timeoutMs);
      dispatch_async(dispatch_get_main_queue(), ^{
        if (!self.busy || ![self.taskId isEqualToString:taskId]) return;
        NSDictionary* error = asDictionary(response[@"error"]);
        if (error.count) {
          self.cancelRequested = NO;
          [self show:asString(error[@"message"])]; [self refreshControls];
        }
      });
    }
  });
}
- (void)primary:(NSString*)command {
  if (self.busy || self.uncertain || self.observingOnly || ![self available:command]) return;
  NSMutableDictionary* request = [self selectionRequest];
  request[@"bindingId"] = asDictionary(request[@"selection"])[@"bindingId"];
  if ([command isEqualToString:@"update"]) {
    request[@"idempotencyKey"] = NSUUID.UUID.UUIDString;
    self.submission = request;
    self.submissionCommand = command;
    self.mutationPending = YES;
  }
  [self setWorking:YES message:[command isEqualToString:@"edit"] ? bridgeText(@"正在打开工程…") : bridgeText(@"正在提交更新…")];
  [self invoke:command request:request];
}

- (NSMenuItem*)menuItem:(NSString*)title action:(SEL)action operation:(NSString*)operation {
  NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:title action:action keyEquivalent:@""];
  item.target = self;
  item.enabled = !self.uncertain && [self available:operation];
  item.toolTip = conciseMessage(asDictionary(asDictionary(self.context[@"actions"])[operation])[@"reason"]);
  return item;
}

- (NSMenu*)managementMenu {
  NSMenu* menu = [NSMenu new]; menu.autoenablesItems = NO;
  if (self.observingOnly) {
    NSMenuItem* refresh = [[NSMenuItem alloc] initWithTitle:bridgeText(@"刷新片段状态") action:@selector(refresh:) keyEquivalent:@""];
    refresh.target = self; [menu addItem:refresh];
  } else if (self.uncertain) {
    NSMenuItem* check = [[NSMenuItem alloc] initWithTitle:[self.submissionCommand isEqualToString:@"relink"] ? bridgeText(@"继续核对源工程位置") : bridgeText(@"核对现有任务状态") action:@selector(checkTask:) keyEquivalent:@""];
    check.target = self; check.enabled = self.taskId.length || asString(self.submission[@"idempotencyKey"]).length;
    [menu addItem:check];
    if (self.recoveryNeeded && self.taskId.length) {
      NSMenuItem* resume = [[NSMenuItem alloc] initWithTitle:bridgeText(@"继续原任务…") action:@selector(resumeTask:) keyEquivalent:@""];
      resume.target = self; [menu addItem:resume];
    }
  } else {
    NSMenuItem* restore = [self menuItem:bridgeText(@"恢复已应用版本") action:nil operation:@"restore"];
    NSMenu* versions = [NSMenu new]; versions.autoenablesItems = NO;
    for (NSDictionary* version in self.context[@"history"]) {
      NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:asString(version[@"label"]) action:@selector(restore:) keyEquivalent:@""];
      item.target = self; item.representedObject = asString(version[@"artifactId"]);
      item.enabled = [version[@"available"] boolValue];
      if (!item.enabled) item.toolTip = bridgeText(@"这个版本的视频文件已不可用。");
      [versions addItem:item];
    }
    restore.submenu = versions;
    if (!self.sidebarMore) { [menu addItem:restore];
    [menu addItem:[self menuItem:bridgeText(@"为这个片段创建独立副本…") action:@selector(duplicate:) operation:@"duplicate"]];
    [menu addItem:[self menuItem:bridgeText(@"重新定位源工程…") action:@selector(relocate:) operation:@"relink"]];
    [menu addItem:[self menuItem:bridgeText(@"修复工程关联…") action:@selector(repair:) operation:@"repairAssociation"]];
    }
    [menu addItem:NSMenuItem.separatorItem];
    NSMenuItem* refresh = [[NSMenuItem alloc] initWithTitle:bridgeText(@"刷新片段状态") action:@selector(refresh:) keyEquivalent:@""];
    refresh.target = self; [menu addItem:refresh];
  }
  return menu;
}

- (void)more:(id)sender {
  (void)sender;
  if (self.busy) return;
  [[self managementMenu] popUpMenuPositioningItem:nil atLocation:NSMakePoint(0, self.moreButton.bounds.size.height) inView:self.moreButton];
}

- (void)refresh:(id)sender { (void)sender; if (!self.busy && (!self.uncertain || self.observingOnly)) [self begin]; }
- (void)restore:(NSMenuItem*)sender { [self prepare:@"restore" extra:@{@"artifactId":asString(sender.representedObject)}]; }
- (void)repair:(id)sender { (void)sender; [self prepare:@"repair-association" extra:@{}]; }
- (void)history:(id)sender {
  (void)sender;
  if (![self available:@"restore"] || self.busy || self.uncertain) return;
  NSMenu* menu = [NSMenu new]; menu.autoenablesItems = NO;
  for (NSDictionary* version in self.context[@"history"]) {
    NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:asString(version[@"label"]) action:@selector(restore:) keyEquivalent:@""];
    item.target = self; item.representedObject = asString(version[@"artifactId"]); item.enabled = [version[@"available"] boolValue]; [menu addItem:item];
  }
  [menu popUpMenuPositioningItem:nil atLocation:NSMakePoint(0, self.historyButton.bounds.size.height) inView:self.historyButton];
}
- (void)duplicateInstance:(NSMenuItem*)sender {
  self.duplicateSelection = sender.representedObject;
  [self chooseDirectory:YES];
}
- (void)duplicate:(id)sender {
  if (self.busy || self.uncertain || self.observingOnly) return;
  (void)sender; self.duplicateSelection = nil;
  NSDictionary* selection = asDictionary(self.context[@"selection"]);
  if (self.sidebarMore && !selection[@"itemId"]) {
    if (![self.context[@"instancesLoaded"] boolValue]) {
      NSMutableDictionary* request = [self selectionRequest];
      request[@"includeInstances"] = @YES;
      self.choosingDuplicate = YES;
      [self setWorking:YES message:bridgeText(@"正在读取所选片段…")];
      [self invoke:@"entry-inspect" request:request]; return;
    }
    NSArray* instances = self.context[@"instances"];
    if (!instances.count) { [self show:bridgeText(@"此素材没有可创建独立副本的时间线片段。")]; return; }
    NSMenu* menu = [NSMenu new];
    for (NSDictionary* instance in instances) {
      NSMutableDictionary* target = [selection mutableCopy]; target[@"timelineId"] = instance[@"timelineId"]; target[@"itemId"] = instance[@"itemId"];
      if (instances.count == 1) { self.duplicateSelection = target; [self chooseDirectory:YES]; return; }
      NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:asString(instance[@"label"]) action:@selector(duplicateInstance:) keyEquivalent:@""];
      item.target = self; item.representedObject = target; [menu addItem:item];
    }
    [menu popUpMenuPositioningItem:nil atLocation:NSMakePoint(0, self.duplicateButton.bounds.size.height) inView:self.duplicateButton]; return;
  }
  [self chooseDirectory:YES];
}
- (void)relocate:(id)sender { (void)sender; [self chooseDirectory:NO]; }

- (void)chooseDirectory:(BOOL)duplicate {
  if (self.busy || self.uncertain) return;
  NSSavePanel* picker;
  if (duplicate) {
    picker = [NSSavePanel savePanel];
    picker.title = bridgeText(@"保存独立工程"); picker.prompt = bridgeText(@"选择位置");
    picker.nameFieldStringValue = [asString(self.context[@"title"]) stringByAppendingString:bridgeText(@" 副本")];
  } else {
    NSOpenPanel* open = [NSOpenPanel openPanel];
    open.canChooseDirectories = YES; open.canChooseFiles = NO; open.allowsMultipleSelection = NO;
    open.title = bridgeText(@"选择移动后的源工程"); open.prompt = bridgeText(@"选择工程");
    picker = open;
  }
  // A location hint only; the selected directory still goes through the CLI's
  // identity/content preflight before any association can change.
  NSString* sourceDirectory = asString(self.context[@"sourceDirectory"]);
  if (sourceDirectory.isAbsolutePath) {
    NSString* initialDirectory = duplicate ? sourceDirectory.stringByDeletingLastPathComponent : sourceDirectory;
    BOOL isDirectory = NO;
    if (![[NSFileManager defaultManager] fileExistsAtPath:initialDirectory isDirectory:&isDirectory] || !isDirectory)
      initialDirectory = sourceDirectory.stringByDeletingLastPathComponent;
    if ([[NSFileManager defaultManager] fileExistsAtPath:initialDirectory isDirectory:&isDirectory] && isDirectory)
      picker.directoryURL = [NSURL fileURLWithPath:initialDirectory isDirectory:YES];
  }
  // A native picker is shown only after a person's explicit menu click.
  [self setWorking:YES message:nil];
  [picker beginSheetModalForWindow:self.panel completionHandler:^(NSModalResponse response) {
    [self setWorking:NO message:nil];
    if (self.hidden) { [self quit]; return; }
    if (response == NSModalResponseOK && picker.URL.isFileURL)
      [self prepare:duplicate ? @"duplicate" : @"relink" extra:@{@"projectPath":picker.URL.path}];
  }];
}

- (void)prepare:(NSString*)operation extra:(NSDictionary*)extra {
  NSString* capability = [operation isEqualToString:@"repair-association"] ? @"repairAssociation" : operation;
  if (self.busy || self.uncertain || self.observingOnly || ![self available:capability]) return;
  NSMutableDictionary* request = [self selectionRequest];
  if ([operation isEqualToString:@"duplicate"] && self.duplicateSelection) request[@"selection"] = self.duplicateSelection;
  request[@"operation"] = operation; [request addEntriesFromDictionary:extra];
  [self setWorking:YES message:bridgeText(@"正在核对片段与影响范围…")];
  [self invoke:@"entry-prepare" request:request];
}

- (void)checkTask:(id)sender {
  (void)sender;
  if (self.busy || self.observingOnly) return;
  if ([self.submissionCommand isEqualToString:@"relink"] && self.submission.count) {
    // Relink has a synchronous idempotent receipt, not a background task. The
    // exact confirmed request recovers that receipt or finishes the same move.
    [self setWorking:YES message:bridgeText(@"正在核对源工程位置…")];
    [self invoke:@"relink" request:self.submission];
    return;
  }
  NSMutableDictionary* request = [NSMutableDictionary new];
  if (self.taskId.length) request[@"taskId"] = self.taskId;
  else if (asString(self.submission[@"idempotencyKey"]).length) request[@"idempotencyKey"] = self.submission[@"idempotencyKey"];
  else return;
  if (self.request[@"workspace"]) request[@"workspace"] = self.request[@"workspace"];
  [self setWorking:YES message:bridgeText(@"正在核对现有任务…")];
  if (self.recoveryNeeded && self.taskId.length) {
    request[@"action"] = @"check";
    [self invoke:@"recover" request:request];
  } else [self invoke:@"task" request:request];
}

- (void)resumeTask:(id)sender {
  (void)sender;
  if (self.busy || self.observingOnly || !self.recoveryNeeded || !self.taskId.length) return;
  NSString* taskId = self.taskId;
  NSAlert* confirm = [NSAlert new];
  confirm.messageText = bridgeText(@"继续原任务中尚未完成的操作？");
  confirm.informativeText = bridgeText(@"先核对已有结果，再复用原请求与视频。原任务涉及的其他素材也在此范围内；如果剪辑已发生冲突，操作会停止。");
  [confirm addButtonWithTitle:bridgeText(@"继续原任务")]; [confirm addButtonWithTitle:bridgeText(@"取消")];
  [self setWorking:YES message:nil]; [self.progress stopAnimation:nil]; self.progress.hidden = YES;
  [confirm beginSheetModalForWindow:self.panel completionHandler:^(NSModalResponse choice) {
    if (self.hidden) { [self quit]; return; }
    if (choice != NSAlertFirstButtonReturn) { [self setWorking:NO message:nil]; return; }
    NSMutableDictionary* request = [NSMutableDictionary dictionaryWithDictionary:@{@"taskId":taskId,@"action":@"resume"}];
    if (self.request[@"workspace"]) request[@"workspace"] = self.request[@"workspace"];
    [self setWorking:YES message:bridgeText(@"正在核对并继续原任务…")];
    [self invoke:@"recover" request:request];
  }];
}

- (void)received:(NSDictionary*)response {
  if ([self.action isEqualToString:@"legacy"]) { [super received:response]; return; }
  NSDictionary* payload = unwrap(response), *error = asDictionary(responseOperationError(response));
  if (error.count || (response[@"ok"] && ![response[@"ok"] boolValue])) {
    self.capturingSelection = NO;
    self.choosingDuplicate = NO;
    id retryable = error[@"retryable"];
    const BOOL refusedRelink = [self.lastCommand isEqualToString:@"relink"] && [self.submissionCommand isEqualToString:@"relink"]
      && self.submission.count && self.mutationPending && !self.uncertain && !self.taskId.length
      && [asString(error[@"stage"]) isEqualToString:@"validation"]
      && [@[@"VERSION_CONFLICT", @"BINDING_CONFLICT"] containsObject:asString(error[@"code"])]
      && retryable && CFGetTypeID((__bridge CFTypeRef)retryable) == CFBooleanGetTypeID() && ![retryable boolValue];
    if (refusedRelink) {
      // These relink checks precede catalog publication. Do not endlessly replay
      // the rejected expectation, and never apply this rule after an unknown reply.
      self.mutationPending = NO; self.recoveryNeeded = NO;
      self.submission = nil; self.submissionCommand = nil;
      NSString* message = asString(error[@"message"]);
      if (self.headless || self.hidden) { [self complete:response message:message failed:YES]; return; }
      self.completedMessage = message; self.completedFailed = YES;
      [self setWorking:NO message:nil]; [self begin]; return;
    }
    if ([self.lastCommand isEqualToString:@"task"] && !self.taskId.length && [asString(error[@"code"]) isEqualToString:@"TASK_MISSING"]) {
      self.uncertain = NO; self.recoveryNeeded = NO; self.mutationPending = NO; self.submission = nil; self.submissionCommand = nil;
      [self complete:response message:bridgeText(@"没有找到已提交的任务。请刷新片段状态后重试。") failed:YES];
    } else {
      if (self.mutationPending || self.taskId.length) self.uncertain = YES;
      [super received:response];
    }
    return;
  }
  if ([self.lastCommand isEqualToString:@"edit"]) {
    id opened = payload[@"opened"];
    NSString* expectedSource = asString(asDictionary(self.request[@"selection"])[@"sourceId"]);
    const BOOL confirmed = opened && CFGetTypeID((__bridge CFTypeRef)opened) == CFBooleanGetTypeID() && [opened boolValue]
      && expectedSource.length && [asString(payload[@"sourceId"]) isEqual:expectedSource];
    if (confirmed) [self complete:response message:bridgeText(@"已打开编辑器") failed:NO];
    else [self complete:failure(@"INVALID_RESPONSE", bridgeText(@"尚未确认所选工程的编辑器已打开，请检查后重试。"))
      message:bridgeText(@"尚未确认所选工程的编辑器已打开，请检查后重试。") failed:YES];
    return;
  }
  if ([self.lastCommand isEqualToString:@"entry-inspect"]) {
    const BOOL choosingDuplicate = self.choosingDuplicate;
    self.choosingDuplicate = NO;
    NSDictionary* pinned = self.capturingSelection ? @{} : asDictionary(self.request[@"selection"]);
    if (!completeManagementContext(payload, pinned)) {
      self.capturingSelection = NO; self.context = @{};
      [self complete:failure(@"INVALID_RESPONSE", bridgeText(@"未收到完整且一致的片段身份，请关闭窗口后重新选择片段。"))
        message:bridgeText(@"未收到完整且一致的片段身份，请关闭窗口后重新选择片段。") failed:YES]; return;
    }
    self.capturingSelection = NO;
    [self.request removeObjectForKey:@"captureSelection"];
    [self.request removeObjectForKey:@"entryWindowId"];
    [self.request removeObjectForKey:@"ofxSource"];
    self.context = payload;
    if ([asDictionary(payload[@"selection"]) count]) self.request[@"selection"] = payload[@"selection"];
    self.titleLabel.stringValue = asString(payload[@"title"]).length ? asString(payload[@"title"]) : bridgeText(@"所选片段");
    self.titleLabel.toolTip = self.titleLabel.stringValue;
    self.scopeLabel.stringValue = asString(asDictionary(payload[@"selection"])[@"bindingId"]).length
      ? [NSString stringWithFormat:@"%@\n%@", self.sidebarMore ? bridgeText(@"恢复版本会影响此素材的全部引用。") : asString(payload[@"scopeLabel"]), previewRefreshHint()] : asString(payload[@"scopeLabel"]);
    self.scopeLabel.toolTip = asString(payload[@"scopeLabel"]);
    NSDictionary* active = asDictionary(payload[@"activeTask"]);
    if (active.count) {
      self.taskId = asString(active[@"taskId"] ?: active[@"id"]);
      self.observingOnly = ![asDictionary(payload[@"activeTaskScope"])[@"canControl"] boolValue];
      self.mutationPending = !self.observingOnly;
      self.uncertain = [asString(active[@"phase"]) isEqualToString:@"outcome-unknown"];
      self.recoveryNeeded = self.uncertain && !self.observingOnly;
      [super received:response];
      [self refreshControls];
    } else {
      self.observingOnly = NO;
      [self complete:response message:self.completedMessage ?: asString(payload[@"message"]) failed:self.completedFailed];
      self.completedMessage = nil; self.completedFailed = NO;
      if (choosingDuplicate) [self duplicate:nil];
    }
    return;
  }
  if ([self.lastCommand isEqualToString:@"entry-prepare"]) {
    NSString* command = asString(payload[@"command"]);
    NSMutableDictionary* request = [asDictionary(payload[@"request"]) mutableCopy];
    if (![@[@"restore", @"duplicate", @"relink"] containsObject:command] || !asString(request[@"idempotencyKey"]).length) {
      [self complete:failure(@"INVALID_RESPONSE", bridgeText(@"未收到可确认的操作，请刷新后重试。")) message:bridgeText(@"未收到可确认的操作，请刷新后重试。") failed:YES]; return;
    }
    if (self.headless || self.hidden) { [self complete:response message:asString(payload[@"message"]) failed:NO]; return; }
    NSAlert* confirm = [NSAlert new];
    confirm.messageText = asString(payload[@"title"]);
    confirm.informativeText = asString(payload[@"message"]);
    [confirm addButtonWithTitle:bridgeText(@"继续")]; [confirm addButtonWithTitle:bridgeText(@"取消")];
    [self.progress stopAnimation:nil]; self.progress.hidden = YES;
    [confirm beginSheetModalForWindow:self.panel completionHandler:^(NSModalResponse choice) {
      if (self.hidden) { [self quit]; return; }
      if (choice != NSAlertFirstButtonReturn) { [self setWorking:NO message:asString(self.context[@"message"])]; return; }
      if (self.request[@"workspace"]) request[@"workspace"] = self.request[@"workspace"];
      self.submission = request; self.mutationPending = YES; self.taskId = nil;
      self.submissionCommand = command;
      [self setWorking:YES message:bridgeText(@"正在提交请求…")];
      [self invoke:command request:request];
    }];
    return;
  }
  NSDictionary* task = asDictionary(payload[@"task"]);
  if (!task.count && payload[@"phase"]) task = payload;
  NSString* taskId = asString(task[@"taskId"] ?: task[@"id"]);
  if (taskId.length) self.taskId = taskId;
  if (taskId.length && [@[@"queued", @"preparing", @"rendering", @"validating", @"applying"] containsObject:asString(task[@"phase"])]) {
    self.uncertain = NO; self.recoveryNeeded = NO;
  }
  if ([asString(task[@"phase"]) isEqualToString:@"outcome-unknown"]) { self.uncertain = YES; self.recoveryNeeded = !self.observingOnly; }
  if ([self.lastCommand isEqualToString:@"relink"]) {
    self.uncertain = NO; self.recoveryNeeded = NO; self.mutationPending = NO; self.submission = nil; self.submissionCommand = nil;
    if (self.headless || self.hidden) { [self complete:response message:bridgeText(@"源工程位置已更新") failed:NO]; return; }
    self.completedMessage = bridgeText(@"源工程位置已更新");
    self.completedFailed = NO;
    [self begin];
  } else { [super received:response]; [self refreshControls]; }
}

- (void)complete:(NSDictionary*)response message:(NSString*)message failed:(BOOL)failed {
  if (self.observingOnly) {
    NSDictionary* observed = unwrap(response);
    NSDictionary* task = asDictionary(observed[@"task"]);
    if (!task.count) task = asDictionary(observed[@"activeTask"]);
    if (!task.count && observed[@"phase"]) task = observed;
    NSString* phase = asString(task[@"phase"]);
    const BOOL ended = [@[@"completed", @"cancelled", @"failed"] containsObject:phase];
    NSString* observedMessage = ended ? bridgeText(@"相关任务已结束，所选片段状态需重新读取。")
      : [phase isEqualToString:@"outcome-unknown"] ? bridgeText(@"相关任务的结果待核实，请回到原任务入口处理后刷新。")
      : bridgeText(@"暂时无法读取相关任务状态，请稍后刷新片段状态。");
    if (self.headless || self.hidden) { [super complete:response message:observedMessage failed:failed]; return; }
    self.failed = failed;
    NSMutableDictionary* result = [response mutableCopy]; result[@"statusMessage"] = observedMessage;
    self.finalResponse = result;
    self.cancelRequested = NO; self.mutationPending = NO; self.recoveryNeeded = NO;
    self.submission = nil; self.submissionCommand = nil;
    self.completedMessage = nil; self.completedFailed = NO;
    if (ended) {
      self.observingOnly = NO; self.uncertain = NO; self.taskId = nil;
      [self begin];
    } else {
      self.uncertain = YES;
      [self setWorking:NO message:observedMessage];
    }
    return;
  }

  if (self.headless || self.hidden) { [super complete:response message:message failed:failed]; return; }
  self.failed = failed;
  NSMutableDictionary* result = [response mutableCopy]; result[@"statusMessage"] = message;
  self.finalResponse = result;
  self.cancelRequested = NO;
  [self setWorking:NO message:message];
  NSDictionary* payload = unwrap(response);
  NSString* phase = asString(payload[@"phase"]);
  if ([phase isEqualToString:@"completed"] || [phase isEqualToString:@"cancelled"]) {
    self.uncertain = NO; self.recoveryNeeded = NO; self.mutationPending = NO; self.submission = nil; self.submissionCommand = nil; self.taskId = nil;
    NSMutableDictionary* selected = [asDictionary(self.request[@"selection"]) mutableCopy];
    for (NSDictionary* applied in payload[@"results"]) {
      NSDictionary* item = asDictionary(applied[@"item"]), *actual = asDictionary(applied[@"actual"]);
      if ([applied[@"independent"] boolValue] && [applied[@"applied"] boolValue]
          && [asString(item[@"id"]) isEqualToString:asString(selected[@"itemId"])]
          && [asString(item[@"timelineId"]) isEqualToString:asString(selected[@"timelineId"])]
          && [asDictionary(actual[@"scope"]) isEqualToDictionary:asDictionary(selected[@"scope"])]
          && asString(actual[@"mediaPoolItemId"]).length) selected[@"mediaPoolItemId"] = actual[@"mediaPoolItemId"];
    }
    for (NSString* key in (self.sidebarMore ? @[@"artifactId"] : @[@"bindingId", @"sourceId", @"artifactId"])) [selected removeObjectForKey:key];
    self.request[@"selection"] = selected;
    self.completedMessage = [phase isEqualToString:@"cancelled"] ? message : [asString(payload[@"operation"]) isEqualToString:@"duplicate"] ? bridgeText(@"这个片段的独立副本已创建") : [asDictionary(payload[@"request"])[@"associationOnly"] boolValue] ? bridgeText(@"工程关联已修复") : bridgeText(@"视频已更新");
    self.completedFailed = NO;
    [self begin];
  } else if ([phase isEqualToString:@"failed"]) {
    self.uncertain = NO; self.recoveryNeeded = NO; self.mutationPending = NO; self.taskId = nil; self.submission = nil; self.submissionCommand = nil;
    self.completedMessage = message; self.completedFailed = YES;
    [self begin];
  }
  [self refreshControls];
}
@end
