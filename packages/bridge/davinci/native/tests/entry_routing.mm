// Exercise the real callback and child argv with minimal local OFX suites.
// No Resolve, browser, installed CLI, or user's native configuration is used.
#include "../entry.mm"
#include <cassert>
#include <cstdarg>

namespace {
struct Arguments { const char* name; const char* reason; };
Instance* target = nullptr;
std::string bindingValue, sourceValue, displayed;
int bindingReads = 0, sourceReads = 0;
OfxStatus sourceResult = kOfxStatOK;
OfxStatus getEffectProperties(OfxImageEffectHandle, OfxPropertySetHandle* result) {
  *result = reinterpret_cast<OfxPropertySetHandle>(target); return kOfxStatOK;
}
OfxStatus getPointer(OfxPropertySetHandle, const char*, int, void** result) { *result = target; return kOfxStatOK; }
OfxStatus getString(OfxPropertySetHandle set, const char* name, int, char** result) {
  if (std::strcmp(name, "OfxImageEffectPropSrcFilePath") == 0) {
    ++sourceReads; *result = sourceValue.data(); return sourceResult;
  }
  const auto* arguments = reinterpret_cast<Arguments*>(set);
  *result = const_cast<char*>(std::strcmp(name, kOfxPropName) == 0 ? arguments->name : arguments->reason);
  return kOfxStatOK;
}
OfxStatus readBinding(OfxParamHandle handle, ...) {
  ++bindingReads; va_list arguments; va_start(arguments, handle);
  *va_arg(arguments, char**) = bindingValue.data(); va_end(arguments); return kOfxStatOK;
}
OfxStatus setMessage(OfxParamHandle handle, ...) {
  va_list arguments; va_start(arguments, handle); displayed = va_arg(arguments, const char*);
  va_end(arguments); return kOfxStatOK;
}
void waitForCommand(Instance& data) {
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
  while (data.command.busy() && std::chrono::steady_clock::now() < deadline)
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  assert(!data.command.busy());
}
}
int main(int argc, char** argv) {
  @autoreleasepool {
    // The same executable acts as a harmless status helper to observe exact argv.
    if (argc == 7 && std::strcmp(argv[1], "--config") == 0) {
      NSDictionary* capture = @{ @"action": [NSString stringWithUTF8String:argv[4]],
        @"request": dictionary([NSJSONSerialization JSONObjectWithData:[[NSString stringWithUTF8String:argv[6]] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil]) };
      NSString* path = [[[NSString stringWithUTF8String:argv[2]] stringByDeletingLastPathComponent] stringByAppendingPathComponent:@"captured.json"];
      [[NSJSONSerialization dataWithJSONObject:capture options:0 error:nil] writeToFile:path atomically:YES];
      std::this_thread::sleep_for(std::chrono::milliseconds(150));
      puts("{\"ok\":true,\"opened\":true}"); return 0;
    }
    assert(argc == 2);
    NSString* directory = [NSString stringWithUTF8String:argv[1]];
    assert(directory.isAbsolutePath);
    [[NSFileManager defaultManager] createDirectoryAtPath:directory withIntermediateDirectories:YES attributes:nil error:nil];
    NSString* config = [directory stringByAppendingPathComponent:@"native-entry.json"];
    NSString* capturePath = [directory stringByAppendingPathComponent:@"captured.json"];
    NSDictionary* configuration = @{ @"ofxSourceProtocol": @1, @"ofxManagementProtocol": @1, @"cliPath": @"/usr/bin/true", @"statusExecutable": [NSString stringWithUTF8String:argv[0]], @"workspace": @"/test workspace" };
    assert([[NSJSONSerialization dataWithJSONObject:configuration options:0 error:nil] writeToFile:config atomically:YES]);
    setenv("MH_DAVINCI_NATIVE_CONFIG", config.fileSystemRepresentation, 1);
    OfxPropertySuiteV1 fakeProperties{}; OfxImageEffectSuiteV1 fakeEffects{}; OfxParameterSuiteV1 fakeParameters{};
    fakeProperties.propGetPointer = getPointer; fakeProperties.propGetString = getString;
    fakeEffects.getPropertySet = getEffectProperties; fakeParameters.paramGetValue = readBinding; fakeParameters.paramSetValue = setMessage;
    properties = &fakeProperties; effects = &fakeEffects; parameters = &fakeParameters;
    Instance instanceData; target = &instanceData;
    const auto effect = reinterpret_cast<OfxImageEffectHandle>(target);
    auto click = [&](const char* name, const char* reason = kOfxChangeUserEdited) {
      Arguments arguments{name, reason};
      assert(changed(effect, reinterpret_cast<OfxPropertySetHandle>(&arguments)) == kOfxStatOK);
    };
    displayed.clear(); sourceReads = bindingReads = 0; click(updateName, kOfxChangePluginEdited);
    assert(displayed.empty() && sourceReads == 0 && bindingReads == 0);
    for (const auto& path : {"", "relative.mov", "/media/unavailable.mov"}) {
      sourceValue = path; sourceResult = kOfxStatErrUnknown;
      click(editName); assert(!instanceData.command.busy());
    }
    sourceResult = kOfxStatOK;
    for (const auto& path : {"/media/A.mov", "/media/B.mov"}) {
      sourceValue = path;
      for (const char* name : {editName, updateName, statusName, moreName}) {
        sourceReads = bindingReads = 0; bindingValue = "copied-A-binding";
        click(name); assert(sourceReads == 1 && bindingReads == 0);
        click(name); assert(sourceReads == 1 && displayed.find("正在处理") != std::string::npos);
        waitForCommand(instanceData);
        NSDictionary* captured = dictionary([NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:capturePath] options:0 error:nil]);
        NSDictionary* request = dictionary(captured[@"request"]);
        assert([captured[@"action"] isEqual:(name == editName ? @"edit" : name == updateName ? @"update" : name == moreName ? @"manage" : @"status")]);
        assert(utf8(dictionary(request[@"ofxSource"])[@"path"]) == path);
        assert(!request[@"captureSelection"] && !request[@"bindingId"] && !request[@"selection"]);
      }
    }
    assert(describeResponse("{\"statusMessage\":\"更新完成\"}", 0).message == "更新完成");
    // Old helpers must not receive an unrecognized request that could trigger an action.
    NSMutableDictionary* oldConfiguration = [configuration mutableCopy];
    [oldConfiguration removeObjectForKey:@"ofxSourceProtocol"];
    [[NSJSONSerialization dataWithJSONObject:oldConfiguration options:0 error:nil] writeToFile:config atomically:YES];
    [[NSFileManager defaultManager] removeItemAtPath:capturePath error:nil];
    click(editName); assert(!instanceData.command.busy());
    assert(![[NSFileManager defaultManager] fileExistsAtPath:capturePath]);
    assert(displayed.find("新版桥接组件") != std::string::npos);
    // A lost executable is reported on the first click, even with no later host callback.
    NSMutableDictionary* missing = [configuration mutableCopy]; missing[@"cliPath"] = @"/missing/mh";
    [[NSJSONSerialization dataWithJSONObject:missing options:0 error:nil] writeToFile:config atomically:YES];
    sourceReads = 0; click(editName); assert(!instanceData.command.busy() && sourceReads == 0);
    assert(displayed.find("修复连接") != std::string::npos);
    // Repair works without a source path and never supplies a media target.
    click(repairName); waitForCommand(instanceData);
    NSDictionary* repair = dictionary([NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:capturePath] options:0 error:nil]);
    assert([repair[@"action"] isEqual:@"repair"] && !repair[@"request"][@"ofxSource"] && sourceReads == 0);
    // The stable launcher remains usable when npm removes the old native path.
    missing[@"cliLauncher"] = @{@"executable":@"/usr/bin/true", @"script":config};
    [[NSJSONSerialization dataWithJSONObject:missing options:0 error:nil] writeToFile:config atomically:YES];
    refreshConnection(effect); // consume completion, then show current local readiness
    refreshConnection(effect); assert(displayed.find("入口就绪") != std::string::npos);
    click(statusName); waitForCommand(instanceData); assert(sourceReads == 1);
    puts("OFX routing passed: own host source, ignored copied ID, duplicate clicks and protocol gating.");
  }
  return 0;
}
