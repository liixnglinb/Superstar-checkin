package com.liixnglinb.chaoxingcheckin.data.store

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

/** data/store 位置部分单测：预设匹配、增删改、漂移半径与漂移、常用位置、存储读写 */
class LocationStoreTest {

    private fun tempDir(): File = Files.createTempDirectory("location-store").toFile()

    /** 两点间距离（米），haversine */
    private fun distanceMeters(a: GeoPoint, b: GeoPoint): Double {
        val r = 6371000.0
        val dLat = Math.toRadians(b.lat - a.lat)
        val dLon = Math.toRadians(b.lon - a.lon)
        val h = sin(dLat / 2) * sin(dLat / 2) +
            cos(Math.toRadians(a.lat)) * cos(Math.toRadians(b.lat)) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * r * atan2(sqrt(h), sqrt(1 - h))
    }

    // —— 预设匹配 ——

    @Test
    fun findConfigLocationTakesFirstMatchThenWildcard() {
        val locations = listOf(
            GeoLocation("c1", 1.0, 1.0, "周一专用", listOf(1)),
            GeoLocation("c1", 2.0, 2.0, "不限星期"),
            GeoLocation("*", 3.0, 3.0, "通配"),
        )
        // 按数组顺序取第一条命中：今天在「周一专用」的星期列表里 → 用它
        assertEquals("周一专用", GeoRules.findConfigLocation(locations, "c1", 1)?.address)
        // 今天不在「周一专用」的星期列表里 → 继续往后，取到不限星期的那条
        assertEquals("不限星期", GeoRules.findConfigLocation(locations, "c1", 3)?.address)
        // 只有按星期的条目时，看今天是否在列表里
        val weekdayOnly = listOf(GeoLocation("c1", 1.0, 1.0, "周一专用", listOf(1)))
        assertNotNull(GeoRules.findConfigLocation(weekdayOnly, "c1", 1))
        assertEquals(
            "今天不在星期列表里 → 回落通配",
            "通配",
            GeoRules.findConfigLocation(weekdayOnly + GeoLocation("*", 3.0, 3.0, "通配"), "c1", 3)?.address,
        )
        // 没有精确匹配时用通配
        assertEquals("通配", GeoRules.findConfigLocation(locations, "c999", 1)?.address)
        // 什么都没有
        assertNull(GeoRules.findConfigLocation(emptyList(), "c1", 1))
    }

    // —— 增删改 ——

    @Test
    fun upsertReplacesAllEntriesOfCourseAndKeepsWildcard() {
        val locations = listOf(
            GeoLocation("c1", 1.0, 1.0, "旧", listOf(1)),
            GeoLocation("c1", 1.5, 1.5, "旧的第二条", listOf(3)),
            GeoLocation("*", 3.0, 3.0, "通配"),
        )
        val result = GeoRules.upsertCourseLocation(locations, "c1", 2.0, 2.0, " 新地址 ")
        assertTrue(result.ok)
        assertEquals("预设位置已保存", result.message)
        assertEquals(2, result.locations.size)
        assertEquals(1, result.locations.count { it.courseId == "c1" })
        assertEquals("新地址", result.locations.first { it.courseId == "c1" }.address)
        assertEquals(1, result.locations.count { it.courseId == "*" })
        // 原数组不变
        assertEquals(3, locations.size)
    }

    @Test
    fun upsertRejectsOutOfRangeCoordinates() {
        val base = listOf(GeoLocation("c1", 1.0, 1.0))
        val lat = GeoRules.upsertCourseLocation(base, "c1", 91.0, 1.0, "")
        assertFalse(lat.ok)
        assertEquals("纬度需在 -90 ~ 90 之间", lat.message)
        val lon = GeoRules.upsertCourseLocation(base, "c1", 1.0, 181.0, "")
        assertFalse(lon.ok)
        assertEquals("经度需在 -180 ~ 180 之间", lon.message)
        val nan = GeoRules.upsertCourseLocation(base, "c1", Double.NaN, 1.0, "")
        assertFalse(nan.ok)
    }

    @Test
    fun deleteReportsWhetherRemoved() {
        val locations = listOf(GeoLocation("c1", 1.0, 1.0), GeoLocation("*", 2.0, 2.0))
        val hit = GeoRules.deleteCourseLocation(locations, "c1")
        assertTrue(hit.removed)
        assertEquals(1, hit.locations.size)
        val miss = GeoRules.deleteCourseLocation(locations, "c999")
        assertFalse(miss.removed)
        assertEquals(2, miss.locations.size)
    }

    // —— 漂移 ——

    @Test
    fun clampLocationRadiusStaysInFiveToThirty() {
        assertEquals(10, GeoRules.clampLocationRadius(0.0))
        assertEquals(10, GeoRules.clampLocationRadius(Double.NaN))
        assertEquals(5, GeoRules.clampLocationRadius(3.0))
        assertEquals(30, GeoRules.clampLocationRadius(100.0))
        assertEquals(12, GeoRules.clampLocationRadius(12.4))
    }

    @Test
    fun addGpsDriftStaysInsideRadiusAndMovesThePoint() {
        val origin = GeoPoint(30.0, 120.0)
        val random = Random(42)
        for (i in 0 until 50) {
            val drifted = GeoRules.addGpsDrift(origin.lat, origin.lon, 10, random)
            val d = distanceMeters(origin, drifted)
            assertTrue("漂移 ${d}m 应在 1~10 米内", d >= 0.9 && d <= 10.5)
            assertTrue("不能等于原坐标", abs(drifted.lat - origin.lat) > 0 || abs(drifted.lon - origin.lon) > 0)
        }
        // 不指定半径时落在 5~30 米
        val wide = GeoRules.addGpsDrift(origin.lat, origin.lon, 0, random)
        val dw = distanceMeters(origin, wide)
        assertTrue("默认漂移 ${dw}m 应在 5~30 米内", dw >= 4.5 && dw <= 30.5)
    }

    // —— 存储 ——

    @Test
    fun storePersistsCoursePresetsAndFindsThem() {
        val dir = tempDir()
        val store = LocationStore(dir)
        assertTrue(store.upsertCourseLocation("c1", 30.1, 120.2, "主教 301").ok)
        assertTrue(store.upsertCourseLocation("*", 30.9, 120.9, "通配兜底").ok)

        val again = LocationStore(dir)
        assertEquals(2, again.listCourseLocations().size)
        assertEquals("主教 301", again.findPreset("c1", 1)?.address)
        // 没配过的课走通配
        assertEquals("通配兜底", again.findPreset("c999", 1)?.address)
        // 只有通配也算「有预设」（v3.17.8 漏判过）
        val wildcardOnly = LocationStore(tempDir())
        wildcardOnly.upsertCourseLocation("*", 30.9, 120.9, "通配")
        assertTrue(wildcardOnly.hasPreset("c1", 1))

        assertTrue(again.deleteCourseLocation("c1").removed)
        assertEquals(1, LocationStore(dir).listCourseLocations().size)
    }

    @Test
    fun commonLocationDoesNotCountAsPreset() {
        val store = LocationStore(tempDir())
        assertFalse(store.hasPreset("c1", 1))
        // 常用位置只是「选位置」的候选：不设成预设就不该自动签到，必须提醒用户去选
        assertTrue(store.addCommonLocation("图书馆", 30.0, 120.0, "").ok)
        assertFalse(store.hasPreset("c1", 1))
        // 设成预设之后才算
        assertTrue(store.upsertCourseLocation("c1", 30.0, 120.0, "图书馆").ok)
        assertTrue(store.hasPreset("c1", 1))
    }

    @Test
    fun commonLocationValidatesAndCaps() {
        val store = LocationStore(tempDir())
        assertEquals("请填写位置名称", store.addCommonLocation("   ", 30.0, 120.0, "").message)
        assertFalse(store.addCommonLocation("名字".repeat(20), 30.0, 120.0, "").ok)
        assertFalse(store.addCommonLocation("教室", 91.0, 120.0, "").ok)
        assertFalse(store.addCommonLocation("教室", 30.0, 181.0, "").ok)

        val added = store.addCommonLocation("主教 301", 30.1, 120.2, "某大学主教")
        assertTrue(added.ok)
        assertNotNull(added.location)
        assertEquals(1, store.listCommonLocations().size)

        for (i in 0 until GeoRules.MAX_COMMON_LOCATIONS - 1) {
            assertTrue(store.addCommonLocation("位置$i", 30.0, 120.0, "").ok)
        }
        val overflow = store.addCommonLocation("超限", 30.0, 120.0, "")
        assertFalse(overflow.ok)
        assertEquals(GeoRules.MAX_COMMON_LOCATIONS, store.listCommonLocations().size)

        assertTrue(store.deleteCommonLocation(added.location!!.id))
        assertFalse(store.deleteCommonLocation("不存在"))
    }

    @Test
    fun corruptFilesStartEmpty() {
        val dir = tempDir()
        File(dir, LocationStore.COURSE_FILE).writeText("{ 这不是数组")
        File(dir, LocationStore.COMMON_FILE).writeText("也不是数组")

        val store = LocationStore(dir)
        assertTrue(store.listCourseLocations().isEmpty())
        assertTrue(store.listCommonLocations().isEmpty())
        assertFalse(store.hasPreset("c1", 1))
        // 损坏后仍可正常写入
        assertTrue(store.upsertCourseLocation("c1", 30.0, 120.0, "新").ok)
        assertEquals(1, LocationStore(dir).listCourseLocations().size)
    }
}
