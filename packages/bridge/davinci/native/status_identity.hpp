#pragma once

#include <cstdint>
#include <sstream>
#include <string>

namespace hotion {

inline std::string ofxSourceIdentity(const std::string& path) { return "ofx-source:" + path; }

inline std::string ofxReviewIdentity(const std::string& instance) { return "selected-review:" + instance; }

inline std::string statusIdentity(const std::string& action, const std::string& workspace,
                                  const std::string& binding) {
  const auto value = action + "\n" + workspace + "\n" + binding;
  std::uint64_t hash = 14695981039346656037ULL;
  for (unsigned char character : value) hash = (hash ^ character) * 1099511628211ULL;
  std::ostringstream text;
  text << "com.hotionharness.status." << std::hex << hash;
  return text.str();
}

}
