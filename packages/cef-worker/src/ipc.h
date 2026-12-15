#pragma once

#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>

namespace mh {

constexpr uint32_t kMaxRequestBytes = 64u * 1024u * 1024u;

class IpcChannel {
 public:
  IpcChannel() = default;
  ~IpcChannel();
  IpcChannel(const IpcChannel&) = delete;
  IpcChannel& operator=(const IpcChannel&) = delete;

  bool OpenIsolatedStdio();
  bool ReadRequest(std::string* out_json);
  bool WriteResponse(const std::string& meta_json, const void* binary, size_t binary_size);
  void Close();

 private:
  bool ReadExact(void* dst, size_t len);
  bool WriteExact(const void* src, size_t len);

  int in_fd_ = -1;
  int out_fd_ = -1;
  std::mutex write_mutex_;
};

}
