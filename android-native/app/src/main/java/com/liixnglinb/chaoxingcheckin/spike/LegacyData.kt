package com.liixnglinb.chaoxingcheckin.spike

import android.content.Context
import android.util.Base64
import org.json.JSONObject
import org.yaml.snakeyaml.Yaml
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * 旧版（Capacitor WebView）留下的数据读取，只读、不改任何东西。
 *
 * 旧版不用真实文件系统：config.yaml、sign-state.json、common-locations.json 等全部打成一张
 * 「路径 → base64 内容」的快照，存在 Capacitor Preferences（SharedPreferences）里，键名 `mobile-fs-v1`。
 * 账号密码在 config.yaml 里是 `MOB-AES:ivHex:cipherB64`，AES 密钥存在
 * @aparajita/capacitor-secure-storage 的 SharedPreferences（WSSecureStorageSharedPreferences）里，
 * 值用 AndroidKeyStore 同名别名的 AES/GCM 密钥加密。
 */
object LegacyData {

    private const val PREFS = "CapacitorStorage"
    private const val SNAPSHOT_KEY = "mobile-fs-v1"
    private const val SECURE_PREFS = "WSSecureStorageSharedPreferences"
    private const val MOB_AES_PREFIX = "MOB-AES:"

    data class Account(
        val username: String,
        val password: String,
        val cookie: String,
        val uid: Long,
        val fid: Long,
    )

    data class Summary(
        val fileCount: Int,
        val files: List<String>,
        val accounts: Int,
        val geoLocations: Int,
        val coordSystem: String?,
        val processedAids: Int,
        val commonLocations: Int,
        val secureKeyFound: Boolean,
        /** null = 没有可解的密码；true/false = 解密成功/失败（不打印密码本身） */
        val passwordDecryptOk: Boolean?,
    )

    /** 读整张快照：路径 → 内容字节；没有快照返回 null */
    fun readSnapshot(context: Context): Map<String, ByteArray>? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(SNAPSHOT_KEY, null) ?: return null
        return try {
            val obj = JSONObject(raw)
            val out = mutableMapOf<String, ByteArray>()
            for (key in obj.keys()) {
                val b64 = obj.optString(key, "")
                out[key] = Proto.base64ToBytes(b64)
            }
            out
        } catch (_: Exception) {
            null
        }
    }

    private fun Map<String, ByteArray>.fileEndingWith(suffix: String): String? =
        entries.firstOrNull { it.key.endsWith(suffix) }?.value?.toString(Charsets.UTF_8)

    @Suppress("UNCHECKED_CAST")
    private fun loadYaml(text: String): Map<String, Any?> =
        try {
            (Yaml().load<Any?>(text) as? Map<String, Any?>) ?: emptyMap()
        } catch (_: Exception) {
            emptyMap()
        }

    fun summarize(context: Context): Summary {
        val snapshot = readSnapshot(context) ?: return Summary(
            0, emptyList(), 0, 0, null, 0, 0, false, null,
        )
        val configText = snapshot.fileEndingWith("config.yaml").orEmpty()
        val config = loadYaml(configText)
        val accounts = (config["accounts"] as? List<*>)?.size ?: 0
        val geo = config["geo"] as? Map<*, *>
        val geoLocations = (geo?.get("locations") as? List<*>)?.size ?: 0
        val coordSystem = geo?.get("coordSystem")?.toString()

        val signStateText = snapshot.fileEndingWith("sign-state.json")
        val processedAids = signStateText?.let {
            try {
                val obj = JSONObject(it)
                obj.optJSONArray("processedAids")?.length() ?: 0
            } catch (_: Exception) {
                0
            }
        } ?: 0

        val commonText = snapshot.fileEndingWith("common-locations.json")
        val commonLocations = commonText?.let {
            try {
                org.json.JSONArray(it).length()
            } catch (_: Exception) {
                0
            }
        } ?: 0

        val keyHex = readSecureKeyHex(context)
        val firstPwd = firstAccount(context)?.password.orEmpty()
        val decryptOk = when {
            keyHex == null || !firstPwd.startsWith(MOB_AES_PREFIX) -> null
            else -> decryptMobAes(firstPwd, keyHex) != null
        }

        return Summary(
            fileCount = snapshot.size,
            files = snapshot.keys.sorted(),
            accounts = accounts,
            geoLocations = geoLocations,
            coordSystem = coordSystem,
            processedAids = processedAids,
            commonLocations = commonLocations,
            secureKeyFound = keyHex != null,
            passwordDecryptOk = decryptOk,
        )
    }

    /** 取第一个账号（验证 IM 链路用）；没有账号或读不出来返回 null */
    fun firstAccount(context: Context): Account? {
        val snapshot = readSnapshot(context) ?: return null
        val configText = snapshot.fileEndingWith("config.yaml") ?: return null
        val config = loadYaml(configText)
        val list = config["accounts"] as? List<*> ?: return null
        val first = list.firstOrNull() as? Map<*, *> ?: return null
        val username = first["username"]?.toString().orEmpty()
        val cookie = first["cookie"]?.toString().orEmpty()
        if (username.isEmpty() || cookie.isEmpty()) return null
        return Account(
            username = username,
            password = first["password"]?.toString().orEmpty(),
            cookie = cookie,
            uid = (first["uid"] as? Number)?.toLong() ?: 0L,
            fid = (first["fid"] as? Number)?.toLong() ?: 0L,
        )
    }

    /**
     * 从安全存储里把 32 字节 AES 密钥（hex 串）解出来。
     * 键名带插件前缀，这里不猜前缀：把所有条目都试一遍，解出来是 64 位十六进制就认。
     */
    fun readSecureKeyHex(context: Context): String? {
        val prefs = context.getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE)
        val store = try {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        } catch (_: Exception) {
            return null
        }
        for ((alias, value) in prefs.all) {
            if (value !is String) continue
            val parts = value.split('\u0010')
            if (parts.size != 2) continue
            val plain = try {
                val secret = store.getKey(alias, null) as? javax.crypto.SecretKey ?: continue
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                val iv = Base64.decode(parts[1], Base64.NO_PADDING or Base64.NO_WRAP)
                cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, iv))
                val data = Base64.decode(parts[0], Base64.NO_PADDING or Base64.NO_WRAP)
                String(cipher.doFinal(data), Charsets.UTF_8)
            } catch (_: Exception) {
                continue
            }
            if (plain.length == 64 && plain.all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' }) return plain
        }
        return null
    }

    /** 解 config.yaml 里的 `MOB-AES:ivHex:cipherB64`；失败返回 null */
    fun decryptMobAes(stored: String, keyHex: String): String? {
        if (!stored.startsWith(MOB_AES_PREFIX)) return null
        val body = stored.removePrefix(MOB_AES_PREFIX)
        val sep = body.indexOf(':')
        if (sep <= 0) return null
        return try {
            val iv = hexToBytes(body.substring(0, sep))
            val cipherBytes = Base64.decode(body.substring(sep + 1), Base64.DEFAULT)
            val key = SecretKeySpec(hexToBytes(keyHex), "AES")
            val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
            cipher.init(Cipher.DECRYPT_MODE, key, IvParameterSpec(iv))
            String(cipher.doFinal(cipherBytes), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    private fun hexToBytes(hex: String): ByteArray {
        val clean = hex.trim()
        val out = ByteArray(clean.length / 2)
        for (i in out.indices) {
            out[i] = clean.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
        return out
    }
}
