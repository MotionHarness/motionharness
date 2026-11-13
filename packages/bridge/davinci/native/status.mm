#import <AppKit/AppKit.h>

#include <fcntl.h>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <csignal>
#include <sys/file.h>
#include <thread>
#include <unistd.h>

#include "status_identity.hpp"
#include "command_environment.hpp"
#include "localization.hpp"
#include "cli_connection.hpp"

namespace {
NSString* const revealNotification = @"com.hotionharness.status.reveal";

NSDictionary* asDictionary(id value) {
  return [value isKindOfClass:[NSDictionary class]] ? value : @{};
}

NSString* asString(id value) {
  return [value isKindOfClass:[NSString class]] ? value : @"";
}

NSDictionary* unwrap(NSDictionary* response) {
  return asDictionary(response[@"result"] ?: response[@"data"] ?: response);
}

NSDictionary* failure(NSString* code, NSString* message) {
  return @{ @"ok": @NO, @"error": @{ @"code": code, @"message": message } };
}

void printResponse(NSDictionary* response) {
  NSData* bytes = [NSJSONSerialization dataWithJSONObject:response options:0 error:nil];
  if (bytes) {
    fwrite(bytes.bytes, 1, bytes.length, stdout);
    fputc('\n', stdout);
    fflush(stdout);
  }
}

NSString* conciseMessage(id value) {
  NSString* message = bridgeText(asString(value));
  message = [[message componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet] firstObject] ?: @"";
  NSRegularExpression* paths = [NSRegularExpression regularExpressionWithPattern:@"(?:/Users/|/home/|[A-Za-z]:\\\\)[^\\s，。;,]+" options:0 error:nil];
  message = [paths stringByReplacingMatchesInString:message options:0 range:NSMakeRange(0, message.length) withTemplate:bridgeText(@"相关文件")];
  if (message.length > 220) message = [[message substringToIndex:220] stringByAppendingString:@"…"];
  return message;
}

// Keep the passive window compact for short progress messages, but measure
// wrapped errors instead of clipping the recovery instructions after three lines.
CGFloat passiveMessageHeight(NSString* message) {
  NSMutableParagraphStyle* paragraph = [NSMutableParagraphStyle new];
  paragraph.lineBreakMode = NSLineBreakByWordWrapping;
  // Leave room for NSTextField cell insets when measuring the 276pt label.
  NSRect bounds = [message boundingRectWithSize:NSMakeSize(272, CGFLOAT_MAX)
    options:NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading
    attributes:@{NSFontAttributeName:[NSFont systemFontOfSize:14 weight:NSFontWeightMedium],
      NSParagraphStyleAttributeName:paragraph}];
  return MAX(49, std::ceil(bounds.size.height) + 4);
}

NSString* previewRefreshHint() { return bridgeText(@"预览未刷新请播放；定格可能保留旧画面。"); }

NSString* passiveStatusHint(BOOL finished, BOOL failed) {
  if (finished) return failed ? bridgeText(@"可关闭窗口，按上方提示继续操作。") : bridgeText(@"可继续使用达芬奇。");
  return bridgeText(@"可继续使用达芬奇。关闭窗口不会取消任务。");
}

// This protocol opens a review window only. Its random instance ID coalesces
// windows and must never become evidence for a selected media identity.
NSDictionary* selectionReviewError(NSDictionary* config, NSString* action, NSDictionary* request) {
  if (!request[@"captureSelection"] && !request[@"entryWindowId"]) return nil;
  if (![config[@"ofxSelectionReviewProtocol"] isEqual:@1])
    return failure(@"INSTALL_INCOMPATIBLE", bridgeText(@"侧栏管理入口需要新版桥接组件，请更新组件。"));
  NSSet* allowed = [NSSet setWithArray:@[@"captureSelection", @"entryWindowId", @"workspace"]];
  const BOOL exactTrue = request[@"captureSelection"] && CFGetTypeID((__bridge CFTypeRef)request[@"captureSelection"]) == CFBooleanGetTypeID()
    && [request[@"captureSelection"] boolValue];
  NSString* windowId = asString(request[@"entryWindowId"]);
  if (![action isEqualToString:@"manage"] || !exactTrue || ![[NSUUID alloc] initWithUUIDString:windowId]
      || (request[@"workspace"] && !asString(request[@"workspace"]).isAbsolutePath))
    return failure(@"INVALID_REQUEST", bridgeText(@"侧栏管理入口请求无效。"));
  for (NSString* key in request) if (![allowed containsObject:key])
    return failure(@"INVALID_REQUEST", bridgeText(@"侧栏管理入口不能混用目标快照或操作参数。"));
  return nil;
}

NSDictionary* decodeResponse(NSData* data) {
  NSDictionary* response = asDictionary([NSJSONSerialization JSONObjectWithData:data options:0 error:nil]);
  if (response.count) return response;
  NSString* text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  for (NSString* line in [[text componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet] reverseObjectEnumerator]) {
    response = asDictionary([NSJSONSerialization JSONObjectWithData:[line dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil]);
    if (response.count) return response;
  }
  return @{};
}

// A successfully read task can itself be failed. Preserve its phase and ID;
// only request/transport errors are converted into a command failure envelope.
id responseOperationError(NSDictionary* response) {
  NSDictionary* payload = unwrap(response);
  id outerError = response[@"error"], payloadError = payload[@"error"];
  if (outerError == NSNull.null) outerError = nil;
  if (payloadError == NSNull.null) payloadError = nil;
  if (response[@"ok"] && ![response[@"ok"] boolValue]) return outerError ?: payloadError;
  if (payload != response && outerError) return outerError;
  NSString* taskId = asString(payload[@"taskId"] ?: payload[@"id"]);
  if (taskId.length && [@[@"queued", @"preparing", @"rendering", @"validating", @"applying", @"completed", @"cancelled", @"failed", @"outcome-unknown"] containsObject:asString(payload[@"phase"])])
    return nil;
  return payloadError;
}

NSDictionary* runCommand(NSDictionary* config, NSString* action, NSDictionary* request, NSInteger timeoutMs) {
  NSArray<NSString*>* invocation = hotion::cliInvocation(config);
  if (!invocation.count)
    return failure(@"INSTALL_MISSING", bridgeText(@"找不到 MotionHarness 主程序。请安装或升级 CLI 后点击“修复连接”。"));
  NSData* body = [NSJSONSerialization dataWithJSONObject:request options:0 error:nil];
  NSTask* task = [NSTask new];
  task.executableURL = [NSURL fileURLWithPath:invocation.firstObject];
  NSMutableArray* arguments = [[invocation subarrayWithRange:NSMakeRange(1, invocation.count - 1)] mutableCopy];
  [arguments addObjectsFromArray:@[@"bridge", @"davinci"]];
  if ([@[@"entry-inspect", @"entry-prepare"] containsObject:action]) [arguments addObjectsFromArray:@[@"entry", [action substringFromIndex:6]]];
  else if ([action isEqualToString:@"legacy-entry"]) [arguments addObjectsFromArray:@[@"legacy", @"entry"]];
  else [arguments addObject:action];
  [arguments addObjectsFromArray:@[@"--json", [[NSString alloc] initWithData:body encoding:NSUTF8StringEncoding]]];
  task.arguments = arguments;
  task.environment = hotion::commandEnvironment(config);
  task.standardInput = NSFileHandle.fileHandleWithNullDevice;
  NSPipe* outputPipe = [NSPipe pipe];
  NSPipe* errorPipe = [NSPipe pipe];
  task.standardOutput = outputPipe;
  task.standardError = errorPipe;
  NSError* error = nil;
  if (![task launchAndReturnError:&error])
    return failure(@"PROCESS_START_FAILED", bridgeText(@"无法启动 MotionHarness，请修复组件安装。"));
  // A timeout never reports a mutation as safely failed. The task may already
  // have been accepted; the next action must inspect the existing task state.
  BOOL timedOut = NO;
  const int descriptors[] = {outputPipe.fileHandleForReading.fileDescriptor, errorPipe.fileHandleForReading.fileDescriptor};
  for (int descriptor : descriptors) fcntl(descriptor, F_SETFL, fcntl(descriptor, F_GETFL) | O_NONBLOCK);
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
  NSMutableData* output = [NSMutableData data];
  NSMutableData* diagnostics = [NSMutableData data];
  NSMutableData* streams[] = {output, diagnostics};
  bool open[] = {true, true};
  const auto drain = [&] {
    for (int index = 0; index < 2; ++index) {
      if (!open[index]) continue;
      while (true) {
        char buffer[4096];
        const auto count = read(descriptors[index], buffer, sizeof(buffer));
        if (count > 0) {
          if (streams[index].length < 1024 * 1024)
            [streams[index] appendBytes:buffer length:MIN(static_cast<NSUInteger>(count), 1024 * 1024 - streams[index].length)];
          continue;
        }
        if (count == 0 || (errno != EAGAIN && errno != EINTR)) open[index] = false;
        break;
      }
    }
  };
  while (true) {
    drain();
    if (!task.running) { drain(); break; }
    if (std::chrono::steady_clock::now() >= deadline) {
      timedOut = YES;
      if (task.running) [task terminate];
      std::this_thread::sleep_for(std::chrono::milliseconds(200));
      if (task.running) kill(task.processIdentifier, SIGKILL);
      break;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
  }
  [task waitUntilExit];
  drain();
  if (timedOut) return failure(@"OUTCOME_UNKNOWN", bridgeText(@"等待超时。请求可能仍在处理，请先查看现有任务状态。"));
  NSDictionary* response = decodeResponse(output);
  if (!response.count) response = decodeResponse(diagnostics);
  NSDictionary* payload = unwrap(response);
  id rawError = responseOperationError(response);
  if (task.terminationStatus != 0 && !rawError) rawError = payload[@"error"];
  if (rawError == NSNull.null) rawError = nil;
  if (task.terminationStatus != 0 || rawError || (response[@"ok"] && ![response[@"ok"] boolValue])) {
    NSDictionary* errorData = asDictionary(rawError);
    // The public CLI also emits a flat errorResult on nonzero exit.
    if (!rawError && task.terminationStatus != 0 && asString(response[@"code"]).length) errorData = response;
    NSString* message = conciseMessage([rawError isKindOfClass:NSString.class] ? rawError : errorData[@"message"] ?: response[@"message"]);
    NSString* code = asString(errorData[@"code"] ?: response[@"code"]);
    NSMutableDictionary* result = [failure(code.length ? code : @"REQUEST_FAILED", message.length ? message : bridgeText(@"操作没有完成。请运行桥接诊断查看详情。")) mutableCopy];
    NSMutableDictionary* normalizedError = [result[@"error"] mutableCopy];
    // Preserve typed refusal metadata for narrowly scoped recovery decisions;
    // no stage is invented for transport errors or unstructured diagnostics.
    if (asString(errorData[@"stage"]).length) normalizedError[@"stage"] = errorData[@"stage"];
    id retryable = errorData[@"retryable"];
    if (retryable && CFGetTypeID((__bridge CFTypeRef)retryable) == CFBooleanGetTypeID()) normalizedError[@"retryable"] = retryable;
    result[@"error"] = normalizedError;
    return result;
  }
  if (!response.count) return failure(@"INVALID_RESPONSE", bridgeText(@"未收到有效状态。请运行桥接诊断查看详情。"));
  return response;
}
}  // namespace

@interface QuietPanel : NSPanel
@property(nonatomic) BOOL acceptsInteraction;
@end
@implementation QuietPanel
- (BOOL)canBecomeKeyWindow { return self.acceptsInteraction; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

@interface StatusController : NSObject <NSApplicationDelegate, NSWindowDelegate>
@property(nonatomic, strong) NSDictionary* config;
@property(nonatomic, strong) NSMutableDictionary* request;
@property(nonatomic, copy) NSString* action;
@property(nonatomic, copy) NSString* identity;
@property(nonatomic) BOOL headless;
@property(nonatomic) NSInteger timeoutMs;
@property(nonatomic) BOOL finished;
@property(nonatomic) BOOL mediaUpdate;
@property(nonatomic) BOOL failed;
@property(nonatomic) BOOL hidden;
@property(nonatomic, strong) QuietPanel* panel;
@property(nonatomic, strong) NSTextField* message;
@property(nonatomic, strong) NSTextField* hint;
@property(nonatomic, strong) NSProgressIndicator* progress;
@property(nonatomic, strong) NSDictionary* finalResponse;
- (void)layoutMessage;
@end

@implementation StatusController
- (void)applicationDidFinishLaunching:(NSNotification*)notification {
  (void)notification;
  self.panel = [[QuietPanel alloc] initWithContentRect:NSMakeRect(0, 0, 356, 126)
    styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskNonactivatingPanel
    backing:NSBackingStoreBuffered defer:NO];
  self.panel.title = bridgeText(@"MotionHarness 桥接组件");
  self.panel.level = NSFloatingWindowLevel;
  self.panel.hidesOnDeactivate = NO;
  self.panel.releasedWhenClosed = NO;
  self.panel.delegate = self;
  self.panel.collectionBehavior = NSWindowCollectionBehaviorMoveToActiveSpace | NSWindowCollectionBehaviorFullScreenAuxiliary;
  self.progress = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(22, 62, 22, 22)];
  self.progress.style = NSProgressIndicatorStyleSpinning;
  [self.progress startAnimation:nil];
  [self.panel.contentView addSubview:self.progress];
  self.message = [NSTextField wrappingLabelWithString:@""];
  self.message.frame = NSMakeRect(58, 45, 276, 49);
  self.message.font = [NSFont systemFontOfSize:14 weight:NSFontWeightMedium];
  self.message.maximumNumberOfLines = 0;
  self.message.lineBreakMode = NSLineBreakByWordWrapping;
  [self.panel.contentView addSubview:self.message];
  self.hint = [NSTextField labelWithString:passiveStatusHint(NO, NO)];
  self.hint.frame = NSMakeRect(22, 16, 312, 17);
  self.hint.font = [NSFont systemFontOfSize:11];
  self.hint.textColor = NSColor.secondaryLabelColor;
  [self.panel.contentView addSubview:self.hint];
  [self.panel center];
  [self.panel orderFront:nil];
  [NSDistributedNotificationCenter.defaultCenter addObserver:self selector:@selector(reveal:)
    name:revealNotification object:self.identity suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
  [self begin];
}

- (void)reveal:(NSNotification*)notification {
  (void)notification;
  dispatch_async(dispatch_get_main_queue(), ^{
    self.hidden = NO;
    [self.panel orderFront:nil];
  });
}

- (BOOL)windowShouldClose:(NSWindow*)sender {
  [sender orderOut:nil];
  self.hidden = YES;
  if (self.finished) [self quit];
  return NO;
}

- (void)show:(NSString*)message {
  if (self.headless) return;
  self.message.stringValue = bridgeText(message);
  [self layoutMessage];
}

- (void)layoutMessage {
  const CGFloat height = passiveMessageHeight(self.message.stringValue);
  const CGFloat contentHeight = MAX(126, height + 77);
  self.message.frame = NSMakeRect(58, 45, 276, height);
  self.progress.frame = NSMakeRect(22, contentHeight - 64, 22, 22);
  NSRect oldFrame = self.panel.frame;
  NSRect frame = [self.panel frameRectForContentRect:NSMakeRect(0, 0, 356, contentHeight)];
  frame.origin = NSMakePoint(oldFrame.origin.x, NSMaxY(oldFrame) - frame.size.height);
  // Grow downward from the same top edge; keep instructions on screen without
  // activating the panel or changing the user's focused Resolve window.
  if (self.panel.screen) frame.origin.y = MAX(frame.origin.y, NSMinY(self.panel.screen.visibleFrame));
  [self.panel setFrame:frame display:YES];
}

- (void)begin {
  if ([self.action isEqualToString:@"error"]) {
    NSString* message = conciseMessage(self.request[@"message"]);
    [self complete:failure(asString(self.request[@"code"]), message) message:message failed:YES];
    return;
  }
  if ([self.action isEqualToString:@"repair"]) {
    [self show:bridgeText(@"正在修复 MotionHarness 连接…")];
    NSMutableDictionary* request = [NSMutableDictionary dictionaryWithObject:@YES forKey:@"repairConnection"];
    if (self.request[@"workspace"]) request[@"workspace"] = self.request[@"workspace"];
    [self invoke:@"doctor" request:request]; return;
  }
  if ([self.action isEqualToString:@"legacy"]) {
    NSDictionary* clicked = asDictionary(self.request[@"clicked"]);
    if (!asString(clicked[@"projectId"]).length || !asString(clicked[@"timelineId"]).length || !asString(clicked[@"itemId"]).length) {
      [self complete:failure(@"SELECTION_UNAVAILABLE", bridgeText(@"旧入口缺少点击时的片段身份，请修复旧入口转发。")) message:bridgeText(@"旧入口缺少点击时的片段身份，请修复旧入口转发。") failed:YES]; return;
    }
    [self show:bridgeText(@"正在定位旧片段的工程…")];
    [self invoke:@"legacy-entry" request:self.request]; return;
  }
  self.mediaUpdate = [self.action isEqualToString:@"update"];
  if (self.mediaUpdate) self.hint.stringValue = previewRefreshHint();
  [self show:self.request[@"ofxSource"] ? bridgeText(@"正在核对素材关联…") : [self.action isEqualToString:@"edit"] ? bridgeText(@"正在打开工程…") : bridgeText(@"正在提交请求…")];
  [self invoke:self.action request:self.request];
}

- (void)invoke:(NSString*)action request:(NSDictionary*)request {
  // Recovery can synchronously inspect and restore several native checkpoints.
  // Match the public CLI deadline without blocking the window's main thread.
  const NSInteger timeout = !self.headless && [action isEqualToString:@"recover"] ? MAX(self.timeoutMs, 915000) : self.timeoutMs;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @autoreleasepool {
      NSDictionary* response = runCommand(self.config, action, request, timeout);
      dispatch_async(dispatch_get_main_queue(), ^{ [self received:response]; });
    }
  });
}

- (void)received:(NSDictionary*)response {
  NSDictionary* payload = unwrap(response);
  NSDictionary* error = asDictionary(responseOperationError(response));
  if (error.count || (response[@"ok"] && ![response[@"ok"] boolValue])) {
    NSString* message = asString(error[@"message"]);
    [self complete:response message:message.length ? message : bridgeText(@"操作没有完成，请检查桥接连接。") failed:YES];
    return;
  }
  if ([self.action isEqualToString:@"legacy"]) {
    NSString* expected = [asString(self.request[@"action"]) isEqualToString:@"more"] ? @"manage" : @"edit";
    NSMutableDictionary* next = [asDictionary(payload[@"request"]) mutableCopy];
    NSDictionary* selected = asDictionary(next[@"selection"]), *clicked = asDictionary(self.request[@"clicked"]);
    BOOL valid = [payload[@"resolved"] boolValue] && [asString(payload[@"action"]) isEqual:expected]
      && [asString(selected[@"bindingId"]) isEqual:asString(self.request[@"bindingId"])]
      && [asString(selected[@"sourceId"]) isEqual:asString(self.request[@"sourceId"])]
      && [asString(asDictionary(selected[@"scope"])[@"projectId"]) isEqual:asString(clicked[@"projectId"])]
      && [asString(selected[@"timelineId"]) isEqual:asString(clicked[@"timelineId"])]
      && [asString(selected[@"itemId"]) isEqual:asString(clicked[@"itemId"])]
      && asString(selected[@"mediaPoolItemId"]).length && asString(selected[@"artifactId"]).length;
    if (!valid) { [self complete:failure(@"INVALID_RESPONSE", bridgeText(@"旧入口没有返回可核对的片段身份。")) message:bridgeText(@"旧入口没有返回可核对的片段身份。") failed:YES]; return; }
    if (self.request[@"workspace"]) next[@"workspace"] = self.request[@"workspace"];
    self.action = expected; self.request = next;
    [self begin]; return;
  }
  if ([self.action isEqualToString:@"status"]) {
    if (payload[@"installed"] && ![payload[@"installed"] boolValue]) {
      [self complete:response message:bridgeText(@"达芬奇桥接组件尚未安装。") failed:YES];
      return;
    }
    if (payload[@"connected"] && ![payload[@"connected"] boolValue]) {
      NSString* reason = conciseMessage(payload[@"reason"]);
      [self complete:response message:reason.length ? reason : bridgeText(@"达芬奇尚未连接，请检查连接状态。") failed:YES];
      return;
    }
  }
  NSDictionary* task = asDictionary(payload[@"task"]);
  if (!task.count) task = asDictionary(payload[@"activeTask"]);
  if (!task.count && payload[@"phase"]) task = payload;
  NSString* phase = asString(task[@"phase"]);
  if ([@[@"update", @"apply", @"restore", @"sync"] containsObject:asString(task[@"operation"])] && ![asDictionary(task[@"request"])[@"associationOnly"] boolValue]) self.mediaUpdate = YES;
  NSString* taskId = asString(task[@"taskId"] ?: task[@"id"]);
  NSDictionary* labels = @{
    @"queued": bridgeText(@"任务已排队…"), @"preparing": bridgeText(@"正在准备工程…"), @"rendering": bridgeText(@"正在渲染视频…"),
    @"validating": bridgeText(@"正在检查视频…"), @"applying": bridgeText(@"正在更新达芬奇…"),
    @"completed": bridgeText(@"视频已更新"), @"failed": bridgeText(@"更新失败，请查看任务详情。"), @"cancelled": bridgeText(@"任务已取消"),
    @"outcome-unknown": bridgeText(@"更新结果待核实，请先查看任务状态。")
  };
  if ([phase isEqualToString:@"completed"] || [phase isEqualToString:@"cancelled"]) {
    NSString* message = labels[phase];
    if ([phase isEqualToString:@"completed"]) {
      NSString* operation = asString(task[@"operation"]);
      if ([operation isEqualToString:@"render"]) message = bridgeText(@"视频已生成，尚未更新到达芬奇。");
      else if ([operation isEqualToString:@"adopt"]) message = bridgeText(@"视频已准备，尚未更新到达芬奇。");
      else if ([operation isEqualToString:@"duplicate"]) message = bridgeText(@"独立副本已创建");
      else if ([operation isEqualToString:@"restore"] && [asDictionary(task[@"request"])[@"associationOnly"] boolValue]) message = bridgeText(@"工程关联已修复");
      else if ([operation isEqualToString:@"send"]) message = bridgeText(@"视频已发送到达芬奇");
      else if (!self.mediaUpdate) message = bridgeText(@"任务已完成");
    }
    [self complete:response message:message failed:NO];
  } else if ([phase isEqualToString:@"failed"] || [phase isEqualToString:@"outcome-unknown"]) {
    id taskError = task[@"error"];
    NSString* detail = conciseMessage([taskError isKindOfClass:NSString.class] ? taskError : asDictionary(taskError)[@"message"]);
    [self complete:response message:detail.length ? detail : labels[phase] failed:YES];
  } else if (taskId.length && phase.length && labels[phase]) {
    [self show:labels[phase]];
    NSMutableDictionary* poll = [NSMutableDictionary dictionaryWithObject:taskId forKey:@"taskId"];
    if (self.request[@"workspace"]) poll[@"workspace"] = self.request[@"workspace"];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
      [self invoke:@"task" request:poll];
    });
  } else if ([self.action isEqualToString:@"repair"]) {
    BOOL repaired = [payload[@"repaired"] boolValue] && [payload[@"connected"] boolValue];
    [self complete:response message:repaired ? bridgeText(@"MotionHarness 连接已修复，可重新点击编辑或更新。")
      : conciseMessage(payload[@"reason"] ?: bridgeText(@"连接尚未恢复，请运行 mh bridge davinci install 修复组件。")) failed:!repaired];
  } else if ([self.action isEqualToString:@"status"]) {
    NSDictionary* binding = asDictionary(payload[@"binding"]);
    NSString* state = asString(binding[@"state"]);
    NSDictionary* states = @{@"ready-preview": bridgeText(@"预览视频已关联，暂无进行中的任务。"), @"ready-final": bridgeText(@"最终视频已关联，暂无进行中的任务。"),
      @"manual-pinned": bridgeText(@"当前使用手动指定的视频版本。"), @"version-unverified": bridgeText(@"视频版本尚待核实，请查看任务详情。"),
      @"source-missing": bridgeText(@"找不到源工程，请从侧栏“更多…”重新定位。"), @"failed": bridgeText(@"关联需要检查，请从侧栏“更多…”查看。"),
      @"unsupported": bridgeText(@"当前片段暂不支持更新，请查看任务详情。"), @"unbound": bridgeText(@"此片段尚未完成关联。"),
      @"rendering": bridgeText(@"关联标记为渲染中，但未找到活跃任务，请查看任务详情。"), @"stale": bridgeText(@"工程已修改，可以更新达芬奇视频。")};
    NSString* message = states[state] ?: (binding.count ? bridgeText(@"达芬奇已连接，暂无进行中的任务。") : bridgeText(@"达芬奇已连接，未找到此片段的关联。"));
    [self complete:response message:message failed:!binding.count || [@[@"source-missing", @"failed", @"unsupported", @"unbound", @"rendering"] containsObject:state]];
  } else {
    [self complete:response message:[self.action isEqualToString:@"edit"] ? bridgeText(@"工程打开请求已完成") : bridgeText(@"请求已受理") failed:NO];
  }
}

- (void)complete:(NSDictionary*)response message:(NSString*)message failed:(BOOL)failed {
  self.finished = YES;
  self.failed = failed;
  NSMutableDictionary* result = [response mutableCopy];
  result[@"statusMessage"] = message;
  self.finalResponse = result;
  self.hint.stringValue = self.mediaUpdate && !failed ? previewRefreshHint() : passiveStatusHint(YES, failed);
  [self show:message];
  [self.progress stopAnimation:nil];
  self.progress.hidden = YES;
  if (self.headless || self.hidden) { [self quit]; return; }
  if (!failed) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (self.mediaUpdate ? 3500 : 1500) * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ [self quit]; });
}

- (void)quit {
  printResponse(self.finalResponse ?: @{});
  exit(self.failed ? 1 : 0);
}
@end

#include "management.hpp"

int main(int argc, char** argv) {
  @autoreleasepool {
    NSMutableDictionary* arguments = [NSMutableDictionary dictionary];
    BOOL headless = NO;
    for (int index = 1; index < argc; ++index) {
      NSString* key = [NSString stringWithUTF8String:argv[index]];
      if ([key isEqualToString:@"--headless"]) { headless = YES; continue; }
      if (index + 1 >= argc) { printResponse(failure(@"INVALID_REQUEST", bridgeText(@"缺少请求参数。"))); return 1; }
      arguments[key] = [NSString stringWithUTF8String:argv[++index]];
    }
    NSString* configPath = asString(arguments[@"--config"]);
    NSString* action = asString(arguments[@"--action"]);
    if (!configPath.isAbsolutePath || ![@[@"edit", @"update", @"status", @"task", @"error", @"manage", @"legacy", @"repair"] containsObject:action]) {
      printResponse(failure(@"INVALID_REQUEST", bridgeText(@"状态窗口请求无效。"))); return 1;
    }
    NSData* bytes = [NSData dataWithContentsOfFile:configPath];
    NSDictionary* config = bytes ? asDictionary([NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil]) : @{};
    NSData* requestData = [asString(arguments[@"--request"]) dataUsingEncoding:NSUTF8StringEncoding];
    NSMutableDictionary* request = [asDictionary([NSJSONSerialization JSONObjectWithData:requestData options:0 error:nil]) mutableCopy];
    if (config[@"workspace"] && !request[@"workspace"]) request[@"workspace"] = config[@"workspace"];
    NSDictionary* reviewError = selectionReviewError(config, action, request);
    if (reviewError) { printResponse(reviewError); return 1; }
    if ([action isEqualToString:@"update"] && !request[@"idempotencyKey"]) request[@"idempotencyKey"] = NSUUID.UUID.UUIDString;
    NSDictionary* selection = asDictionary(request[@"selection"]);
    NSDictionary* clicked = asDictionary(request[@"clicked"]);
    NSString* targetIdentity = [action isEqualToString:@"legacy"]
      ? [@[asString(request[@"workspaceKey"]), asString(request[@"bindingId"]), asString(request[@"action"]),
           asString(clicked[@"projectId"]), asString(clicked[@"timelineId"]), asString(clicked[@"itemId"])] componentsJoinedByString:@"\n"]
      : [action isEqualToString:@"manage"]
      ? [@[asString(asDictionary(selection[@"scope"])[@"databaseId"]), asString(asDictionary(selection[@"scope"])[@"projectId"]),
           asString(selection[@"timelineId"]), asString(selection[@"itemId"])] componentsJoinedByString:@"\n"] : asString(request[@"bindingId"]);
    if ([request[@"captureSelection"] boolValue]) {
      targetIdentity = [NSString stringWithUTF8String:hotion::ofxReviewIdentity(asString(request[@"entryWindowId"]).UTF8String).c_str()];
    }
    if (request[@"ofxSource"]) {
      if (![config[@"ofxSourceProtocol"] isEqual:@1]) {
        printResponse(failure(@"INSTALL_INCOMPATIBLE", bridgeText(@"侧栏需要支持源身份核对的新版桥接组件。"))); return 1;
      }
      NSDictionary* source = asDictionary(request[@"ofxSource"]);
      NSString* path = asString(source[@"path"]);
      if (!path.isAbsolutePath || source.count != 1 || request[@"selection"] ||
          ![@[@"edit", @"update", @"status", @"manage"] containsObject:action]) {
        printResponse(failure(@"INVALID_REQUEST", bridgeText(@"侧栏来源快照无效。"))); return 1;
      }
      if ([action isEqualToString:@"manage"] && ![config[@"ofxManagementProtocol"] isEqual:@1]) { printResponse(failure(@"INSTALL_INCOMPATIBLE", bridgeText(@"请更新桥接组件后使用更多操作。"))); return 1; }
      targetIdentity = [NSString stringWithUTF8String:hotion::ofxSourceIdentity(path.UTF8String).c_str()];
    }
    const auto identityValue = hotion::statusIdentity(action.UTF8String, asString(request[@"workspace"]).UTF8String, targetIdentity.UTF8String);
    NSString* identity = [NSString stringWithUTF8String:identityValue.c_str()];
    NSString* directory = [[configPath stringByDeletingLastPathComponent] stringByAppendingPathComponent:@"status"];
    NSError* directoryError = nil;
    if (![[NSFileManager defaultManager] createDirectoryAtPath:directory withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:&directoryError]) {
      printResponse(failure(@"STATUS_UNAVAILABLE", bridgeText(@"无法保存本地请求状态。"))); return 1;
    }
    NSString* lockPath = [directory stringByAppendingPathComponent:[identity stringByAppendingString:@".lock"]];
    const int lock = open(lockPath.fileSystemRepresentation, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (lock < 0) { printResponse(failure(@"STATUS_UNAVAILABLE", bridgeText(@"无法打开本地请求状态。"))); return 1; }
    if (flock(lock, LOCK_EX | LOCK_NB) != 0) {
      [NSDistributedNotificationCenter.defaultCenter postNotificationName:revealNotification object:identity userInfo:nil deliverImmediately:YES];
      printResponse(@{@"ok":@YES,@"duplicate":@YES}); close(lock); return 0;
    }
    // Keep the lock until process exit, including while a closed panel monitors
    // its accepted task. A later click reveals the same window instead of a second task.
    StatusController* controller = ([action isEqualToString:@"manage"] || ([action isEqualToString:@"legacy"] && [asString(request[@"action"]) isEqualToString:@"more"])) ? [ManagementController new] : [StatusController new];
    controller.config = config;
    controller.request = request;
    controller.action = action;
    controller.identity = identity;
    controller.headless = headless;
    controller.timeoutMs = headless && [arguments[@"--timeout-ms"] integerValue] > 0
      ? MIN([arguments[@"--timeout-ms"] integerValue], 120000) : 120000;
    if (headless) { [controller begin]; dispatch_main(); }
    NSApplication* app = NSApplication.sharedApplication;
    [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
    app.delegate = controller;
    [app run];
    close(lock);
  }
  return 0;
}
