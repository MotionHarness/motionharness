#pragma once

namespace mh {

void InitializeMacApplication();
int RunWithMacAutoreleasePool(int (*entry)(void*), void* context);

}
