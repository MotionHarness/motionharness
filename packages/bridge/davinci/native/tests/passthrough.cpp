#include "../passthrough.hpp"

#include <cassert>
#include <cstdint>
#include <vector>

int main() {
  // Samples include transparent non-black RGB, partial alpha, opaque black, and
  // arbitrary floating-point byte patterns; identity must preserve all of them.
  for (std::size_t channelBytes : {1u, 2u, 4u}) {
    const auto pixelBytes = channelBytes * 4;
    const auto rowBytes = pixelBytes * 3 + 16;
    std::vector<unsigned char> input(rowBytes * 2, 0x55);
    std::vector<unsigned char> output(rowBytes * 2, 0xaa);
    for (std::size_t i = 0; i < input.size(); ++i)
      input[i] = static_cast<unsigned char>((i * 47) % 251);
    hotion::copyPixels({input.data() + rowBytes, {10, 20, 13, 22},
                       -static_cast<std::ptrdiff_t>(rowBytes), pixelBytes},
                      {output.data(), {10, 20, 13, 22},
                       static_cast<std::ptrdiff_t>(rowBytes), pixelBytes},
                      {11, 20, 13, 22});
    for (int y = 0; y < 2; ++y) {
      assert(std::memcmp(output.data() + y * rowBytes + pixelBytes,
                         input.data() + (1 - y) * rowBytes + pixelBytes,
                         2 * pixelBytes) == 0);
      assert(output[y * rowBytes] == 0xaa);  // Outside render window untouched.
      assert(output[y * rowBytes + 3 * pixelBytes] == 0xaa);  // Stride padding.
    }
    hotion::copyPixels({nullptr, {10, 20, 13, 22}, 0, pixelBytes},
                      {output.data(), {10, 20, 13, 22},
                       static_cast<std::ptrdiff_t>(rowBytes), pixelBytes},
                      {10, 20, 11, 21});
    for (std::size_t i = 0; i < pixelBytes; ++i) assert(output[i] == 0);
  }
}
