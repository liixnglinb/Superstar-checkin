package com.liixnglinb.chaoxingcheckin.engine

import com.liixnglinb.chaoxingcheckin.data.session.AccountMeta
import com.liixnglinb.chaoxingcheckin.data.store.GeoLocation
import com.liixnglinb.chaoxingcheckin.data.store.GeoRules

/**
 * 签到引擎：preSign → analysis → stuSignajax 三步提交。
 *
 * 位置签到**只用预设位置**（课程预设或通配 `*`）：坐标 = 预设坐标 + 小范围漂移，
 * 地址用预设自带的地址（地址与坐标同源）。不做三角定位多点试探——那种行为在服务端日志里很显眼。
 */
object CheckinEngine {

    /** 普通签到 */
    suspend fun simpleCheckin(
        meta: AccountMeta,
        aid: String,
        courseId: String,
        classId: String,
    ): String {
        CheckinApi.preSign(meta.cookie, aid, meta.uid, courseId, classId)
        return CheckinApi.submitSign(
            meta.cookie,
            SignParams(
                name = meta.name,
                activeId = aid,
                uid = meta.uid,
                fid = meta.fid,
            ),
        )
    }

    /** 二维码签到（enc 来自扫码识别） */
    suspend fun qrCheckin(meta: AccountMeta, aid: String, enc: String): String {
        CheckinApi.preSign(meta.cookie, aid, meta.uid, "", "")
        return CheckinApi.submitSign(
            meta.cookie,
            SignParams(
                name = meta.name,
                activeId = aid,
                uid = meta.uid,
                fid = meta.fid,
                enc = enc,
            ),
        )
    }

    /**
     * 位置签到：提交预设位置（带漂移）。
     *
     * @param preset 这门课的预设位置（没有预设时上层会提醒用户去选，不会走到这里）
     * @param radiusM 漂移半径（米），由 [GeoRules.clampLocationRadius] 夹到 5~30
     */
    suspend fun geoCheckin(
        meta: AccountMeta,
        aid: String,
        courseId: String,
        classId: String,
        preset: GeoLocation,
        radiusM: Int,
    ): String {
        CheckinApi.preSign(meta.cookie, aid, meta.uid, courseId, classId)
        val point = GeoRules.addGpsDrift(preset.lat, preset.lon, radiusM)
        return CheckinApi.submitSign(
            meta.cookie,
            SignParams(
                name = meta.name,
                activeId = aid,
                uid = meta.uid,
                address = preset.address,
                latitude = point.lat,
                longitude = point.lon,
                fid = meta.fid,
                ifTiJiao = true,
            ),
        )
    }
}
