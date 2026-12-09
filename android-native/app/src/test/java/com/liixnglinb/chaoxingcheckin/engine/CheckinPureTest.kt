package com.liixnglinb.chaoxingcheckin.engine

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 签到引擎纯逻辑单测：成功判定、坐标兜底、详情类型映射、analysis code 提取、提交响应归一 */
class CheckinPureTest {

    @Test
    fun successJudgementIgnoresFailureWording() {
        assertTrue(CheckinApi.isSuccessfulMessage("success"))
        assertTrue(CheckinApi.isSuccessfulMessage("success [已核对✓]"))
        assertTrue(CheckinApi.isSuccessfulMessage("签到成功"))
        assertTrue(CheckinApi.isSuccessfulMessage("您已签到"))
        assertFalse(CheckinApi.isSuccessfulMessage("failed: 参数为空"))
        assertFalse(CheckinApi.isSuccessfulMessage("签到失败"))
        assertFalse(CheckinApi.isSuccessfulMessage("unsuccessful"))
        // 提交成功但平台未确认：不能算成功
        assertFalse(CheckinApi.isSuccessfulMessage("success [⚠ 提交成功但平台未确认已签到，请手动检查]"))
    }

    @Test
    fun pickCoordinateSkipsEmptyZeroAndNonNumeric() {
        assertNull(CheckinApi.pickCoordinate("", "0", "abc"))
        assertEquals(30.1, CheckinApi.pickCoordinate("", "30.1")!!, 0.0001)
        assertEquals(31.0, CheckinApi.pickCoordinate("0", "", "31.0")!!, 0.0001)
    }

    @Test
    fun detailMapsTypeByOtherId() {
        assertEquals(CheckinType.QR, CheckinApi.parseDetail(JSONObject("""{"otherId":2}""")).type)

        val gesture = CheckinApi.parseDetail(JSONObject("""{"otherId":3}"""))
        assertTrue(gesture.unsupportedReason.contains("手势签到"))

        assertEquals(CheckinType.LOCATION, CheckinApi.parseDetail(JSONObject("""{"otherId":4}""")).type)

        val photo = CheckinApi.parseDetail(JSONObject("""{"otherId":0,"ifphoto":1}"""))
        assertEquals(CheckinType.NORMAL, photo.type)
        assertTrue(photo.unsupportedReason.contains("拍照签到"))

        val normal = CheckinApi.parseDetail(JSONObject("""{"otherId":0}"""))
        assertEquals(CheckinType.NORMAL, normal.type)
        assertEquals("", normal.unsupportedReason)
    }

    @Test
    fun detailFallsBackThroughThreeCoordinateGroups() {
        // 实测：第一组可能是空串，坐标落在第二组
        val second = CheckinApi.parseDetail(
            JSONObject(
                """
                {"otherId":4,"locationLatitude":"","locationLongitude":"",
                 "latitude":"30.1","longitude":"120.2",
                 "locationText":"某教学楼","locationRange":"50"}
                """.trimIndent(),
            ),
        )
        assertEquals(30.1, second.teacherLat!!, 0.0001)
        assertEquals(120.2, second.teacherLon!!, 0.0001)
        assertEquals("某教学楼", second.teacherAddress)
        assertEquals("50", second.teacherRange)

        // 第三组（高德坐标）
        val gd = CheckinApi.parseDetail(
            JSONObject("""{"otherId":4,"locationLatitude_gd":"31.0","locationLongitude_gd":"121.0"}"""),
        )
        assertEquals(31.0, gd.teacherLat!!, 0.0001)
        assertEquals(121.0, gd.teacherLon!!, 0.0001)

        // 三组都没有
        assertNull(CheckinApi.parseDetail(JSONObject("""{"otherId":4}""")).teacherLat)
    }

    @Test
    fun analysisCodeExtractedFromScript() {
        val text = "var x=1;code='+\\'ABC123\\';more"
        assertEquals("ABC123", CheckinApi.extractAnalysisCode(text))
        assertEquals("", CheckinApi.extractAnalysisCode("里面没有 code"))
    }

    @Test
    fun submitResponseNormalised() {
        assertEquals("success", CheckinApi.normalizeSubmitResponse("""{"status":1}"""))
        assertEquals("success", CheckinApi.normalizeSubmitResponse("""{"success":true}"""))
        assertEquals(
            "failed: 距教师指定签到地点 120 米",
            CheckinApi.normalizeSubmitResponse("""{"status":0,"mes":"距教师指定签到地点 120 米"}"""),
        )
        // 纯文本原样返回
        assertEquals("签到成功", CheckinApi.normalizeSubmitResponse("签到成功"))
    }
}
