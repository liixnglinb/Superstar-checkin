// 主机侧自测：不依赖 Android，直接用 g++ 编译 guard_sha256.cpp + guard_verify.cpp
// 用法：
//   verify_apk selftest
//   verify_apk <apk路径> <期望证书SHA256> <期望清单SHA256>
#include <cstdio>
#include <cstring>
#include <string>

#include "guard_sha256.h"
#include "guard_verify.h"

static bool test_sha256() {
  {
    const char* msg = "abc";
    uint8_t out[32];
    guard::Sha256 s;
    s.update(msg, strlen(msg));
    s.final(out);
    if (guard::sha256_bytes_to_hex(out) != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") {
      fprintf(stderr, "sha256(abc) mismatch\n");
      return false;
    }
  }
  {
    uint8_t out[32];
    guard::Sha256 s;
    s.final(out);
    if (guard::sha256_bytes_to_hex(out) != "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855") {
      fprintf(stderr, "sha256(empty) mismatch\n");
      return false;
    }
  }
  {
    const char* msg = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
    uint8_t out[32];
    guard::Sha256 s;
    s.update(msg, strlen(msg));
    s.final(out);
    if (guard::sha256_bytes_to_hex(out) != "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1") {
      fprintf(stderr, "sha256(long) mismatch\n");
      return false;
    }
  }
  {
    uint8_t bytes[32];
    if (!guard::sha256_hex_to_bytes32("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", bytes)) {
      return false;
    }
    if (guard::sha256_bytes_to_hex(bytes) != "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f") {
      return false;
    }
  }
  return true;
}

int main(int argc, char** argv) {
  if (argc >= 2 && std::string(argv[1]) == "selftest") {
    if (!test_sha256()) return 1;
    printf("selftest ok\n");
    return 0;
  }
  if (argc < 4) {
    fprintf(stderr, "usage: %s selftest | <apk> <certSha256Hex> <manifestSha256Hex>\n", argv[0]);
    return 1;
  }
  uint8_t cert[32];
  uint8_t manifest[32];
  if (!guard::sha256_hex_to_bytes32(argv[2], cert) || !guard::sha256_hex_to_bytes32(argv[3], manifest)) {
    fprintf(stderr, "bad hex args\n");
    return 1;
  }
  int rc = guard::verify_apk_static(argv[1], cert, manifest);
  printf("verify rc=%d\n", rc);
  return rc == guard::kOk ? 0 : 2;
}
