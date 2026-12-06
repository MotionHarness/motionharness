#pragma once
#import <Foundation/Foundation.h>

namespace hotion {
inline bool executableFile(id value) {
  if (![value isKindOfClass:NSString.class] || ![(NSString*)value isAbsolutePath]) return false;
  BOOL directory = NO;
  return [NSFileManager.defaultManager fileExistsAtPath:value isDirectory:&directory] && !directory
    && [NSFileManager.defaultManager isExecutableFileAtPath:value];
}

// The installed npm wrapper resolves the current platform binary on every
// invocation. A CLI upgrade can move that binary without stranding Resolve.
inline NSArray<NSString*>* cliInvocation(NSDictionary* config) {
  NSDictionary* launcher = [config[@"cliLauncher"] isKindOfClass:NSDictionary.class] ? config[@"cliLauncher"] : @{};
  NSString* script = [launcher[@"script"] isKindOfClass:NSString.class] ? launcher[@"script"] : @"";
  BOOL directory = NO;
  if (executableFile(launcher[@"executable"]) && script.isAbsolutePath
      && [NSFileManager.defaultManager fileExistsAtPath:script isDirectory:&directory] && !directory)
    return @[launcher[@"executable"], script];
  if (executableFile(config[@"cliPath"])) return @[config[@"cliPath"]];
  return @[];
}

inline NSString* nativeConfigPath() {
  NSString* override = NSProcessInfo.processInfo.environment[@"MH_DAVINCI_NATIVE_CONFIG"];
  return override.length ? override : [NSHomeDirectory() stringByAppendingPathComponent:
    @"Library/Application Support/Hotion Harness/bridge/davinci/native-entry.json"];
}

inline NSDictionary* nativeConfig(NSString* path) {
  NSData* bytes = path.isAbsolutePath ? [NSData dataWithContentsOfFile:path] : nil;
  id value = bytes ? [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil] : nil;
  return [value isKindOfClass:NSDictionary.class] ? value : @{};
}
}
