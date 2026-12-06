#import <Foundation/Foundation.h>

#include <ofxCore.h>
#include <ofxImageEffect.h>
#include <ofxParam.h>
#include <ofxProperty.h>

#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <mutex>
#include <spawn.h>
#include <string>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#include <vector>
#include <crt_externs.h>

#include "passthrough.hpp"
#include "status_identity.hpp"
#include "command_environment.hpp"
#include "localization.hpp"
#include "cli_connection.hpp"

namespace {

OfxHost* host = nullptr;
const OfxPropertySuiteV1* properties = nullptr;
const OfxImageEffectSuiteV1* effects = nullptr;
const OfxParameterSuiteV1* parameters = nullptr;

constexpr auto pluginId = "com.hotionharness.bridge.davinci";
// Resolve's documented source-path extension uses the standard property suite.
constexpr auto resolveSourceFilePath = "OfxImageEffectPropSrcFilePath";
constexpr auto editName = "editSource";
constexpr auto updateName = "updateVideo";
constexpr auto moreName = "moreActions";
constexpr auto statusName = "checkStatus";
constexpr auto repairName = "repairConnection";
constexpr auto messageName = "bridgeStatus";
constexpr auto bindingName = "bindingId";

struct Response {
  std::string message;
  std::string taskId;
};

std::string utf8(id value) {
  return [value isKindOfClass:[NSString class]] ? [(NSString*)value UTF8String] : "";
}

NSDictionary* dictionary(id value) {
  return [value isKindOfClass:[NSDictionary class]] ? value : @{};
}

Response describeResponse(const std::string& data, int exitCode) {
  NSData* bytes = [NSData dataWithBytes:data.data() length:data.size()];
  NSDictionary* root = dictionary([NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil]);
  NSDictionary* value = dictionary(root[@"result"] ?: root[@"data"] ?: root);
  const auto statusMessage = utf8(root[@"statusMessage"]);
  if (!statusMessage.empty()) return {statusMessage, ""};
  NSDictionary* error = dictionary(root[@"error"] ?: value[@"error"]);
  if (exitCode != 0 || error.count) {
    auto message = utf8(error[@"message"]);
    return {message.empty() ? bridgeLabel("请求失败，请运行 mh bridge davinci doctor 检查连接。") : message, ""};
  }
  NSDictionary* task = dictionary(value[@"task"] ?: value[@"activeTask"]);
  if (!task.count && value[@"phase"]) task = value;
  const auto taskId = utf8(task[@"id"] ?: value[@"taskId"]);
  NSString* phase = task[@"phase"] ?: task[@"state"];
  NSDictionary* labels = @{
    @"queued": bridgeText(@"任务已排队"), @"preparing": bridgeText(@"正在准备工程"), @"rendering": bridgeText(@"正在渲染视频"),
    @"validating": bridgeText(@"正在检查视频"), @"applying": bridgeText(@"正在更新达芬奇"), @"completed": bridgeText(@"更新完成"),
    @"failed": bridgeText(@"更新失败，请查看任务详情"), @"cancelled": bridgeText(@"任务已取消"),
    @"outcome-unknown": bridgeText(@"正在核实更新结果，请勿重复更新")
  };
  if (phase && labels[phase]) return {utf8(labels[phase]), taskId};
  if (!root.count) return {bridgeLabel("请求已结束，但未收到有效状态；请查看诊断。"), ""};
  if ([root[@"duplicate"] boolValue]) return {bridgeLabel("请求正在处理中，请查看已有状态提示。"), ""};
  return {bridgeLabel("请在管理窗口中核对工程和查看状态。"), taskId};
}

// A worker owns no host handles. Host suites are only called by host callbacks.
class Command {
 public:
  ~Command() {
    cancelled.store(true);
    if (worker.joinable()) worker.join();
  }

  bool start(std::string command, std::string sourcePath) {
    if (running.exchange(true)) return false;
    if (worker.joinable()) worker.join();
    cancelled.store(false);
    worker = std::thread([this, command = std::move(command), sourcePath = std::move(sourcePath)] {
      @autoreleasepool {
        auto result = execute(command, sourcePath);
        {
          std::lock_guard<std::mutex> guard(mutex);
          response = std::move(result);
          hasResponse = true;
        }
        running.store(false);
      }
    });
    return true;
  }

  bool consume(Response& value) {
    std::lock_guard<std::mutex> guard(mutex);
    if (!hasResponse) return false;
    value = response;
    hasResponse = false;
    return true;
  }

  bool busy() const { return running.load(); }

  void reveal() {
    std::string value;
    {
      std::lock_guard<std::mutex> guard(mutex);
      value = notificationIdentity;
    }
    if (!value.empty())
      [NSDistributedNotificationCenter.defaultCenter postNotificationName:@"com.hotionharness.status.reveal"
        object:[NSString stringWithUTF8String:value.c_str()] userInfo:nil deliverImmediately:YES];
  }

 private:
  Response execute(const std::string& action, const std::string& sourcePath) {
    // Only the per-user installation manifest selects an executable. Project
    // parameters cannot inject shell commands, environment, or executable paths.
    NSString* configPath = hotion::nativeConfigPath();
    if (!configPath.isAbsolutePath) return {bridgeLabel("组件配置路径必须是绝对路径。"), ""};
    NSDictionary* config = hotion::nativeConfig(configPath);
    if (![config[@"ofxSourceProtocol"] isEqual:@1])
      return {bridgeLabel("侧栏需要新版桥接组件，请先更新组件。未发送请求到旧版入口。"), ""};
    if (action == "manage" && ![config[@"ofxManagementProtocol"] isEqual:@1])
      return {bridgeLabel("请更新桥接组件后使用更多操作。"), ""};
    NSMutableDictionary* request = [NSMutableDictionary dictionary];
    if (action != "repair") request[@"ofxSource"] = @{@"path": [NSString stringWithUTF8String:sourcePath.c_str()]};
    if ([config[@"workspace"] isKindOfClass:[NSString class]]) request[@"workspace"] = config[@"workspace"];
    NSData* json = [NSJSONSerialization dataWithJSONObject:request options:0 error:nil];
    std::string input(static_cast<const char*>(json.bytes), json.length);
    NSString* statusExecutable = config[@"statusExecutable"];
    const bool hasStatusWindow = hotion::executableFile(statusExecutable);
    if (!hasStatusWindow) return {bridgeLabel("组件缺少状态窗口，请修复 MotionHarness 桥接组件安装。"), ""};
    std::vector<std::string> args{utf8(statusExecutable), "--config", utf8(configPath), "--action", action, "--request", input};
    {
      std::lock_guard<std::mutex> guard(mutex);
      notificationIdentity = hotion::statusIdentity(action, utf8(request[@"workspace"]), action == "repair" ? "" : hotion::ofxSourceIdentity(sourcePath));
    }
    std::vector<char*> argv;
    for (auto& argument : args) argv.push_back(argument.data());
    argv.push_back(nullptr);
    std::vector<std::string> environment;
    NSDictionary* childEnvironment = hotion::commandEnvironment(config);
    for (NSString* key in childEnvironment)
      environment.push_back(utf8(key) + "=" + utf8(childEnvironment[key]));
    std::vector<char*> envp;
    for (auto& variable : environment) envp.push_back(variable.data());
    envp.push_back(nullptr);

    int output[2];
    if (pipe(output) != 0) return {bridgeLabel("无法创建本地请求通道。"), ""};
    fcntl(output[0], F_SETFL, O_NONBLOCK);
    fcntl(output[0], F_SETFD, FD_CLOEXEC);
    fcntl(output[1], F_SETFD, FD_CLOEXEC);
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, output[1], STDOUT_FILENO);
    posix_spawn_file_actions_adddup2(&actions, output[1], STDERR_FILENO);
    posix_spawn_file_actions_addclose(&actions, output[0]);
    posix_spawn_file_actions_addclose(&actions, output[1]);
    posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
    pid_t pid = 0;
    const int spawned = posix_spawn(&pid, argv[0], &actions, nullptr, argv.data(), envp.data());
    posix_spawn_file_actions_destroy(&actions);
    close(output[1]);
    if (spawned != 0) {
      close(output[0]);
      return {bridgeLabel("无法启动 MotionHarness，请重新安装桥接组件。"), ""};
    }

    std::string text;
    int status = 0;
    bool stopped = false;
    const auto drain = [&] {
      char buffer[4096];
      ssize_t count;
      while ((count = read(output[0], buffer, sizeof(buffer))) > 0) {
        if (text.size() < 65536) text.append(buffer, std::min<std::size_t>(count, 65536 - text.size()));
      }
    };
    while (true) {
      drain();
      const pid_t waited = waitpid(pid, &status, WNOHANG);
      if (waited == pid || waited == -1) break;
      if (cancelled.load()) {
        stopped = true;
        kill(pid, SIGTERM);
        for (int i = 0; i < 10; ++i) {
          if (waitpid(pid, &status, WNOHANG) == pid) { pid = 0; break; }
          std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }
        if (pid != 0) { kill(pid, SIGKILL); waitpid(pid, &status, 0); }
        break;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    drain();
    close(output[0]);
    if (stopped) return {bridgeLabel("等待已结束；请求可能仍在后台处理，请先查看状态。"), ""};
    return describeResponse(text, WIFEXITED(status) ? WEXITSTATUS(status) : 1);
  }

  std::thread worker;
  std::atomic<bool> running{false};
  std::atomic<bool> cancelled{false};
  std::mutex mutex;
  bool hasResponse = false;
  Response response;
  std::string notificationIdentity;
};

struct Instance {
  OfxImageClipHandle source = nullptr;
  OfxImageClipHandle output = nullptr;
  OfxParamHandle message = nullptr;
  OfxParamHandle binding = nullptr;
  Command command;
};

OfxPropertySetHandle effectProperties(OfxImageEffectHandle effect) {
  OfxPropertySetHandle value = nullptr;
  effects->getPropertySet(effect, &value);
  return value;
}

Instance* instance(OfxImageEffectHandle effect) {
  void* value = nullptr;
  properties->propGetPointer(effectProperties(effect), kOfxPropInstanceData, 0, &value);
  return static_cast<Instance*>(value);
}

std::string stringProperty(OfxPropertySetHandle set, const char* name) {
  char* value = nullptr;
  if (properties->propGetString(set, name, 0, &value) != kOfxStatOK) return "";
  return value ? value : "";
}

void defineParameter(OfxParamSetHandle set, const char* type, const char* name,
                     const char* label, bool hidden = false) {
  OfxPropertySetHandle descriptor = nullptr;
  parameters->paramDefine(set, type, name, &descriptor);
  properties->propSetString(descriptor, kOfxPropLabel, 0, label);
  properties->propSetInt(descriptor, kOfxParamPropAnimates, 0, 0);
  properties->propSetInt(descriptor, kOfxParamPropEvaluateOnChange, 0, 0);
  properties->propSetInt(descriptor, kOfxParamPropCanUndo, 0, 0);
  properties->propSetInt(descriptor, kOfxParamPropSecret, 0, hidden ? 1 : 0);
  properties->propSetInt(descriptor, kOfxParamPropEnabled, 0, 1);
  if (std::strcmp(type, kOfxParamTypeString) == 0) {
    properties->propSetString(descriptor, kOfxParamPropDefault, 0, hidden ? "" : bridgeLabel("更新会影响此素材在工程中的全部引用"));
    properties->propSetInt(descriptor, kOfxParamPropPersistant, 0, hidden ? 1 : 0);
    if (!hidden) {
      properties->propSetString(descriptor, kOfxParamPropStringMode, 0, kOfxParamStringIsLabel);
    }
  }
}

OfxStatus describe(OfxImageEffectHandle effect) {
  auto descriptor = effectProperties(effect);
  properties->propSetString(descriptor, kOfxPropLabel, 0, bridgeLabel("MotionHarness 桥接组件"));
  properties->propSetString(descriptor, kOfxImageEffectPluginPropGrouping, 0, bridgeLabel("MotionHarness 桥接组件"));
  properties->propSetString(descriptor, kOfxPropPluginDescription, 0,
    "Edit or update this source video after verifying its media pool association. Image and alpha pass through unchanged.");
  properties->propSetString(descriptor, kOfxImageEffectPropSupportedContexts, 0, kOfxImageEffectContextFilter);
  properties->propSetString(descriptor, kOfxImageEffectPropSupportedPixelDepths, 0, kOfxBitDepthByte);
  properties->propSetString(descriptor, kOfxImageEffectPropSupportedPixelDepths, 1, kOfxBitDepthShort);
  properties->propSetString(descriptor, kOfxImageEffectPropSupportedPixelDepths, 2, kOfxBitDepthFloat);
  properties->propSetString(descriptor, kOfxImageEffectPluginRenderThreadSafety, 0, kOfxImageEffectRenderFullySafe);
  properties->propSetInt(descriptor, kOfxImageEffectPropSupportsTiles, 0, 1);
  properties->propSetInt(descriptor, kOfxImageEffectPropSupportsMultiResolution, 0, 1);
  properties->propSetInt(descriptor, kOfxImageEffectPropTemporalClipAccess, 0, 0);
  return kOfxStatOK;
}

OfxStatus describeContext(OfxImageEffectHandle effect) {
  for (const char* name : {kOfxImageEffectSimpleSourceClipName, kOfxImageEffectOutputClipName}) {
    OfxPropertySetHandle clip = nullptr;
    effects->clipDefine(effect, name, &clip);
    properties->propSetString(clip, kOfxImageEffectPropSupportedComponents, 0, kOfxImageComponentRGBA);
    properties->propSetInt(clip, kOfxImageEffectPropSupportsTiles, 0, 1);
  }
  OfxParamSetHandle set = nullptr;
  effects->getParamSet(effect, &set);
  defineParameter(set, kOfxParamTypePushButton, editName, bridgeLabel("编辑 MotionHarness 工程"));
  defineParameter(set, kOfxParamTypePushButton, updateName, bridgeLabel("更新此素材"));
  defineParameter(set, kOfxParamTypePushButton, statusName, bridgeLabel("查看状态"));
  defineParameter(set, kOfxParamTypePushButton, moreName, bridgeLabel("更多…"));
  defineParameter(set, kOfxParamTypePushButton, repairName, bridgeLabel("修复连接"));
  defineParameter(set, kOfxParamTypeString, messageName, bridgeLabel("状态"));
  defineParameter(set, kOfxParamTypeString, bindingName, "Binding", true);
  OfxPropertySetHandle page = nullptr;
  parameters->paramDefine(set, kOfxParamTypePage, "HotionHarness", &page);
  properties->propSetString(page, kOfxPropLabel, 0, bridgeLabel("MotionHarness 桥接组件"));
  const char* children[] = {editName, updateName, statusName, moreName, messageName, repairName};
  for (int i = 0; i < 6; ++i) properties->propSetString(page, kOfxParamPropPageChild, i, children[i]);
  return kOfxStatOK;
}

const char* connectionIssue(NSDictionary* config) {
  if (!config.count) return bridgeLabel("桥接配置缺失或损坏，请运行 mh bridge davinci install 修复组件。");
  if (![config[@"ofxSourceProtocol"] isEqual:@1]) return bridgeLabel("侧栏需要新版桥接组件，请先更新组件。未发送请求到旧版入口。");
  if (!hotion::executableFile(config[@"statusExecutable"])) return bridgeLabel("组件缺少状态窗口，请修复 MotionHarness 桥接组件安装。");
  if (!hotion::cliInvocation(config).count) return bridgeLabel("MotionHarness 未连接，请点击“修复连接”。");
  return nullptr;
}

OfxStatus refreshConnection(OfxImageEffectHandle effect) {
  auto* data = instance(effect);
  if (!data) return kOfxStatErrBadHandle;
  Response completed;
  if (data->command.consume(completed)) parameters->paramSetValue(data->message, completed.message.c_str());
  else if (!data->command.busy()) {
    const auto issue = connectionIssue(hotion::nativeConfig(hotion::nativeConfigPath()));
    parameters->paramSetValue(data->message, issue ?: bridgeLabel("MotionHarness 入口就绪；更新影响全部引用"));
  }
  return kOfxStatOK;
}

OfxStatus createInstance(OfxImageEffectHandle effect) {
  auto* data = new Instance;
  effects->clipGetHandle(effect, kOfxImageEffectSimpleSourceClipName, &data->source, nullptr);
  effects->clipGetHandle(effect, kOfxImageEffectOutputClipName, &data->output, nullptr);
  OfxParamSetHandle set = nullptr;
  effects->getParamSet(effect, &set);
  parameters->paramGetHandle(set, messageName, &data->message, nullptr);
  parameters->paramGetHandle(set, bindingName, &data->binding, nullptr);
  properties->propSetPointer(effectProperties(effect), kOfxPropInstanceData, 0, data);
  return refreshConnection(effect);
}

OfxStatus changed(OfxImageEffectHandle effect, OfxPropertySetHandle arguments) {
  auto* data = instance(effect);
  if (!data) return kOfxStatErrBadHandle;
  const auto name = stringProperty(arguments, kOfxPropName);
  Response completed;
  if (data->command.consume(completed)) {
    parameters->paramSetValue(data->message, completed.message.c_str());

  }
  if (stringProperty(arguments, kOfxPropChangeReason) != kOfxChangeUserEdited) return kOfxStatOK;
  if (name != editName && name != updateName && name != statusName && name != moreName && name != repairName) return kOfxStatOK;
  if (data->command.busy()) {
    parameters->paramSetValue(data->message, bridgeLabel("请求正在处理中，请查看已有状态提示。"));
    data->command.reveal();
    return kOfxStatOK;
  }
  // File/protocol checks are small and synchronous, so a broken connection is
  // visible on this click, not swallowed by the next asynchronous request.
  NSDictionary* config = hotion::nativeConfig(hotion::nativeConfigPath());
  const auto issue = connectionIssue(config);
  if (issue && (name != repairName || ![config[@"ofxSourceProtocol"] isEqual:@1]
      || !hotion::executableFile(config[@"statusExecutable"]))) {
    parameters->paramSetValue(data->message, issue);
    return kOfxStatOK;
  }
  if (name == repairName) {
    parameters->paramSetValue(data->message, bridgeLabel("连接修复结果见提示窗"));
    data->command.start("repair", "");
    return kOfxStatOK;
  }
  // Read the host's source on every click. Persisted/copyable parameters never identify media.
  const auto path = stringProperty(effectProperties(effect), resolveSourceFilePath);
  if (path.empty() || path.front() != '/') {
    parameters->paramSetValue(data->message, bridgeLabel("达芬奇未提供此效果的源视频路径。请从工作区菜单管理片段。"));
    return kOfxStatOK;
  }
  const std::string action = name == editName ? "edit" : name == updateName ? "update" : name == moreName ? "manage" : "status";
  parameters->paramSetValue(data->message, bridgeLabel("状态见提示窗；更新影响全部引用"));
  data->command.start(action, path);
  return kOfxStatOK;
}

struct Image {
  OfxPropertySetHandle value = nullptr;
  ~Image() { if (value) effects->clipReleaseImage(value); }
};

hotion::Pixels pixels(OfxPropertySetHandle image) {
  void* data = nullptr;
  int bounds[4] = {}, rowBytes = 0;
  properties->propGetPointer(image, kOfxImagePropData, 0, &data);
  properties->propGetIntN(image, kOfxImagePropBounds, 4, bounds);
  properties->propGetInt(image, kOfxImagePropRowBytes, 0, &rowBytes);
  const auto depth = stringProperty(image, kOfxImageEffectPropPixelDepth);
  const auto components = stringProperty(image, kOfxImageEffectPropComponents);
  const std::size_t channelBytes = depth == kOfxBitDepthByte ? 1 : depth == kOfxBitDepthShort ? 2 :
                                   depth == kOfxBitDepthFloat ? 4 : 0;
  if (!channelBytes || components != kOfxImageComponentRGBA) throw std::invalid_argument("Unsupported pixels");
  return {static_cast<unsigned char*>(data), {bounds[0], bounds[1], bounds[2], bounds[3]}, rowBytes, channelBytes * 4};
}

OfxStatus render(OfxImageEffectHandle effect, OfxPropertySetHandle arguments) {
  // No process, file, network, UI, polling, or task actions are allowed here.
  auto* data = instance(effect);
  double time = 0;
  int window[4] = {};
  properties->propGetDouble(arguments, kOfxPropTime, 0, &time);
  properties->propGetIntN(arguments, kOfxImageEffectPropRenderWindow, 4, window);
  Image source, output;
  effects->clipGetImage(data->source, time, nullptr, &source.value);
  if (effects->clipGetImage(data->output, time, nullptr, &output.value) != kOfxStatOK || !output.value)
    return kOfxStatFailed;
  auto target = pixels(output.value);
  auto input = source.value ? pixels(source.value) : hotion::Pixels{nullptr, {}, 0, target.pixelBytes};
  hotion::copyPixels(input, target, {window[0], window[1], window[2], window[3]});
  return kOfxStatOK;
}

OfxStatus entry(const char* action, const void* handle, OfxPropertySetHandle inArgs, OfxPropertySetHandle outArgs) {
  @autoreleasepool {
    try {
      auto effect = reinterpret_cast<OfxImageEffectHandle>(const_cast<void*>(handle));
      if (std::strcmp(action, kOfxActionLoad) == 0) {
        properties = static_cast<const OfxPropertySuiteV1*>(host->fetchSuite(host->host, kOfxPropertySuite, 1));
        effects = static_cast<const OfxImageEffectSuiteV1*>(host->fetchSuite(host->host, kOfxImageEffectSuite, 1));
        parameters = static_cast<const OfxParameterSuiteV1*>(host->fetchSuite(host->host, kOfxParameterSuite, 1));
        return properties && effects && parameters ? kOfxStatOK : kOfxStatErrMissingHostFeature;
      }
      if (std::strcmp(action, kOfxActionDescribe) == 0) return describe(effect);
      if (std::strcmp(action, kOfxImageEffectActionDescribeInContext) == 0) return describeContext(effect);
      if (std::strcmp(action, kOfxActionCreateInstance) == 0) return createInstance(effect);
      if (std::strcmp(action, kOfxActionDestroyInstance) == 0) {
        delete instance(effect);
        properties->propSetPointer(effectProperties(effect), kOfxPropInstanceData, 0, nullptr);
        return kOfxStatOK;
      }
      if (std::strcmp(action, kOfxActionInstanceChanged) == 0) return changed(effect, inArgs);
      if (std::strcmp(action, kOfxActionBeginInstanceEdit) == 0) return refreshConnection(effect);
      if (std::strcmp(action, kOfxImageEffectActionIsIdentity) == 0) {
        double time = 0;
        properties->propGetDouble(inArgs, kOfxPropTime, 0, &time);
        properties->propSetString(outArgs, kOfxPropName, 0, kOfxImageEffectSimpleSourceClipName);
        properties->propSetDouble(outArgs, kOfxPropTime, 0, time);
        return kOfxStatOK;
      }
      if (std::strcmp(action, kOfxImageEffectActionRender) == 0) return render(effect, inArgs);
      return kOfxStatReplyDefault;
    } catch (...) {
      return kOfxStatFailed;
    }
  }
}

void setHost(OfxHost* value) { host = value; }
OfxPlugin plugin = {kOfxImageEffectPluginApi, 1, pluginId, 1, 0, setHost, entry};

}  // namespace

extern "C" __attribute__((visibility("default"))) int OfxGetNumberOfPlugins() { return 1; }
extern "C" __attribute__((visibility("default"))) OfxPlugin* OfxGetPlugin(int index) {
  return index == 0 ? &plugin : nullptr;
}
