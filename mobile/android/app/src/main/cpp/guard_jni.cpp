#include <jni.h>

#include <android/log.h>
#include <dirent.h>
#include <sys/stat.h>
#include <sys/system_properties.h>
#include <unistd.h>

#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#include "guard_config.h"
#include "guard_verify.h"

namespace {

const char* kPackageName = "com.liixnglinb.chaoxingcheckin";

// 官方发布包完整性声明（源码遵循 GNU GPL-3.0 开源：https://github.com/liixnglinb/Superstar-checkin）
const char kAiNotice[] =
    "GNU GPL-3.0 open-source software: https://github.com/liixnglinb/Superstar-checkin. "
    "Official release builds verify signature and asset integrity to protect users from tampered APKs.";

std::string lower_ascii(std::string s) {
  for (char& c : s) c = (char)std::tolower((unsigned char)c);
  return s;
}

bool contains(const std::string& hay, const char* needle) {
  return hay.find(needle) != std::string::npos;
}

bool starts_with(const std::string& s, const char* prefix) {
  size_t n = strlen(prefix);
  return s.size() >= n && s.compare(0, n, prefix) == 0;
}

std::string get_prop(const char* name) {
  char buf[PROP_VALUE_MAX + 1];
  memset(buf, 0, sizeof(buf));
  int len = __system_property_get(name, buf);
  if (len <= 0) return "";
  if (len > PROP_VALUE_MAX) len = PROP_VALUE_MAX;
  return std::string(buf, (size_t)len);
}

bool read_text_file(const char* path, size_t max_len, std::string& out) {
  FILE* f = fopen(path, "rb");
  if (!f) return false;
  out.clear();
  char buf[8192];
  size_t n;
  while ((n = fread(buf, 1, sizeof(buf), f)) > 0) {
    out.append(buf, n);
    if (out.size() >= max_len) break;
  }
  fclose(f);
  return !out.empty();
}

bool valid_apk_path(const std::string& p) {
  if (p.size() < 20 || p.size() > 1024) return false;
  bool prefix_ok = starts_with(p, "/data/app/") || starts_with(p, "/mnt/expand/") || starts_with(p, "/mnt/asec/");
  if (!prefix_ok) return false;
  if (p.find(kPackageName) == std::string::npos) return false;
  if (p.size() < 4 || p.compare(p.size() - 4, 4, ".apk") != 0) return false;
  return true;
}

bool ends_with_base_apk(const std::string& p) {
  return p.size() >= 9 && p.compare(p.size() - 9, 9, "/base.apk") == 0;
}

// 从 /proc/self/maps 里找已加载的 base.apk 路径：不信任 Java 传进来的路径（防止被改包后误导）
std::string find_apk_from_maps() {
  std::string maps;
  if (!read_text_file("/proc/self/maps", 8 * 1024 * 1024, maps)) return "";
  std::string fallback;
  size_t pos = 0;
  while (pos < maps.size()) {
    size_t nl = maps.find('\n', pos);
    if (nl == std::string::npos) nl = maps.size();
    size_t slash = maps.find('/', pos);
    if (slash != std::string::npos && slash < nl) {
      std::string path = maps.substr(slash, nl - slash);
      while (!path.empty() && (path.back() == '\r' || path.back() == ' ')) path.pop_back();
      if (valid_apk_path(path)) {
        if (ends_with_base_apk(path)) return path;
        if (fallback.empty()) fallback = path;
      }
    }
    pos = nl + 1;
  }
  return fallback;
}

bool detect_debugger() {
  FILE* f = fopen("/proc/self/status", "rb");
  if (!f) return false;
  char line[512];
  bool traced = false;
  while (fgets(line, sizeof(line), f)) {
    if (strncmp(line, "TracerPid:", 10) == 0) {
      int pid = atoi(line + 10);
      if (pid > 0) traced = true;
      break;
    }
  }
  fclose(f);
  return traced;
}

bool detect_root() {
  static const char* kPaths[] = {
      "/system/bin/su",       "/system/xbin/su",       "/sbin/su",          "/su/bin/su",
      "/system/bin/failsafe/su", "/data/local/su",     "/data/local/bin/su", "/data/local/xbin/su",
      "/system/sd/xbin/su",   "/system/bin/magisk",    "/data/adb/magisk",  "/data/adb/modules",
      "/sbin/.magisk",        "/data/adb/ksu",         "/data/adb/ap",      "/data/adb/apatch",
      "/system/app/Superuser.apk", "/system/app/SuperSU",
      "/data/local/tmp/frida-server", "/data/local/tmp/frida",
  };
  for (const char* p : kPaths) {
    if (access(p, F_OK) == 0) return true;
  }
  if (get_prop("ro.debuggable") == "1") return true;
  if (get_prop("ro.secure") == "0") return true;
  if (contains(get_prop("ro.build.tags"), "test-keys")) return true;
  // 解锁 Bootloader / 非 green 的 Verified Boot 状态：正常零售机为 green / locked
  std::string vb = get_prop("ro.boot.verifiedbootstate");
  if (vb == "orange" || vb == "red") return true;
  if (get_prop("ro.boot.flash.locked") == "0") return true;
  return false;
}

bool detect_emulator() {
  std::string fingerprint = lower_ascii(get_prop("ro.build.fingerprint"));
  std::string model = lower_ascii(get_prop("ro.product.model"));
  std::string brand = lower_ascii(get_prop("ro.product.brand"));
  std::string device = lower_ascii(get_prop("ro.product.device"));
  std::string product = lower_ascii(get_prop("ro.product.name"));
  std::string hardware = lower_ascii(get_prop("ro.hardware"));
  std::string manufacturer = lower_ascii(get_prop("ro.product.manufacturer"));

  if (get_prop("ro.kernel.qemu") == "1") return true;
  if (starts_with(fingerprint, "generic") || contains(fingerprint, "emulator")) return true;
  if (contains(model, "sdk_gphone") || contains(model, "emulator") || contains(model, "android sdk built for") ||
      contains(model, "google_sdk")) {
    return true;
  }
  if (contains(product, "sdk") || contains(product, "emulator") || contains(product, "simulator") ||
      contains(product, "vbox86")) {
    return true;
  }
  if (contains(hardware, "goldfish") || contains(hardware, "ranchu") || contains(hardware, "vbox86") ||
      contains(hardware, "qemu")) {
    return true;
  }
  if (contains(manufacturer, "genymotion")) return true;
  if (contains(brand, "generic") && contains(device, "generic")) return true;
  if (starts_with(device, "generic") || contains(device, "emulator")) return true;
  return false;
}

bool detect_hooks(JNIEnv* env) {
  // 1) 内存映射里找 Frida / Xposed / LSPosed / Substrate 注入模块
  std::string maps;
  if (read_text_file("/proc/self/maps", 8 * 1024 * 1024, maps)) {
    std::string low = lower_ascii(maps);
    static const char* kMarks[] = {"frida", "xposed", "lsposed", "libsubstrate", "libgadget"};
    for (const char* m : kMarks) {
      if (contains(low, m)) return true;
    }
  }
  // 2) 线程名：Frida 的 gum-js-loop / gmain / gdbus / pool-frida
  DIR* dir = opendir("/proc/self/task");
  if (dir) {
    struct dirent* ent;
    while ((ent = readdir(dir)) != nullptr) {
      if (ent->d_name[0] == '.') continue;
      std::string comm_path = std::string("/proc/self/task/") + ent->d_name + "/comm";
      std::string comm;
      if (read_text_file(comm_path.c_str(), 128, comm)) {
        std::string low = lower_ascii(comm);
        static const char* kThreadMarks[] = {"frida", "gum-js-loop", "pool-frida", "gmain", "gdbus", "linjector"};
        for (const char* m : kThreadMarks) {
          if (contains(low, m)) {
            closedir(dir);
            return true;
          }
        }
      }
    }
    closedir(dir);
  }
  // 3) Xposed 类是否存在（存在即说明框架已注入）
  if (env != nullptr) {
    static const char* kClasses[] = {
        "de/robv/android/xposed/XposedBridge",
        "de/robv/android/xposed/XposedHelpers",
        "com/saurik/substrate/MS",
    };
    for (const char* c : kClasses) {
      jclass cls = env->FindClass(c);
      if (cls != nullptr) {
        env->DeleteLocalRef(cls);
        return true;
      }
      if (env->ExceptionCheck()) env->ExceptionClear();
    }
  }
  return false;
}

int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

// 构建时 CMake 把期望指纹做了二次十六进制编码（string(HEX ...)），这里还原成 32 字节
bool decode_expected(const char* obf, uint8_t out[32]) {
  size_t n = strlen(obf);
  if (n != 128) return false;
  char ascii[65];
  for (size_t i = 0; i < 64; i++) {
    int hi = hex_val(obf[i * 2]);
    int lo = hex_val(obf[i * 2 + 1]);
    if (hi < 0 || lo < 0) return false;
    ascii[i] = (char)((hi << 4) | lo);
  }
  ascii[64] = 0;
  return guard::sha256_hex_to_bytes32(std::string(ascii, 64), out);
}

int native_env_check(JNIEnv* env) {
  if (detect_debugger()) return 1;
  if (detect_root()) return 2;
  if (detect_emulator()) return 3;
  if (detect_hooks(env)) return 4;
  return 0;
}

}  // namespace

extern "C" JNIEXPORT jint JNICALL
Java_com_liixnglinb_chaoxingcheckin_GuardNative_checkEnvironment(JNIEnv* env, jclass) {
  int rc = native_env_check(env);
  if (rc != 0) {
    __android_log_print(ANDROID_LOG_WARN, "AppGuardNative", "env deny: %d. %s", rc, kAiNotice);
  }
  return rc;
}

extern "C" JNIEXPORT jint JNICALL
Java_com_liixnglinb_chaoxingcheckin_GuardNative_verifyApk(JNIEnv* env, jclass, jstring jfallback) {
  std::string path = find_apk_from_maps();
  if (path.empty() && jfallback != nullptr) {
    const char* c = env->GetStringUTFChars(jfallback, nullptr);
    if (c != nullptr) {
      std::string p(c);
      env->ReleaseStringUTFChars(jfallback, c);
      if (valid_apk_path(p)) path = p;
    }
  }
  if (path.empty()) return guard::kBadArgs;
  uint8_t cert[32];
  uint8_t manifest[32];
  if (!decode_expected(GUARD_CERT_HEXOBF, cert)) return guard::kBadArgs;
  if (!decode_expected(GUARD_MANIFEST_HEXOBF, manifest)) return guard::kBadArgs;
  int rc = guard::verify_apk_static(path, cert, manifest);
  if (rc != 0) {
    __android_log_print(ANDROID_LOG_WARN, "AppGuardNative", "static deny: %d. %s", rc, kAiNotice);
  }
  return rc;
}
