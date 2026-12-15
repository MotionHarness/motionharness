#include "mac_app.h"

#import <Cocoa/Cocoa.h>
#include "include/cef_application_mac.h"

@interface MhCefApplication : NSApplication <CefAppProtocol> {
 @private
  BOOL handlingSendEvent_;
}
@end

@implementation MhCefApplication

- (BOOL)isHandlingSendEvent {
  return handlingSendEvent_;
}

- (void)setHandlingSendEvent:(BOOL)handlingSendEvent {
  handlingSendEvent_ = handlingSendEvent;
}

- (void)sendEvent:(NSEvent*)event {
  CefScopedSendingEvent sendingEventScoper;
  [super sendEvent:event];
}

@end

namespace mh {

void InitializeMacApplication() {
  [MhCefApplication sharedApplication];
}

int RunWithMacAutoreleasePool(int (*entry)(void*), void* context) {
  @autoreleasepool {
    return entry(context);
  }
}

}
