package com.liixnglinb.chaoxingcheckin.data.net

import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** data/net 的纯逻辑单测：JSON 读取、Cookie 串、用户信息提取、课程 / 活动解析、轮询闸门 */
class NetPureTest {

    private fun cookie(name: String, value: String, domain: String, path: String = "/"): Cookie =
        Cookie.Builder().name(name).value(value).domain(domain).path(path).build()

    // —— Json ——

    @Test
    fun jsonTextTreatsNullAsEmpty() {
        assertEquals("", Json.text(JSONObject("""{"a":null}"""), "a"))
        assertEquals("", Json.text(JSONObject("{}"), "a"))
        assertEquals("1", Json.text(JSONObject("""{"a":1}"""), "a"))
        assertEquals("b", Json.pickText(JSONObject("""{"x":"","y":"b"}"""), "x", "y"))
        assertEquals(12L, Json.pickLong(JSONObject("""{"t":"12"}"""), "t"))
        assertEquals(0L, Json.pickLong(JSONObject("{}"), "t"))
    }

    @Test
    fun describeApiErrorDetectsLoginPage() {
        assertEquals("未登录或 Cookie 失效（接口返回登录页）", Json.describeApiError("<!DOCTYPE html><html>用户登录</html>"))
        assertEquals("空响应", Json.describeApiError("   "))
        assertEquals("""{"errorMsg":"非本班学生"}""", Json.describeApiError("""{"errorMsg":"非本班学生"}"""))
    }

    @Test
    fun normalizeUrlOnlyAcceptsHttpAndProtocolRelative() {
        assertEquals("https://x.com/a.png", Json.normalizeUrl("//x.com/a.png"))
        assertEquals("http://x.com/a.png", Json.normalizeUrl(" http://x.com/a.png "))
        assertEquals("", Json.normalizeUrl("x.com/a.png"))
        assertEquals("", Json.normalizeUrl("https://x.com/a.svg"))
    }

    // —— CookieJar ——

    @Test
    fun cookieJarBuildsHeaderForMatchingDomainOnly() {
        val jar = SimpleCookieJar()
        val url = "https://passport2-api.chaoxing.com/v11/loginregister".toHttpUrl()
        jar.saveFromResponse(
            url,
            listOf(
                cookie("UID", "123", "chaoxing.com"),
                cookie("fid", "456", "chaoxing.com"),
                cookie("scoped", "y", "chaoxing.com", "/v11"),
                cookie("other", "x", "example.com"),
            ),
        )

        val header = jar.cookieHeaderFor("mobilelearn.chaoxing.com")
        assertTrue(header.contains("UID=123"))
        assertTrue(header.contains("fid=456"))
        assertFalse("路径不匹配的 Cookie 不该带上", header.contains("scoped"))
        assertFalse("别的域的 Cookie 不该带上", header.contains("other"))
        assertEquals("123", jar.cookieValue("UID"))
        assertNull(jar.cookieValue("不存在"))
    }

    // —— 用户信息 ——

    @Test
    fun userInfoParsedWithImPasswordAndAvatar() {
        val info = LoginApi.parseUserInfo(
            JSONObject(
                """
                {"uid":123,"name":"张三","schoolname":"某大学","phone":"13800000000",
                 "pic":"http://photo.chaoxing.com/1.jpg",
                 "accountInfo":{"imAccount":{"password":"9c20"}}}
                """.trimIndent(),
            ),
        )
        assertEquals(123L, info.uid)
        assertEquals("张三", info.name)
        assertEquals("某大学", info.schoolname)
        assertEquals("13800000000", info.phone)
        assertEquals("9c20", info.imEncryptedPassword)
        assertEquals("http://photo.chaoxing.com/1.jpg", info.avatar)
    }

    @Test
    fun imPasswordMissingIsEmpty() {
        assertEquals("", LoginApi.extractImEncryptedPassword(JSONObject("""{"accountInfo":{}}""")))
        assertEquals("", LoginApi.extractImEncryptedPassword(JSONObject("{}")))
        assertEquals("", LoginApi.extractImEncryptedPassword(null))
    }

    @Test
    fun avatarFallsBackToDeepScan() {
        // 实测字段优先
        assertEquals(
            "http://photo.chaoxing.com/a.jpg",
            LoginApi.extractAvatarUrl(JSONObject("""{"pic":"http://photo.chaoxing.com/a.jpg"}""")),
        )
        // 头像类键名（强扫描）
        assertEquals(
            "https://x.com/h.png",
            LoginApi.extractAvatarUrl(JSONObject("""{"userInfo":{"headImg":"//x.com/h.png"}}""")),
        )
        // 图片类键名（弱扫描），svg 不算
        assertEquals(
            "https://x.com/b.png",
            LoginApi.extractAvatarUrl(JSONObject("""{"foo":{"bar":{"imageUrl":"https://x.com/b.png"}}}""")),
        )
        assertEquals("", LoginApi.extractAvatarUrl(JSONObject("""{"logo":"https://x.com/a.svg"}""")))
        assertEquals("", LoginApi.extractAvatarUrl(JSONObject("""{"pic":"不是地址"}""")))
        assertEquals("", LoginApi.extractAvatarUrl(null))
    }

    // —— 课程 ——

    @Test
    fun coursePageUsesContentIdAsClassId() {
        val courses = CourseApi.parseCoursePage(
            JSONObject(
                """
                {"result":1,"channelList":[
                  {"key":"131533226","content":{
                     "id":"131533226","isretire":0,"chatid":"chat-1",
                     "course":{"data":[
                        {"courseId":"210951295","id":"999","name":"高等数学",
                         "teacherfactor":"张老师","imageurl":"//img.chaoxing.com/a.png"}]}}},
                  {"content":{"id":"1"}}
                ]}
                """.trimIndent(),
            ),
        )
        assertEquals(1, courses.size)
        val c = courses[0]
        assertEquals("210951295", c.courseId)
        // classId 必须取 channel.content.id；data.id（999）是课程 ID，用它会被判「非本班学生」
        assertEquals("131533226", c.classId)
        assertEquals("高等数学", c.courseName)
        assertEquals("张老师", c.teacherName)
        assertEquals("https://img.chaoxing.com/a.png", c.imageUrl)
        assertFalse(c.isRetired)
        assertEquals("chat-1", c.chatId)
    }

    @Test
    fun coursePageFallsBackAndMarksRetired() {
        val courses = CourseApi.parseCoursePage(
            JSONObject(
                """
                {"result":1,"channelList":[
                  {"key":"K1","content":{"isretire":1,"course":{"data":[{"id":"C1"}]}}}
                ]}
                """.trimIndent(),
            ),
        )
        assertEquals(1, courses.size)
        assertEquals("C1", courses[0].courseId)
        // content.id 缺失时回落 channel.key
        assertEquals("K1", courses[0].classId)
        assertEquals("未知课程", courses[0].courseName)
        assertTrue(courses[0].isRetired)
    }

    // —— 活动 ——

    @Test
    fun activityListReadsCamelCaseAndLowercase() {
        val list = CourseApi.parseActivityList(
            JSONObject(
                """
                {"result":1,"data":{"activeList":[
                  {"id":"a1","activeType":2,"nameOne":"签到","startTime":1000,"endTime":2000,"status":1},
                  {"id":"a2","name":"旧字段","starttime":10,"endtime":20,"status":2}
                ]}}
                """.trimIndent(),
            ),
        )
        assertEquals(2, list.size)
        assertEquals("a1", list[0].activeId)
        assertEquals(2, list[0].activeType)
        assertEquals("签到", list[0].name)
        assertEquals(1000L, list[0].startTime)
        assertEquals(2000L, list[0].endTime)
        assertEquals("旧字段", list[1].name)
        assertEquals(10L, list[1].startTime)
        assertEquals(20L, list[1].endTime)
    }

    @Test
    fun shouldPollActivitySkipsFinishedOnes() {
        val now = 1_000_000L
        fun act(endTime: Long, status: Int) = ActivityItem("a", 2, "签到", 0L, endTime, status)

        assertTrue(CourseApi.shouldPollActivity(act(now + 1, 1), now))
        assertFalse(CourseApi.shouldPollActivity(act(now - 1, 1), now))
        // 恰好等于当前时刻算已结束
        assertFalse(CourseApi.shouldPollActivity(act(now, 1), now))
        // endTime 缺失时用 status 兜底
        assertFalse(CourseApi.shouldPollActivity(act(0L, 2), now))
        assertTrue(CourseApi.shouldPollActivity(act(0L, 1), now))
    }
}
