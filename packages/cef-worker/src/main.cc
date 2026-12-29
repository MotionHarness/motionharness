#include "ipc.h"

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

#if defined(_WIN32)
#include <windows.h>
#endif

#if defined(__APPLE__)
#include "include/wrapper/cef_library_loader.h"
#include "mac_app.h"
#endif

#include "include/base/cef_callback.h"
#include "include/cef_app.h"
#include "include/cef_browser.h"
#include "include/cef_client.h"
#include "include/cef_command_line.h"
#include "include/cef_devtools_message_observer.h"
#include "include/cef_display_handler.h"
#include "include/cef_life_span_handler.h"
#include "include/cef_load_handler.h"
#include "include/cef_parser.h"
#include "include/cef_render_handler.h"
#include "include/cef_task.h"
#include "include/cef_values.h"
#include "include/cef_version.h"
#include "include/wrapper/cef_closure_task.h"
#include "include/wrapper/cef_helpers.h"

namespace {

constexpr int kProtocolVersion = 1;

std::string JsonEscape(const std::string& input) {
  std::string out;
  out.reserve(input.size() + 2);
  out.push_back('"');
  for (unsigned char ch : input) {
    switch (ch) {
      case '"':
        out += "\\\"";
        break;
      case '\\':
        out += "\\\\";
        break;
      case '\b':
        out += "\\b";
        break;
      case '\f':
        out += "\\f";
        break;
      case '\n':
        out += "\\n";
        break;
      case '\r':
        out += "\\r";
        break;
      case '\t':
        out += "\\t";
        break;
      default:
        if (ch < 0x20u) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(ch));
          out += buf;
        } else {
          out.push_back(static_cast<char>(ch));
        }
        break;
    }
  }
  out.push_back('"');
  return out;
}

std::string ChromiumVersionString() {
  char buf[64];
  std::snprintf(
      buf,
      sizeof(buf),
      "%d.%d.%d.%d",
      CHROME_VERSION_MAJOR,
      CHROME_VERSION_MINOR,
      CHROME_VERSION_BUILD,
      CHROME_VERSION_PATCH);
  return std::string(buf);
}

uint64_t ReadId(CefRefPtr<CefDictionaryValue> dict, const char* key, uint64_t fallback = 0) {
  if (!dict || !dict->HasKey(key)) return fallback;
  auto type = dict->GetType(key);
  if (type == VTYPE_INT) return static_cast<uint64_t>(dict->GetInt(key));
  if (type == VTYPE_DOUBLE) return static_cast<uint64_t>(dict->GetDouble(key));
  return fallback;
}

class WorkerApp;

class PageClient final : public CefClient,
                         public CefRenderHandler,
                         public CefLifeSpanHandler,
                         public CefLoadHandler,
                         public CefDisplayHandler,
                         public CefDevToolsMessageObserver {
 public:
  PageClient(WorkerApp* app, std::shared_ptr<mh::IpcChannel> channel, int page_id, int width,
             int height, uint64_t open_req_id, bool wait_initial_load)
      : app_(app),
        channel_(std::move(channel)),
        page_id_(page_id),
        width_(std::max(1, width)),
        height_(std::max(1, height)),
        pending_open_id_(open_req_id),
        wait_initial_load_(wait_initial_load) {}

  CefRefPtr<CefRenderHandler> GetRenderHandler() override { return this; }
  CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
  CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }
  CefRefPtr<CefDisplayHandler> GetDisplayHandler() override { return this; }

  void GetViewRect(CefRefPtr<CefBrowser>, CefRect& rect) override {
    rect = CefRect(0, 0, width_, height_);
  }

  bool GetScreenInfo(CefRefPtr<CefBrowser>, CefScreenInfo& screen_info) override {
    screen_info.device_scale_factor = 1.0f;
    screen_info.rect = CefRect(0, 0, width_, height_);
    screen_info.available_rect = screen_info.rect;
    return true;
  }

  void OnAfterCreated(CefRefPtr<CefBrowser> browser) override;

  void OnLoadEnd(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame, int) override {
    CEF_REQUIRE_UI_THREAD();
    if (!frame || !frame->IsMain()) return;
    if (pending_open_id_ != 0) {
      uint64_t req_id = pending_open_id_;
      pending_open_id_ = 0;
      wait_initial_load_ = false;
      SendOk(req_id, "\"pageId\":" + std::to_string(page_id_));
      return;
    }
    if (pending_nav_id_ != 0) {
      std::string loaded = frame->GetURL().ToString();
      if (loaded == "about:blank" && pending_nav_url_ != "about:blank") return;
      uint64_t req_id = pending_nav_id_;
      pending_nav_id_ = 0;
      pending_nav_url_.clear();
      SendOk(req_id, "");
    }
  }

  void OnLoadError(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame, ErrorCode error_code,
                   const CefString& error_text, const CefString& failed_url) override {
    CEF_REQUIRE_UI_THREAD();
    if (!frame || !frame->IsMain() || error_code == ERR_ABORTED) return;
    std::string message = "Navigation failed (" + std::to_string(error_code) + " " +
                          error_text.ToString() + "): " + failed_url.ToString();
    if (pending_open_id_ != 0) {
      uint64_t req_id = pending_open_id_;
      pending_open_id_ = 0;
      wait_initial_load_ = false;
      SendError(req_id, message);
      if (browser_) browser_->GetHost()->CloseBrowser(true);
      return;
    }
    if (pending_nav_id_ != 0) {
      uint64_t req_id = pending_nav_id_;
      pending_nav_id_ = 0;
      pending_nav_url_.clear();
      SendError(req_id, message);
    }
  }

  bool OnConsoleMessage(CefRefPtr<CefBrowser>, cef_log_severity_t, const CefString&,
                        const CefString&, int) override {
    return true;
  }

  void OnPaint(CefRefPtr<CefBrowser>, PaintElementType type, const RectList&, const void* buffer,
               int width, int height) override {
    CEF_REQUIRE_UI_THREAD();
    if (type != PET_VIEW || !buffer || width <= 0 || height <= 0) return;
    ++paint_seq_;
    if (pending_capture_id_ != 0 && waiting_paint_after_fence_ && paint_seq_ > fence_paint_seq_) {
      if (width == width_ && height == height_) {
        size_t byte_len =
            static_cast<size_t>(width) * static_cast<size_t>(height) * static_cast<size_t>(4);
        FinishCapture(buffer, byte_len, width, height);
      } else if (browser_) {
        browser_->GetHost()->WasResized();
        browser_->GetHost()->Invalidate(PET_VIEW);
      }
    }
  }

  void OnDevToolsMethodResult(CefRefPtr<CefBrowser>, int message_id, bool success,
                              const void* result, size_t result_size) override {
    CEF_REQUIRE_UI_THREAD();
    if (message_id == pending_fence_cdp_id_ && pending_fence_cdp_id_ != 0) {
      pending_fence_cdp_id_ = 0;
      if (pending_capture_id_ == 0) return;
      if (!success) {
        std::string detail(result ? static_cast<const char*>(result) : "", result_size);
        uint64_t req_id = pending_capture_id_;
        pending_capture_id_ = 0;
        waiting_paint_after_fence_ = false;
        SendError(req_id, "Frame compositor fence failed: " + detail);
        return;
      }
      if (!browser_) {
        uint64_t req_id = pending_capture_id_;
        pending_capture_id_ = 0;
        SendError(req_id, "Page closed during capture");
        return;
      }
      fence_paint_seq_ = paint_seq_;
      waiting_paint_after_fence_ = true;
      browser_->GetHost()->Invalidate(PET_VIEW);
      return;
    }

    auto it = pending_cdp_.find(message_id);
    if (it == pending_cdp_.end()) return;
    uint64_t req_id = it->second;
    pending_cdp_.erase(it);
    std::string meta = "{\"id\":" + std::to_string(req_id) + ",\"ok\":true,\"cdpOk\":" +
                       (success ? "true" : "false") + "}";
    channel_->WriteResponse(meta, result, result_size);
  }

  void OnBeforeClose(CefRefPtr<CefBrowser>) override;

  void Navigate(uint64_t req_id, const std::string& url) {
    CEF_REQUIRE_UI_THREAD();
    if (!browser_) {
      SendError(req_id, "Page is not ready");
      return;
    }
    if (pending_nav_id_ != 0) {
      SendError(pending_nav_id_, "Navigation superseded");
    }
    pending_nav_id_ = req_id;
    pending_nav_url_ = url;
    browser_->GetMainFrame()->LoadURL(url);
  }

  void Resize(uint64_t req_id, int width, int height) {
    CEF_REQUIRE_UI_THREAD();
    width_ = std::max(1, width);
    height_ = std::max(1, height);
    if (browser_) {
      browser_->GetHost()->NotifyScreenInfoChanged();
      browser_->GetHost()->WasResized();
    }
    SendOk(req_id, "");
  }

  void SendCdp(uint64_t req_id, const std::string& method, const std::string& params_json) {
    CEF_REQUIRE_UI_THREAD();
    if (!browser_) {
      SendError(req_id, "Page is not ready");
      return;
    }
    if (method == "Emulation.setPageScaleFactor" && !params_json.empty()) {
      CefRefPtr<CefValue> parsed =
          CefParseJSON(params_json.data(), params_json.size(), JSON_PARSER_RFC);
      if (parsed && parsed->GetType() == VTYPE_DICTIONARY) {
        CefRefPtr<CefDictionaryValue> dict = parsed->GetDictionary();
        if (dict->HasKey("pageScaleFactor")) {
          auto kind = dict->GetType("pageScaleFactor");
          double factor = kind == VTYPE_INT ? static_cast<double>(dict->GetInt("pageScaleFactor"))
                                            : dict->GetDouble("pageScaleFactor");
          if (factor > 0.0 && factor <= 16.0) {
            page_scale_ = factor;
          }
        }
      }
    }
    int cdp_id = NextCdpId();
    std::string payload =
        "{\"id\":" + std::to_string(cdp_id) + ",\"method\":" + JsonEscape(method);
    if (!params_json.empty()) {
      payload += ",\"params\":" + params_json;
    }
    payload.push_back('}');
    pending_cdp_[cdp_id] = req_id;
    if (!browser_->GetHost()->SendDevToolsMessage(payload.data(), payload.size())) {
      pending_cdp_.erase(cdp_id);
      SendError(req_id, "Failed to dispatch DevTools method: " + method);
    }
  }

  void Capture(uint64_t req_id) {
    CEF_REQUIRE_UI_THREAD();
    if (!browser_) {
      SendError(req_id, "Page is not ready");
      return;
    }
    if (pending_capture_id_ != 0) {
      SendError(req_id, "Capture already in progress");
      return;
    }
    int cdp_id = NextCdpId();
    pending_capture_id_ = req_id;
    pending_fence_cdp_id_ = cdp_id;
    waiting_paint_after_fence_ = false;
    std::string payload =
        "{\"id\":" + std::to_string(cdp_id) +
        ",\"method\":\"Page.captureScreenshot\",\"params\":{\"format\":\"png\","
        "\"fromSurface\":true,\"captureBeyondViewport\":false,\"optimizeForSpeed\":true,"
        "\"clip\":{\"x\":0,\"y\":0,\"width\":1,\"height\":1,\"scale\":" +
        std::to_string(page_scale_) + "}}}";
    if (!browser_->GetHost()->SendDevToolsMessage(payload.data(), payload.size())) {
      pending_capture_id_ = 0;
      pending_fence_cdp_id_ = 0;
      SendError(req_id, "Failed to start frame compositor fence");
    }
  }

  void Close(uint64_t req_id) {
    CEF_REQUIRE_UI_THREAD();
    if (pending_close_id_ == 0) {
      pending_close_id_ = req_id;
    } else if (req_id != 0) {
      SendOk(req_id, "");
    }
    if (browser_) {
      browser_->GetHost()->CloseBrowser(true);
    }
  }

 private:
  int NextCdpId() {
    ++next_cdp_id_;
    if (next_cdp_id_ <= 0) next_cdp_id_ = 1;
    return next_cdp_id_;
  }

  void FinishCapture(const void* buffer, size_t byte_len, int width, int height) {
    uint64_t req_id = pending_capture_id_;
    pending_capture_id_ = 0;
    waiting_paint_after_fence_ = false;
    std::string meta = "{\"id\":" + std::to_string(req_id) +
                       ",\"ok\":true,\"width\":" + std::to_string(width) +
                       ",\"height\":" + std::to_string(height) + "}";
    channel_->WriteResponse(meta, buffer, byte_len);
  }

  void SendOk(uint64_t req_id, const std::string& extra_fields) {
    if (req_id == 0) return;
    std::string meta = "{\"id\":" + std::to_string(req_id) + ",\"ok\":true";
    if (!extra_fields.empty()) {
      meta.push_back(',');
      meta += extra_fields;
    }
    meta.push_back('}');
    channel_->WriteResponse(meta, nullptr, 0);
  }

  void SendError(uint64_t req_id, const std::string& error) {
    if (req_id == 0) return;
    std::string meta = "{\"id\":" + std::to_string(req_id) +
                       ",\"ok\":false,\"error\":" + JsonEscape(error) + "}";
    channel_->WriteResponse(meta, nullptr, 0);
  }

  WorkerApp* app_;
  std::shared_ptr<mh::IpcChannel> channel_;
  int page_id_;
  int width_;
  int height_;
  double page_scale_ = 1.0;
  CefRefPtr<CefBrowser> browser_;
  CefRefPtr<CefRegistration> devtools_registration_;
  uint64_t pending_open_id_ = 0;
  bool wait_initial_load_ = false;
  uint64_t pending_nav_id_ = 0;
  std::string pending_nav_url_;
  uint64_t pending_close_id_ = 0;
  uint64_t pending_capture_id_ = 0;
  int pending_fence_cdp_id_ = 0;
  bool waiting_paint_after_fence_ = false;
  uint64_t fence_paint_seq_ = 0;
  uint64_t paint_seq_ = 0;
  int next_cdp_id_ = 0;
  std::unordered_map<int, uint64_t> pending_cdp_;

  IMPLEMENT_REFCOUNTING(PageClient);
};

class WorkerApp final : public CefApp, public CefBrowserProcessHandler {
 public:
  explicit WorkerApp(std::shared_ptr<mh::IpcChannel> channel) : channel_(std::move(channel)) {}

  bool IsShuttingDown() const { return shutting_down_; }

  CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override { return this; }

  void OnBeforeCommandLineProcessing(const CefString& process_type,
                                     CefRefPtr<CefCommandLine> command_line) override {
    if (!process_type.empty() || !command_line) return;
    command_line->AppendSwitch("disable-notifications");
    std::string raw = command_line->GetSwitchValue("disable-features").ToString();
    std::vector<std::string> features;
    size_t start = 0;
    while (start <= raw.size()) {
      size_t comma = raw.find(',', start);
      std::string token =
          comma == std::string::npos ? raw.substr(start) : raw.substr(start, comma - start);
      if (!token.empty() &&
          std::find(features.begin(), features.end(), token) == features.end()) {
        features.push_back(std::move(token));
      }
      if (comma == std::string::npos) break;
      start = comma + 1;
    }
    for (const char* required : {"NativeNotifications", "SystemNotifications"}) {
      if (std::find(features.begin(), features.end(), required) == features.end()) {
        features.emplace_back(required);
      }
    }
    std::string merged;
    for (size_t i = 0; i < features.size(); ++i) {
      if (i > 0) merged.push_back(',');
      merged += features[i];
    }
    command_line->AppendSwitchWithValue("disable-features", merged);
  }

  void OnContextInitialized() override {
    CEF_REQUIRE_UI_THREAD();
    std::string ready = "{\"id\":0,\"event\":\"ready\",\"protocolVersion\":" +
                        std::to_string(kProtocolVersion) +
                        ",\"cefVersion\":" + JsonEscape(CEF_VERSION) +
                        ",\"chromiumVersion\":" + JsonEscape(ChromiumVersionString()) + "}";
    if (!channel_->WriteResponse(ready, nullptr, 0)) {
      CefQuitMessageLoop();
      return;
    }
    CefRefPtr<WorkerApp> self(this);
    auto channel = channel_;
    std::thread reader([self, channel]() {
      std::string message;
      while (channel->ReadRequest(&message)) {
        CefPostTask(TID_UI, base::BindOnce(&WorkerApp::HandleMessage, self, std::move(message)));
        message.clear();
      }
      CefPostTask(TID_UI, base::BindOnce(&WorkerApp::BeginShutdown, self, 0));
    });
    reader.detach();
  }

  void HandleMessage(std::string raw_json) {
    CEF_REQUIRE_UI_THREAD();
    CefRefPtr<CefValue> parsed =
        CefParseJSON(raw_json.data(), raw_json.size(), JSON_PARSER_RFC);
    if (!parsed || parsed->GetType() != VTYPE_DICTIONARY) {
      return;
    }
    CefRefPtr<CefDictionaryValue> req = parsed->GetDictionary();
    uint64_t req_id = ReadId(req, "id", 0);
    std::string op = req->HasKey("op") ? req->GetString("op").ToString() : "";

    if (op == "open") {
      std::string url = req->HasKey("url") ? req->GetString("url").ToString() : "about:blank";
      if (url.empty()) url = "about:blank";
      int width = req->HasKey("width") ? req->GetInt("width") : 1280;
      int height = req->HasKey("height") ? req->GetInt("height") : 720;
      int frame_rate = req->HasKey("frameRate") ? req->GetInt("frameRate") : 120;
      bool transparent = !req->HasKey("transparent") || req->GetBool("transparent");
      bool wait_load = url != "about:blank";
      int page_id = ++next_page_id_;
      CefRefPtr<PageClient> client(
          new PageClient(this, channel_, page_id, width, height, req_id, wait_load));
      pages_[page_id] = client;
      CefWindowInfo window_info;
#if defined(_WIN32) || defined(__APPLE__)
      window_info.SetAsWindowless(nullptr);
#else
      window_info.SetAsWindowless(0);
#endif
      window_info.shared_texture_enabled = false;
      window_info.external_begin_frame_enabled = false;
      CefBrowserSettings settings;
      settings.windowless_frame_rate = std::clamp(frame_rate, 1, 240);
      settings.background_color = transparent ? 0u : 0xFFFFFFFFu;
      if (!CefBrowserHost::CreateBrowser(window_info, client, url, settings, nullptr, nullptr)) {
        pages_.erase(page_id);
        SendError(req_id, "Failed to create CEF windowless browser");
      }
      return;
    }

    if (op == "shutdown") {
      BeginShutdown(req_id);
      return;
    }

    int page_id = req->HasKey("pageId") ? req->GetInt("pageId") : 0;
    auto it = pages_.find(page_id);
    if (it == pages_.end()) {
      SendError(req_id, "Unknown pageId: " + std::to_string(page_id));
      return;
    }
    CefRefPtr<PageClient> page = it->second;

    if (op == "navigate") {
      std::string url = req->HasKey("url") ? req->GetString("url").ToString() : "about:blank";
      page->Navigate(req_id, url);
    } else if (op == "resize") {
      int width = req->HasKey("width") ? req->GetInt("width") : 1280;
      int height = req->HasKey("height") ? req->GetInt("height") : 720;
      page->Resize(req_id, width, height);
    } else if (op == "cdp") {
      std::string method = req->HasKey("method") ? req->GetString("method").ToString() : "";
      std::string params =
          req->HasKey("paramsJson") ? req->GetString("paramsJson").ToString() : "";
      page->SendCdp(req_id, method, params);
    } else if (op == "capture") {
      page->Capture(req_id);
    } else if (op == "close_page") {
      page->Close(req_id);
    } else {
      SendError(req_id, "Unknown operation: " + op);
    }
  }

  void OnPageClosed(int page_id) {
    CEF_REQUIRE_UI_THREAD();
    pages_.erase(page_id);
    if (shutting_down_ && pages_.empty()) {
      FinishShutdown();
    }
  }

  void BeginShutdown(uint64_t req_id) {
    CEF_REQUIRE_UI_THREAD();
    if (req_id != 0 && shutdown_req_id_ == 0) {
      shutdown_req_id_ = req_id;
    }
    if (shutting_down_) {
      if (pages_.empty()) FinishShutdown();
      return;
    }
    shutting_down_ = true;
    if (pages_.empty()) {
      FinishShutdown();
      return;
    }
    std::vector<CefRefPtr<PageClient>> open_pages;
    open_pages.reserve(pages_.size());
    for (auto& entry : pages_) {
      open_pages.push_back(entry.second);
    }
    for (auto& page : open_pages) {
      page->Close(0);
    }
  }

 private:
  void FinishShutdown() {
    if (shutdown_req_id_ != 0) {
      uint64_t req_id = shutdown_req_id_;
      shutdown_req_id_ = 0;
      std::string meta = "{\"id\":" + std::to_string(req_id) + ",\"ok\":true}";
      channel_->WriteResponse(meta, nullptr, 0);
    }
    if (!quit_posted_) {
      quit_posted_ = true;
      CefQuitMessageLoop();
    }
  }

  void SendError(uint64_t req_id, const std::string& error) {
    if (req_id == 0) return;
    std::string meta = "{\"id\":" + std::to_string(req_id) +
                       ",\"ok\":false,\"error\":" + JsonEscape(error) + "}";
    channel_->WriteResponse(meta, nullptr, 0);
  }

  std::shared_ptr<mh::IpcChannel> channel_;
  int next_page_id_ = 0;
  std::unordered_map<int, CefRefPtr<PageClient>> pages_;
  bool shutting_down_ = false;
  bool quit_posted_ = false;
  uint64_t shutdown_req_id_ = 0;

  IMPLEMENT_REFCOUNTING(WorkerApp);
};

void PageClient::OnAfterCreated(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
  browser_ = browser;
  devtools_registration_ = browser_->GetHost()->AddDevToolsMessageObserver(this);
  if (app_->IsShuttingDown()) {
    browser_->GetHost()->CloseBrowser(true);
    return;
  }
  if (pending_open_id_ != 0 && !wait_initial_load_) {
    uint64_t req_id = pending_open_id_;
    pending_open_id_ = 0;
    SendOk(req_id, "\"pageId\":" + std::to_string(page_id_));
  }
}

void PageClient::OnBeforeClose(CefRefPtr<CefBrowser>) {
  CEF_REQUIRE_UI_THREAD();
  devtools_registration_ = nullptr;
  browser_ = nullptr;
  if (pending_open_id_ != 0) {
    SendError(pending_open_id_, "Page closed before opening");
    pending_open_id_ = 0;
  }
  if (pending_nav_id_ != 0) {
    SendError(pending_nav_id_, "Page closed during navigation");
    pending_nav_id_ = 0;
    pending_nav_url_.clear();
  }
  if (pending_capture_id_ != 0) {
    SendError(pending_capture_id_, "Page closed during capture");
    pending_capture_id_ = 0;
  }
  for (const auto& entry : pending_cdp_) {
    SendError(entry.second, "Page closed during DevTools request");
  }
  pending_cdp_.clear();
  if (pending_close_id_ != 0) {
    SendOk(pending_close_id_, "");
    pending_close_id_ = 0;
  }
  app_->OnPageClosed(page_id_);
}

struct LaunchArgs {
  int argc;
  char** argv;
};

int RunWorker(void* raw_context) {
  auto* launch = static_cast<LaunchArgs*>(raw_context);
#if defined(__APPLE__)
  CefScopedLibraryLoader library_loader;
  bool is_helper = launch->argc > 0 && launch->argv[0] &&
                   std::strstr(launch->argv[0], "Helper") != nullptr;
  for (int i = 1; i < launch->argc && !is_helper; ++i) {
    if (launch->argv[i] && std::strncmp(launch->argv[i], "--type=", 7) == 0) {
      is_helper = true;
    }
  }
  CefMainArgs main_args(launch->argc, launch->argv);
  if (is_helper) {
    if (!library_loader.LoadInHelper()) return 2;
    return CefExecuteProcess(main_args, nullptr, nullptr);
  }
  if (!library_loader.LoadInMain()) return 3;
  mh::InitializeMacApplication();
#elif defined(_WIN32)
  CefMainArgs main_args(GetModuleHandleW(nullptr));
  int exit_code = CefExecuteProcess(main_args, nullptr, nullptr);
  if (exit_code >= 0) return exit_code;
#else
  CefMainArgs main_args(launch->argc, launch->argv);
  int exit_code = CefExecuteProcess(main_args, nullptr, nullptr);
  if (exit_code >= 0) return exit_code;
#endif

  CefRefPtr<CefCommandLine> command_line = CefCommandLine::CreateCommandLine();
#if defined(_WIN32)
  command_line->InitFromString(GetCommandLineW());
#else
  command_line->InitFromArgv(launch->argc, launch->argv);
#endif

  auto channel = std::make_shared<mh::IpcChannel>();
  if (!channel->OpenIsolatedStdio()) {
    std::fprintf(stderr, "Failed to initialize CEF worker stdio channel\n");
    return 4;
  }

  CefSettings settings;
  settings.no_sandbox = true;
  settings.windowless_rendering_enabled = true;
  settings.log_severity = LOGSEVERITY_WARNING;
  if (command_line->HasSwitch("mh-profile")) {
    CefString(&settings.root_cache_path) = command_line->GetSwitchValue("mh-profile");
  }
  if (command_line->HasSwitch("mh-log")) {
    CefString(&settings.log_file) = command_line->GetSwitchValue("mh-log");
  }

  CefRefPtr<WorkerApp> app(new WorkerApp(channel));
  if (!CefInitialize(main_args, settings, app, nullptr)) {
    std::fprintf(stderr, "CefInitialize failed\n");
    return 5;
  }
  CefRunMessageLoop();
  CefShutdown();
  channel->Close();
  return 0;
}

}

int main(int argc, char** argv) {
  LaunchArgs launch{argc, argv};
#if defined(__APPLE__)
  return mh::RunWithMacAutoreleasePool(RunWorker, &launch);
#else
  return RunWorker(&launch);
#endif
}
