#pragma once

#include <cstddef>
#include <cstdint>

namespace guard {

// 独立的 SHA-256 实现（不依赖平台 / Java），用于在原生层校验 APK 内资源。
class Sha256 {
 public:
  Sha256();
  void update(const void* data, size_t len);
  void final(uint8_t out[32]);

 private:
  uint32_t h_[8];
  uint64_t total_bits_;
  uint8_t buf_[64];
  size_t buf_len_;

  void transform(const uint8_t block[64]);
};

void sha256(const void* data, size_t len, uint8_t out[32]);

}  // namespace guard
