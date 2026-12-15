#include "ipc.h"

#include <cerrno>
#include <cstring>

#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#include <windows.h>
#else
#include <fcntl.h>
#include <unistd.h>
#endif

namespace mh {

namespace {

void EncodeU32Le(uint32_t value, uint8_t out[4]) {
  out[0] = static_cast<uint8_t>(value & 0xffu);
  out[1] = static_cast<uint8_t>((value >> 8u) & 0xffu);
  out[2] = static_cast<uint8_t>((value >> 16u) & 0xffu);
  out[3] = static_cast<uint8_t>((value >> 24u) & 0xffu);
}

uint32_t DecodeU32Le(const uint8_t in[4]) {
  return static_cast<uint32_t>(in[0]) | (static_cast<uint32_t>(in[1]) << 8u) |
         (static_cast<uint32_t>(in[2]) << 16u) | (static_cast<uint32_t>(in[3]) << 24u);
}

void DisableInheritance(int fd) {
#if defined(_WIN32)
  intptr_t handle = _get_osfhandle(fd);
  if (handle != -1) {
    SetHandleInformation(reinterpret_cast<HANDLE>(handle), HANDLE_FLAG_INHERIT, 0);
  }
#else
  int flags = fcntl(fd, F_GETFD);
  if (flags >= 0) {
    fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
  }
#endif
}

}

IpcChannel::~IpcChannel() {
  Close();
#if defined(_WIN32)
  if (in_fd_ >= 0) _close(in_fd_);
#else
  if (in_fd_ >= 0) close(in_fd_);
#endif
}

bool IpcChannel::OpenIsolatedStdio() {
#if defined(_WIN32)
  int dup_in = _dup(_fileno(stdin));
  int dup_out = _dup(_fileno(stdout));
  if (dup_in < 0 || dup_out < 0) {
    if (dup_in >= 0) _close(dup_in);
    if (dup_out >= 0) _close(dup_out);
    return false;
  }
  _setmode(dup_in, _O_BINARY);
  _setmode(dup_out, _O_BINARY);
  DisableInheritance(dup_in);
  DisableInheritance(dup_out);
  int null_fd = _open("NUL", _O_RDONLY);
  if (null_fd >= 0) {
    _dup2(null_fd, _fileno(stdin));
    _close(null_fd);
  }
  _dup2(_fileno(stderr), _fileno(stdout));
  in_fd_ = dup_in;
  out_fd_ = dup_out;
  return true;
#else
  int dup_in = dup(STDIN_FILENO);
  int dup_out = dup(STDOUT_FILENO);
  if (dup_in < 0 || dup_out < 0) {
    if (dup_in >= 0) close(dup_in);
    if (dup_out >= 0) close(dup_out);
    return false;
  }
  DisableInheritance(dup_in);
  DisableInheritance(dup_out);
  int null_fd = open("/dev/null", O_RDONLY);
  if (null_fd >= 0) {
    dup2(null_fd, STDIN_FILENO);
    close(null_fd);
  }
  dup2(STDERR_FILENO, STDOUT_FILENO);
  in_fd_ = dup_in;
  out_fd_ = dup_out;
  return true;
#endif
}

void IpcChannel::Close() {
  std::lock_guard<std::mutex> lock(write_mutex_);
#if defined(_WIN32)
  if (out_fd_ >= 0) {
    _close(out_fd_);
    out_fd_ = -1;
  }
#else
  if (out_fd_ >= 0) {
    close(out_fd_);
    out_fd_ = -1;
  }
#endif
}

bool IpcChannel::ReadExact(void* dst, size_t len) {
  auto* ptr = static_cast<uint8_t*>(dst);
  size_t remaining = len;
  while (remaining > 0) {
#if defined(_WIN32)
    unsigned int chunk = remaining > 0x40000000u ? 0x40000000u : static_cast<unsigned int>(remaining);
    int n = _read(in_fd_, ptr, chunk);
#else
    ssize_t n = read(in_fd_, ptr, remaining);
#endif
    if (n == 0) return false;
    if (n < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    ptr += n;
    remaining -= static_cast<size_t>(n);
  }
  return true;
}

bool IpcChannel::WriteExact(const void* src, size_t len) {
  const auto* ptr = static_cast<const uint8_t*>(src);
  size_t remaining = len;
  while (remaining > 0) {
#if defined(_WIN32)
    unsigned int chunk = remaining > 0x40000000u ? 0x40000000u : static_cast<unsigned int>(remaining);
    int n = _write(out_fd_, ptr, chunk);
#else
    ssize_t n = write(out_fd_, ptr, remaining);
#endif
    if (n <= 0) {
      if (n < 0 && errno == EINTR) continue;
      return false;
    }
    ptr += n;
    remaining -= static_cast<size_t>(n);
  }
  return true;
}

bool IpcChannel::ReadRequest(std::string* out_json) {
  uint8_t header[4];
  if (!ReadExact(header, sizeof(header))) return false;
  uint32_t len = DecodeU32Le(header);
  if (len == 0 || len > kMaxRequestBytes) return false;
  out_json->resize(len);
  return ReadExact(out_json->data(), len);
}

bool IpcChannel::WriteResponse(const std::string& meta_json, const void* binary, size_t binary_size) {
  std::lock_guard<std::mutex> lock(write_mutex_);
  if (out_fd_ < 0) return false;
  uint8_t header[8];
  EncodeU32Le(static_cast<uint32_t>(meta_json.size()), header);
  EncodeU32Le(static_cast<uint32_t>(binary_size), header + 4);
  if (!WriteExact(header, sizeof(header))) return false;
  if (!meta_json.empty() && !WriteExact(meta_json.data(), meta_json.size())) return false;
  if (binary_size > 0 && !WriteExact(binary, binary_size)) return false;
  return true;
}

}
