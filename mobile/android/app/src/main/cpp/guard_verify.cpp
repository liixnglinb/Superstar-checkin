#include "guard_verify.h"

#include <zlib.h>

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <map>
#include <vector>

#include "guard_sha256.h"

namespace guard {

namespace {

const uint32_t kEocdSig = 0x06054b50u;
const uint32_t kCentralSig = 0x02014b50u;
const uint32_t kLocalSig = 0x04034b50u;
const uint32_t kSchemeV2Id = 0x7109871au;
const uint32_t kSchemeV3Id = 0xf05368c0u;

inline uint16_t rd16(const uint8_t* p) {
  return (uint16_t)(p[0] | ((uint16_t)p[1] << 8));
}

inline uint32_t rd32(const uint8_t* p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

inline uint64_t rd64(const uint8_t* p) {
  return (uint64_t)rd32(p) | ((uint64_t)rd32(p + 4) << 32);
}

int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

std::string lower_ascii(std::string s) {
  for (char& c : s) c = (char)std::tolower((unsigned char)c);
  return s;
}

bool ends_with_ci(const std::string& s, const char* suffix) {
  size_t n = strlen(suffix);
  if (s.size() < n) return false;
  for (size_t i = 0; i < n; i++) {
    if (std::tolower((unsigned char)s[s.size() - n + i]) != std::tolower((unsigned char)suffix[i])) {
      return false;
    }
  }
  return true;
}

bool read_whole_file(const std::string& path, std::vector<uint8_t>& out) {
  FILE* f = fopen(path.c_str(), "rb");
  if (!f) return false;
  if (fseek(f, 0, SEEK_END) != 0) {
    fclose(f);
    return false;
  }
  long sz = ftell(f);
  if (sz <= 0 || sz > 128L * 1024L * 1024L) {
    fclose(f);
    return false;
  }
  if (fseek(f, 0, SEEK_SET) != 0) {
    fclose(f);
    return false;
  }
  out.resize((size_t)sz);
  size_t got = fread(out.data(), 1, out.size(), f);
  fclose(f);
  return got == out.size();
}

struct ZipEntry {
  uint16_t method;
  uint32_t comp_size;
  uint32_t uncomp_size;
  uint32_t local_offset;
};

struct ZipArchive {
  std::vector<uint8_t> buf;
  std::map<std::string, ZipEntry> entries;
  uint32_t cd_offset = 0;

  bool load(const std::string& path) {
    if (!read_whole_file(path, buf)) return false;
    if (buf.size() < 22) return false;
    size_t max_back = std::min<size_t>(buf.size(), 22 + 65535);
    size_t eocd = 0;
    bool found = false;
    for (size_t k = 0; k + 22 <= max_back; k++) {
      size_t pos = buf.size() - 22 - k;
      if (rd32(&buf[pos]) == kEocdSig) {
        eocd = pos;
        found = true;
        break;
      }
    }
    if (!found) return false;
    uint32_t total_entries = rd16(&buf[eocd + 10]);
    uint32_t cd_size = rd32(&buf[eocd + 12]);
    uint32_t cd_off = rd32(&buf[eocd + 16]);
    if ((uint64_t)cd_off + cd_size > buf.size()) return false;
    cd_offset = cd_off;

    size_t pos = cd_off;
    for (uint32_t i = 0; i < total_entries; i++) {
      if (pos + 46 > buf.size()) return false;
      if (rd32(&buf[pos]) != kCentralSig) return false;
      uint16_t method = rd16(&buf[pos + 10]);
      uint32_t comp = rd32(&buf[pos + 20]);
      uint32_t uncomp = rd32(&buf[pos + 24]);
      uint16_t name_len = rd16(&buf[pos + 28]);
      uint16_t extra_len = rd16(&buf[pos + 30]);
      uint16_t comment_len = rd16(&buf[pos + 32]);
      uint32_t local_off = rd32(&buf[pos + 42]);
      size_t name_start = pos + 46;
      if (name_start + name_len > buf.size()) return false;
      std::string name((const char*)&buf[name_start], name_len);
      // 只保留校验需要的条目，省内存
      if (name.compare(0, 14, "assets/public/") == 0 || name.compare(0, 9, "META-INF/") == 0) {
        ZipEntry e;
        e.method = method;
        e.comp_size = comp;
        e.uncomp_size = uncomp;
        e.local_offset = local_off;
        entries[name] = e;
      }
      pos = name_start + name_len + extra_len + comment_len;
    }
    return !entries.empty();
  }

  bool read_entry(const ZipEntry& e, std::vector<uint8_t>& out) const {
    if ((uint64_t)e.local_offset + 30 > buf.size()) return false;
    const uint8_t* lo = &buf[e.local_offset];
    if (rd32(lo) != kLocalSig) return false;
    uint16_t name_len = rd16(lo + 26);
    uint16_t extra_len = rd16(lo + 28);
    uint64_t data_start = (uint64_t)e.local_offset + 30 + name_len + extra_len;
    if (data_start + e.comp_size > buf.size()) return false;
    if (e.method == 0) {
      if (e.comp_size != e.uncomp_size) return false;
      out.assign(buf.begin() + (size_t)data_start, buf.begin() + (size_t)(data_start + e.comp_size));
      return true;
    }
    if (e.method != 8) return false;

    z_stream zs;
    memset(&zs, 0, sizeof(zs));
    if (inflateInit2(&zs, -MAX_WBITS) != Z_OK) return false;
    zs.next_in = const_cast<Bytef*>(&buf[(size_t)data_start]);
    zs.avail_in = (uInt)e.comp_size;
    out.clear();
    if (e.uncomp_size < 64u * 1024u * 1024u) out.reserve(e.uncomp_size);
    uint8_t chunk[16384];
    int ret = Z_OK;
    do {
      zs.next_out = chunk;
      zs.avail_out = (uInt)sizeof(chunk);
      ret = inflate(&zs, Z_NO_FLUSH);
      if (ret != Z_OK && ret != Z_STREAM_END) {
        inflateEnd(&zs);
        return false;
      }
      size_t produced = sizeof(chunk) - zs.avail_out;
      if (out.size() + produced > (size_t)e.uncomp_size + 1) {
        inflateEnd(&zs);
        return false;
      }
      out.insert(out.end(), chunk, chunk + produced);
    } while (ret != Z_STREAM_END);
    inflateEnd(&zs);
    return out.size() == e.uncomp_size;
  }

  bool read(const std::string& name, std::vector<uint8_t>& out) const {
    auto it = entries.find(name);
    if (it == entries.end()) return false;
    return read_entry(it->second, out);
  }
};

// —— 极简 DER / PKCS#7 解析：从 v1 签名文件里取出第一张证书的原始 DER ——
struct Tlv {
  uint8_t tag;
  size_t start;
  size_t val_off;
  size_t val_len;
  size_t end;
};

bool read_tlv(const uint8_t* p, size_t size, size_t off, Tlv& t) {
  if (off + 2 > size) return false;
  t.start = off;
  t.tag = p[off++];
  uint8_t l = p[off++];
  size_t len = 0;
  if ((l & 0x80) == 0) {
    len = l;
  } else {
    size_t n = l & 0x7f;
    if (n == 0 || n > 4 || off + n > size) return false;
    for (size_t i = 0; i < n; i++) len = (len << 8) | p[off++];
  }
  if (len > size - off) return false;
  t.val_off = off;
  t.val_len = len;
  t.end = off + len;
  return true;
}

bool next_child(const uint8_t* p, size_t parent_end, size_t& off, Tlv& child) {
  if (off >= parent_end) return false;
  if (!read_tlv(p, parent_end, off, child)) return false;
  off = child.end;
  return true;
}

bool parse_pkcs7_cert(const std::vector<uint8_t>& der, std::vector<uint8_t>& cert_out) {
  const uint8_t* p = der.data();
  size_t size = der.size();
  Tlv outer;
  if (!read_tlv(p, size, 0, outer) || outer.tag != 0x30) return false;

  size_t off = outer.val_off;
  Tlv first;
  if (!next_child(p, outer.end, off, first)) return false;  // contentType OID
  Tlv wrapper;
  if (!next_child(p, outer.end, off, wrapper) || wrapper.tag != 0xA0) return false;
  Tlv signed_data;
  if (!read_tlv(p, wrapper.end, wrapper.val_off, signed_data) || signed_data.tag != 0x30) return false;

  // SignedData: version, digestAlgorithms, encapContentInfo, [0] certificates, ...
  size_t sd_off = signed_data.val_off;
  Tlv t;
  int idx = 0;
  while (next_child(p, signed_data.end, sd_off, t)) {
    idx++;
    if (t.tag == 0xA0) {
      // certificates [0] IMPLICIT SET OF Certificate；取第一张证书（SEQUENCE）
      size_t c_off = t.val_off;
      Tlv cert;
      if (!read_tlv(p, t.end, c_off, cert) || cert.tag != 0x30) return false;
      cert_out.assign(p + cert.start, p + cert.end);
      return !cert_out.empty();
    }
    if (idx > 6) break;
  }
  return false;
}

// —— APK Signing Block v2/v3：取第一个 signer 的证书 DER ——
bool parse_v2_signer_cert(const uint8_t* v, size_t len, std::vector<uint8_t>& cert_out) {
  // value: u32 signers_len, signers...
  if (len < 8) return false;
  size_t off = 0;
  uint32_t signers_len = rd32(v + off);
  off += 4;
  if (signers_len > len - off || signers_len == 0) return false;
  // 第一个 signer: u32 signer_len, signer...
  if (off + 4 > len) return false;
  uint32_t signer_len = rd32(v + off);
  off += 4;
  if (signer_len == 0 || off + signer_len > len) return false;
  // signer: u32 signed_data_len, signed_data...
  if (off + 4 > len) return false;
  uint32_t signed_data_len = rd32(v + off);
  off += 4;
  if (signed_data_len == 0 || off + signed_data_len > len) return false;
  size_t sd_end = off + signed_data_len;
  // signed_data: u32 digests_len, digests, u32 certs_len, certs
  if (off + 4 > sd_end) return false;
  uint32_t digests_len = rd32(v + off);
  off += 4;
  if (digests_len > sd_end - off) return false;
  off += digests_len;
  if (off + 4 > sd_end) return false;
  uint32_t certs_len = rd32(v + off);
  off += 4;
  if (certs_len == 0 || certs_len > sd_end - off) return false;
  if (off + 4 > sd_end) return false;
  uint32_t cert_len = rd32(v + off);
  off += 4;
  if (cert_len == 0 || cert_len > sd_end - off) return false;
  cert_out.assign(v + off, v + off + cert_len);
  return true;
}

bool extract_v2_cert(const ZipArchive& zip, std::vector<uint8_t>& cert_out) {
  const size_t n = zip.buf.size();
  if (zip.cd_offset < 32 || zip.cd_offset > n) return false;
  const uint8_t* p = zip.buf.data();
  const uint8_t* magic = p + zip.cd_offset - 16;
  static const char kMagic[] = "APK Sig Block 42";
  if (memcmp(magic, kMagic, 16) != 0) return false;
  uint64_t footer_size = rd64(p + zip.cd_offset - 24);
  if (footer_size < 24 || footer_size > (uint64_t)zip.cd_offset - 8) return false;
  size_t block_start = (size_t)((uint64_t)zip.cd_offset - footer_size - 8);
  if (rd64(p + block_start) != footer_size) return false;

  size_t pos = block_start + 8;
  size_t pairs_end = zip.cd_offset - 24;
  while (pos + 8 <= pairs_end) {
    uint64_t pair_len = rd64(p + pos);
    pos += 8;
    if (pair_len < 4 || pair_len > pairs_end - pos) return false;
    uint32_t id = rd32(p + pos);
    const uint8_t* val = p + pos + 4;
    size_t val_len = (size_t)pair_len - 4;
    if (id == kSchemeV2Id || id == kSchemeV3Id) {
      if (parse_v2_signer_cert(val, val_len, cert_out)) return true;
    }
    pos += (size_t)pair_len;
  }
  return false;
}

// —— 清单 JSON 解析（格式固定为 {"version":1,"files":{"a":"<64hex>",...}}）——
bool safe_rel_name(const std::string& s) {
  if (s.empty() || s[0] == '/' || s.size() > 200) return false;
  if (s.find("..") != std::string::npos) return false;
  for (char c : s) {
    if (!(std::isalnum((unsigned char)c) || c == '.' || c == '_' || c == '-' || c == '/')) return false;
  }
  return true;
}

bool parse_manifest_files(const std::string& json, std::map<std::string, std::string>& files) {
  size_t pos = json.find("\"files\"");
  if (pos == std::string::npos) return false;
  pos = json.find('{', pos);
  if (pos == std::string::npos) return false;
  pos++;
  while (pos < json.size()) {
    while (pos < json.size() && std::isspace((unsigned char)json[pos])) pos++;
    if (pos >= json.size()) return false;
    if (json[pos] == '}') break;
    if (json[pos] != '"') return false;
    size_t ks = ++pos;
    size_t ke = json.find('"', ks);
    if (ke == std::string::npos) return false;
    std::string key = json.substr(ks, ke - ks);
    pos = ke + 1;
    while (pos < json.size() && std::isspace((unsigned char)json[pos])) pos++;
    if (pos >= json.size() || json[pos] != ':') return false;
    pos++;
    while (pos < json.size() && std::isspace((unsigned char)json[pos])) pos++;
    if (pos >= json.size() || json[pos] != '"') return false;
    size_t vs = ++pos;
    size_t ve = json.find('"', vs);
    if (ve == std::string::npos) return false;
    std::string val = json.substr(vs, ve - vs);
    pos = ve + 1;
    while (pos < json.size() && std::isspace((unsigned char)json[pos])) pos++;
    if (pos < json.size() && json[pos] == ',') {
      pos++;
    } else if (pos < json.size() && json[pos] == '}') {
      files[key] = val;
      break;
    } else {
      return false;
    }
    files[key] = val;
  }
  return !files.empty();
}

}  // namespace

bool sha256_hex_to_bytes32(const std::string& hex, uint8_t out[32]) {
  if (hex.size() != 64) return false;
  for (size_t i = 0; i < 32; i++) {
    int hi = hex_val(hex[i * 2]);
    int lo = hex_val(hex[i * 2 + 1]);
    if (hi < 0 || lo < 0) return false;
    out[i] = (uint8_t)((hi << 4) | lo);
  }
  return true;
}

std::string sha256_bytes_to_hex(const uint8_t in[32]) {
  static const char* kHex = "0123456789abcdef";
  std::string s;
  s.resize(64);
  for (size_t i = 0; i < 32; i++) {
    s[i * 2] = kHex[in[i] >> 4];
    s[i * 2 + 1] = kHex[in[i] & 0x0f];
  }
  return s;
}

bool constant_time_eq(const uint8_t* a, const uint8_t* b, size_t n) {
  uint8_t diff = 0;
  for (size_t i = 0; i < n; i++) diff |= (uint8_t)(a[i] ^ b[i]);
  return diff == 0;
}

int verify_apk_static(const std::string& apk_path, const uint8_t expected_cert[32],
                      const uint8_t expected_manifest[32]) {
  ZipArchive zip;
  if (!zip.load(apk_path)) return kZipError;

  // 1) v2/v3 签名块证书 + v1 签名文件证书：两个都必须等于期望证书
  std::vector<uint8_t> v2cert;
  if (!extract_v2_cert(zip, v2cert)) return kCertMismatch;
  uint8_t cert_sha[32];
  sha256(v2cert.data(), v2cert.size(), cert_sha);
  if (!constant_time_eq(cert_sha, expected_cert, 32)) return kCertMismatch;

  bool has_v1 = false;
  for (const auto& kv : zip.entries) {
    const std::string& name = kv.first;
    if (name.compare(0, 9, "META-INF/") != 0) continue;
    if (!(ends_with_ci(name, ".RSA") || ends_with_ci(name, ".EC") || ends_with_ci(name, ".DSA"))) continue;
    std::vector<uint8_t> sig;
    if (!zip.read_entry(kv.second, sig)) return kZipError;
    std::vector<uint8_t> v1cert;
    if (!parse_pkcs7_cert(sig, v1cert)) return kCertMismatch;
    uint8_t v1sha[32];
    sha256(v1cert.data(), v1cert.size(), v1sha);
    if (!constant_time_eq(v1sha, cert_sha, 32)) return kCertMismatch;
    has_v1 = true;
    break;
  }
  if (!has_v1) return kCertMismatch;

  // 2) guard-manifest.json 自身哈希
  std::vector<uint8_t> manifest_bytes;
  if (!zip.read("assets/public/guard-manifest.json", manifest_bytes)) return kManifestHash;
  uint8_t manifest_sha[32];
  sha256(manifest_bytes.data(), manifest_bytes.size(), manifest_sha);
  if (!constant_time_eq(manifest_sha, expected_manifest, 32)) return kManifestHash;

  // 3) 清单登记的全部前端资源哈希
  std::string manifest_json((const char*)manifest_bytes.data(), manifest_bytes.size());
  std::map<std::string, std::string> files;
  if (!parse_manifest_files(manifest_json, files)) return kManifestParse;
  for (const auto& kv : files) {
    const std::string& rel = kv.first;
    std::string want = lower_ascii(kv.second);
    if (!safe_rel_name(rel) || want.size() != 64) return kManifestParse;
    std::vector<uint8_t> content;
    if (!zip.read("assets/public/" + rel, content)) return kEntryMismatch;
    uint8_t h[32];
    sha256(content.data(), content.size(), h);
    if (sha256_bytes_to_hex(h) != want) return kEntryMismatch;
  }
  return kOk;
}

}  // namespace guard
