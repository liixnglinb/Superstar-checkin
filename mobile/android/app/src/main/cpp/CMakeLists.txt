cmake_minimum_required(VERSION 3.18)
project(superstar_guard CXX)

set(GUARD_CERT_SHA256 "" CACHE STRING "expected signing cert SHA-256 hex")
set(GUARD_MANIFEST_SHA256 "" CACHE STRING "expected guard-manifest.json SHA-256 hex")

# 期望指纹做一次十六进制编码后写进生成头：避免 strings 直接扫到指纹明文
string(HEX "${GUARD_CERT_SHA256}" GUARD_CERT_HEXOBF)
string(HEX "${GUARD_MANIFEST_SHA256}" GUARD_MANIFEST_HEXOBF)
file(MAKE_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/generated)
file(WRITE ${CMAKE_CURRENT_BINARY_DIR}/generated/guard_config.h
"#pragma once\n"
"static const char GUARD_CERT_HEXOBF[] = \"${GUARD_CERT_HEXOBF}\";\n"
"static const char GUARD_MANIFEST_HEXOBF[] = \"${GUARD_MANIFEST_HEXOBF}\";\n")

add_library(guard SHARED guard_sha256.cpp guard_verify.cpp guard_jni.cpp)
target_include_directories(guard PRIVATE ${CMAKE_CURRENT_BINARY_DIR}/generated ${CMAKE_CURRENT_SOURCE_DIR})
target_compile_options(guard PRIVATE -O2 -fvisibility=hidden -fno-exceptions -fno-rtti -Wall -Wextra -Wno-unused-parameter -std=c++17)
target_link_libraries(guard z log)
