#pragma once

#import <Foundation/Foundation.h>
#include "localization.hpp"

namespace hotion {

inline NSMutableDictionary<NSString*, NSString*>* commandEnvironment(NSDictionary* config) {
  NSMutableDictionary* environment = [NSProcessInfo.processInfo.environment mutableCopy];
  NSDictionary* tools = [config[@"tools"] isKindOfClass:NSDictionary.class] ? config[@"tools"] : @{};
  NSMutableOrderedSet<NSString*>* allowed = [NSMutableOrderedSet orderedSet];
  for (NSString* name in @[@"node", @"pnpm", @"ffmpeg", @"ffprobe"]) {
    NSString* path = [tools[name] isKindOfClass:NSString.class] ? tools[name] : @"";
    if (path.isAbsolutePath) [allowed addObject:path.stringByDeletingLastPathComponent];
  }
  NSMutableOrderedSet<NSString*>* ordered = [NSMutableOrderedSet orderedSet];
  if ([config[@"toolDirectories"] isKindOfClass:NSArray.class]) {
    for (id directory in config[@"toolDirectories"])
      if ([directory isKindOfClass:NSString.class] && [allowed containsObject:directory]) [ordered addObject:directory];
  }
  [ordered addObjectsFromArray:allowed.array];
  if (ordered.count) environment[@"PATH"] = [[ordered.array componentsJoinedByString:@":"]
    stringByAppendingFormat:@":%@", environment[@"PATH"] ?: @"/usr/bin:/bin"];
  for (NSString* name in @[@"ffmpeg", @"ffprobe"]) {
    NSString* path = [tools[name] isKindOfClass:NSString.class] ? tools[name] : @"";
    if (path.isAbsolutePath) environment[[name isEqualToString:@"ffmpeg"] ? @"MH_FFMPEG" : @"MH_FFPROBE"] = path;
  }
  NSString* bridgeDirectory = [config[@"bridgeDirectory"] isKindOfClass:NSString.class] ? config[@"bridgeDirectory"] : @"";
  if (bridgeDirectory.isAbsolutePath) environment[@"MH_BRIDGE_DIR"] = bridgeDirectory;
  environment[@"MH_UI_LOCALE"] = bridgeEnglish() ? @"en" : @"zh-CN";
  return environment;
}

}  // namespace hotion
