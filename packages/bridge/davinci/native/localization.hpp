#pragma once

#import <Foundation/Foundation.h>
#include <cstdlib>
#include <cstring>
#include "localization_catalog.hpp"

// Keep localization out of render callbacks. The host resolves descriptor
// labels when loading the plugin; native windows use the same language choice.
inline bool bridgeEnglish() {
  const char* requested = std::getenv("MH_UI_LOCALE");
  if (requested && requested[0]) return std::strncmp(requested, "en", 2) == 0;
  for (NSString* language in NSLocale.preferredLanguages) {
    if ([language hasPrefix:@"en"]) return true;
    if ([language hasPrefix:@"zh"]) return false;
  }
  return false;
}

inline NSString* bridgeText(NSString* source) {
  if (!bridgeEnglish()) return source;
  static NSDictionary* catalog = [NSJSONSerialization JSONObjectWithData:
    [[NSString stringWithUTF8String:bridgeEnglishCatalog] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
  return catalog[source] ?: source;
}

inline const char* bridgeLabel(const char* source) {
  return bridgeText([NSString stringWithUTF8String:source]).UTF8String;
}
