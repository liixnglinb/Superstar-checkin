package com.liixnglinb.chaoxingcheckin.data.session

import android.content.Context
import com.liixnglinb.chaoxingcheckin.spike.LegacyData
import org.yaml.snakeyaml.Yaml

/**
 * 账号来源：读旧版（Capacitor WebView）留下的 `config.yaml`。
 *
 * 旧版把整份数据打成「路径 → base64 内容」的快照存在 `CapacitorStorage` 的 `mobile-fs-v1` 里，
 * 密码是 `MOB-AES:ivHex:cipherB64`，AES 密钥在 AndroidKeyStore 里（阶段 0 的探针已实测能读出来）。
 *
 * 这里只做「读」，不改旧数据；密码解密后只在内存里用，绝不写日志。
 */
object LegacyAccounts {

    private const val MOB_AES_PREFIX = "MOB-AES:"

    @Volatile
    private var cachedKeyHex: String? = null

    @Volatile
    private var keyLoaded = false

    /** 读出全部账号；没有旧数据或读不出来返回空列表 */
    @Suppress("UNCHECKED_CAST")
    fun load(context: Context, log: (String) -> Unit = {}): List<Account> {
        val snapshot = LegacyData.readSnapshot(context)
        if (snapshot == null) {
            log("没有读到旧版数据快照（首次安装或已清数据）：请在应用里添加账号")
            return emptyList()
        }
        val configText = snapshot.entries
            .firstOrNull { it.key.endsWith("config.yaml") }
            ?.value?.toString(Charsets.UTF_8)
        if (configText.isNullOrEmpty()) {
            log("旧版快照里没有 config.yaml")
            return emptyList()
        }
        val config = try {
            Yaml().load<Any?>(configText) as? Map<String, Any?>
        } catch (e: Exception) {
            log("解析旧版 config.yaml 失败：${e.javaClass.simpleName}")
            null
        } ?: return emptyList()

        val raw = config["accounts"] as? List<*> ?: return emptyList()
        val out = mutableListOf<Account>()
        for (item in raw) {
            val map = item as? Map<*, *> ?: continue
            val username = map["username"]?.toString().orEmpty()
            if (username.isEmpty()) continue
            out.add(
                Account(
                    username = username,
                    password = map["password"]?.toString().orEmpty(),
                    cookie = map["cookie"]?.toString().orEmpty(),
                    uid = (map["uid"] as? Number)?.toLong() ?: 0L,
                    fid = (map["fid"] as? Number)?.toLong() ?: 0L,
                    alias = map["alias"]?.toString().orEmpty(),
                    avatar = map["avatar"]?.toString().orEmpty(),
                ),
            )
        }
        log("从旧版数据读到 ${out.size} 个账号")
        return out
    }

    /**
     * 把账号里的密码解成明文：明文直接返回；`MOB-AES:` 密文用安全存储里的 AES 密钥解；
     * 解不开返回 null（由调用方提示用户重新输入密码）。
     */
    fun resolvePassword(context: Context, account: Account): String? {
        val stored = account.password
        if (stored.isEmpty()) return null
        if (!stored.startsWith(MOB_AES_PREFIX)) return stored
        val keyHex = secureKeyHex(context) ?: return null
        return LegacyData.decryptMobAes(stored, keyHex)
    }

    private fun secureKeyHex(context: Context): String? {
        if (keyLoaded) return cachedKeyHex
        val hex = LegacyData.readSecureKeyHex(context)
        cachedKeyHex = hex
        keyLoaded = true
        return hex
    }
}
