// Verify the real OFX descriptor in both languages without opening Resolve.
#include "../entry.mm"
#include <cassert>
#include <map>

namespace {
struct Labels { std::map<std::string, std::string> values; };
Labels descriptor;
std::map<std::string, Labels> params;
OfxStatus getProperties(OfxImageEffectHandle, OfxPropertySetHandle* result) {
  *result = reinterpret_cast<OfxPropertySetHandle>(&descriptor); return kOfxStatOK;
}
OfxStatus setString(OfxPropertySetHandle handle, const char* name, int, const char* value) {
  reinterpret_cast<Labels*>(handle)->values[name] = value; return kOfxStatOK;
}
OfxStatus setInt(OfxPropertySetHandle, const char*, int, int) { return kOfxStatOK; }
OfxStatus defineClip(OfxImageEffectHandle, const char* name, OfxPropertySetHandle* result) {
  *result = reinterpret_cast<OfxPropertySetHandle>(&params[name]); return kOfxStatOK;
}
OfxStatus paramSet(OfxImageEffectHandle, OfxParamSetHandle* result) { *result = nullptr; return kOfxStatOK; }
OfxStatus defineParam(OfxParamSetHandle, const char*, const char* name, OfxPropertySetHandle* result) {
  *result = reinterpret_cast<OfxPropertySetHandle>(&params[name]); return kOfxStatOK;
}
}

int main() {
  @autoreleasepool {
    OfxPropertySuiteV1 props{}; props.propSetString = setString; props.propSetInt = setInt;
    OfxImageEffectSuiteV1 fx{}; fx.getPropertySet = getProperties; fx.clipDefine = defineClip; fx.getParamSet = paramSet;
    OfxParameterSuiteV1 ps{}; ps.paramDefine = defineParam;
    properties = &props; effects = &fx; parameters = &ps;
    for (const char* locale : {"zh-CN", "en"}) {
      setenv("MH_UI_LOCALE", locale, 1);
      assert(describe(nullptr) == kOfxStatOK); assert(describeContext(nullptr) == kOfxStatOK);
      const auto name = std::string(locale) == "en" ? "MotionHarness Bridge Component" : "MotionHarness 桥接组件";
      assert(descriptor.values[kOfxPropLabel] == name);
      assert(descriptor.values[kOfxImageEffectPluginPropGrouping] == name);
      assert(params["HotionHarness"].values[kOfxPropLabel] == name);
      assert(params[editName].values[kOfxPropLabel] == (std::string(locale) == "en" ? "Edit MotionHarness project" : "编辑 MotionHarness 工程"));
      assert(params[updateName].values[kOfxPropLabel] == (std::string(locale) == "en" ? "Update this media" : "更新此素材"));
      assert(params[statusName].values[kOfxPropLabel] == (std::string(locale) == "en" ? "Check status" : "查看状态"));
      assert(params[moreName].values[kOfxPropLabel] == (std::string(locale) == "en" ? "More…" : "更多…"));
      assert(params[repairName].values[kOfxPropLabel] == (std::string(locale) == "en" ? "Repair connection" : "修复连接"));
      // Old projects serialize these keys; translating labels must preserve them.
      assert(std::strcmp(pluginId, "com.hotionharness.bridge.davinci") == 0);
      assert(std::strcmp(editName, "editSource") == 0 && std::strcmp(updateName, "updateVideo") == 0);
    }
    puts("OFX localization passed: bilingual descriptor/buttons with stable plugin and parameter IDs.");
  }
}
