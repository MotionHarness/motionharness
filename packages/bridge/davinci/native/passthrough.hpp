#pragma once

#include <algorithm>
#include <cstddef>
#include <cstring>
#include <stdexcept>

namespace hotion {

struct Rect {
  int x1, y1, x2, y2;
};

struct Pixels {
  unsigned char* data;
  Rect bounds;
  std::ptrdiff_t rowBytes;
  std::size_t pixelBytes;
};

// OFX data addresses the first pixel of bounds, including when rowBytes is negative.
// Copy bytes instead of converting color or premultiplication, preserving every alpha bit.
inline void copyPixels(const Pixels& source, const Pixels& output, Rect window) {
  if (!output.data || source.pixelBytes != output.pixelBytes || !output.pixelBytes)
    throw std::invalid_argument("Incompatible input and output images");
  window.x1 = std::max(window.x1, output.bounds.x1);
  window.y1 = std::max(window.y1, output.bounds.y1);
  window.x2 = std::min(window.x2, output.bounds.x2);
  window.y2 = std::min(window.y2, output.bounds.y2);
  for (int y = window.y1; y < window.y2; ++y) {
    auto* destination = output.data + (y - output.bounds.y1) * output.rowBytes;
    for (int x = window.x1; x < window.x2; ++x) {
      auto* target = destination + (x - output.bounds.x1) * output.pixelBytes;
      if (source.data && x >= source.bounds.x1 && x < source.bounds.x2 &&
          y >= source.bounds.y1 && y < source.bounds.y2) {
        const auto* pixel = source.data + (y - source.bounds.y1) * source.rowBytes +
                            (x - source.bounds.x1) * source.pixelBytes;
        std::memmove(target, pixel, output.pixelBytes);
      } else {
        std::memset(target, 0, output.pixelBytes);
      }
    }
  }
}

}  // namespace hotion
