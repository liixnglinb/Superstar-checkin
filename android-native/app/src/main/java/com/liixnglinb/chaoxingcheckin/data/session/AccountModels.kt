package com.liixnglinb.chaoxingcheckin.data.session

/**
 * 账号配置（对应 `config.yaml` 的 `accounts[]`）。
 *
 * @param password 密码：可能是明文，也可能是 `MOB-AES:ivHex:cipherB64`（旧版 Capacitor 落盘格式）；
 *                 由 [AccountManager] 注入的密码解析函数决定怎么解。
 * @param cookie 浏览器预获取的 Cookie（填了就跳过密码登录，用来绕开登录风控）
 * @param alias 别名：只用于展示，不参与登录与签到
 */
data class Account(
    val username: String,
    val password: String,
    val cookie: String = "",
    val uid: Long = 0L,
    val fid: Long = 0L,
    val alias: String = "",
    val avatar: String = "",
)

/** 账号运行时元数据（键名与桌面端 storage 的 `cookie_` / `uid_` / `fid_` / `name_` / `schoolname_` / `avatar_` 一致） */
data class AccountMeta(
    val cookie: String = "",
    val uid: Long = 0L,
    val fid: Long = 0L,
    val name: String = "",
    val schoolname: String = "",
    val avatar: String = "",
)
