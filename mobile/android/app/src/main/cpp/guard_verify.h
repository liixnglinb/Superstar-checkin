#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

namespace guard {

enum VerifyCode {
  kOk = 0,
  kBadArgs = 1,
  kCertMismatch = 2,
  kZipError = 3,
  kManifestHash = 4,
  kManifestParse = 5,
  kEntryMismatch = 6,
};

// 直接读 APK 文件本身做静态校验（完全不依赖 Java 传来的证书/哈希）：
//  1. 从 APK Signing Block v2/v3 取出签名证书 DER，并从 META-INF/*.RSA 再取一次 v1 证书，
//     两者与期望证书 DER 的 SHA-256 必须一致；
//  2. assets/public/guard-manifest.json 的 SHA-256 必须等于期望值；
//  3. 清单里登记的每个前端资源，APK 内实际内容的 SHA-256 必须与清单一致（自己解压校验，
//     不信任 Java 侧传进来的任何哈希）。
int verify_apk_static(const std::string& apk_path, const uint8_t expected_cert[32],
                      const uint8_t expected_manifest[32]);

bool sha256_hex_to_bytes32(const std::string& hex, uint8_t out[32]);
std::string sha256_bytes_to_hex(const uint8_t in[32]);
bool constant_time_eq(const uint8_t* a, const uint8_t* b, size_t n);

}  // namespace guard
