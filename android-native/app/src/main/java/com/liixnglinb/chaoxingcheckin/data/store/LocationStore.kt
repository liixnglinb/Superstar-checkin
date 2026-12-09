package com.liixnglinb.chaoxingcheckin.data.store

import com.liixnglinb.chaoxingcheckin.data.net.Json
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.random.Random

/**
 * 课程预设位置（对应桌面端 `config.geo.locations` 的一条）。
 *
 * 坐标口径是**高德 GCJ-02**（v3.18.0 起全端统一，与学习通教师端坐标同一套）。
 */
data class GeoLocation(
    val courseId: String,
    val lat: Double,
    val lon: Double,
    val address: String = "",
    /** 只在这些星期生效（0 = 周日 … 6 = 周六，与 JS `getDay()` 一致）；空 = 不限 */
    val onlyOnWeekdays: List<Int> = emptyList(),
)

/** 常用位置（常去的教室 / 教学楼） */
data class CommonLocation(
    val id: String,
    val name: String,
    val lat: Double,
    val lon: Double,
    val address: String = "",
)

/** 一个可提交的坐标点 */
data class GeoPoint(val lat: Double, val lon: Double)

data class UpsertResult(val locations: List<GeoLocation>, val ok: Boolean, val message: String)

data class DeleteResult(val locations: List<GeoLocation>, val removed: Boolean)

data class AddCommonResult(val ok: Boolean, val message: String, val location: CommonLocation? = null)

/**
 * 位置规则（纯函数，移植自 `src/providers/course-locations.ts` 与 `src/utils/anti-detect.ts`）。
 *
 * 坐标优先级由签到引擎按顺序取：教师发布坐标 > 地址地理编码 > 课程预设 > 通配 `*` > 常用位置。
 */
object GeoRules {

    /** 通配预设：所有课都用它兜底 */
    const val WILDCARD_COURSE_ID = "*"

    const val MAX_COMMON_LOCATIONS = 50
    const val MAX_NAME_LENGTH = 32
    const val MAX_ADDRESS_LENGTH = 200

    const val DEFAULT_RADIUS_M = 10
    const val MIN_RADIUS_M = 5
    const val MAX_RADIUS_M = 30

    /**
     * 找某门课的预设位置。
     *
     * 按数组顺序取第一条匹配的精确条目：不限星期的直接用；限定星期的看今天是否在列表里。
     * 一条都没命中再回落通配 `*`。（与桌面端 `findConfigLocation` 的顺序语义一致）
     */
    fun findConfigLocation(
        locations: List<GeoLocation>,
        courseId: String,
        weekday: Int,
    ): GeoLocation? {
        val matches = locations.filter { it.courseId == courseId }
        for (loc in matches) {
            if (loc.onlyOnWeekdays.isEmpty()) return loc
            if (loc.onlyOnWeekdays.contains(weekday)) return loc
        }
        return locations.firstOrNull { it.courseId == WILDCARD_COURSE_ID }
    }

    /** 设置某门课的预设位置：替换该课原有的全部条目（含按星期分的），通配 `*` 不受影响 */
    fun upsertCourseLocation(
        locations: List<GeoLocation>,
        courseId: String,
        lat: Double,
        lon: Double,
        address: String,
    ): UpsertResult {
        if (!lat.isFinite() || lat < -90 || lat > 90) {
            return UpsertResult(locations, false, "纬度需在 -90 ~ 90 之间")
        }
        if (!lon.isFinite() || lon < -180 || lon > 180) {
            return UpsertResult(locations, false, "经度需在 -180 ~ 180 之间")
        }
        val base = locations.filter { it.courseId != courseId }
        return UpsertResult(
            base + GeoLocation(courseId, lat, lon, address.trim()),
            true,
            "预设位置已保存",
        )
    }

    /** 删除某门课的预设位置；不存在时 `removed = false` */
    fun deleteCourseLocation(locations: List<GeoLocation>, courseId: String): DeleteResult {
        val next = locations.filter { it.courseId != courseId }
        return DeleteResult(next, next.size != locations.size)
    }

    /**
     * 漂移半径（米）：教师坐标周围随机取点的范围，限制在 5~30 米、默认 10 米。
     * 半径过大直接判「不在可签到范围内」，还会触发多点试探（服务端日志里很显眼）。
     */
    fun clampLocationRadius(meters: Double): Int {
        val base = if (meters.isFinite() && meters > 0) meters.roundToInt() else DEFAULT_RADIUS_M
        return min(MAX_RADIUS_M, max(MIN_RADIUS_M, base))
    }

    /**
     * GPS 漂移：在目标坐标附近随机偏移，模拟手机定位误差。
     *
     * 指定 [radiusM] 时落在 1~radius 米内（位置签到用 10 米）；不指定时沿用默认 5~30 米。
     * 这只是让多人不撞点、坐标看起来像真实定位，**不等于绕过平台的虚拟定位检测**。
     */
    fun addGpsDrift(
        lat: Double,
        lon: Double,
        radiusM: Int = 0,
        random: Random = Random.Default,
    ): GeoPoint {
        val meters = if (radiusM > 0) {
            1.0 + random.nextDouble() * (radiusM - 1).coerceAtLeast(0)
        } else {
            MIN_RADIUS_M + random.nextDouble() * (MAX_RADIUS_M - MIN_RADIUS_M)
        }
        val angle = random.nextDouble() * 2 * PI
        val dLat = meters * cos(angle) / METERS_PER_DEGREE
        // 极点附近 cos 接近 0 会把经度差放大成无穷大，这里兜一个下限
        val cosLat = cos(lat * PI / 180).coerceAtLeast(1e-6)
        val dLon = meters * sin(angle) / (METERS_PER_DEGREE * cosLat)
        return GeoPoint(lat + dLat, lon + dLon)
    }

    private const val METERS_PER_DEGREE = 111320.0
}

/**
 * 位置存储：课程预设位置 + 常用位置，各落一个 JSON 文件（临时文件 + rename 原子写）。
 *
 * 原生端先用独立 JSON 存（不动 `config.yaml`，避免 YAML 1.1 把 `23:00` 读成 1380 的老坑）；
 * 阶段 3 迁移时把旧 `config.yaml` 的 `geo.locations` 一次性导入这里。
 */
class LocationStore(private val dir: File, private val log: (String) -> Unit = {}) {

    private val lock = Any()

    private val courseFile: File get() = File(dir, COURSE_FILE)
    private val commonFile: File get() = File(dir, COMMON_FILE)

    // —— 课程预设位置 ——

    fun listCourseLocations(): List<GeoLocation> = synchronized(lock) { readCourse() }

    fun saveCourseLocations(list: List<GeoLocation>): Boolean = synchronized(lock) {
        val arr = JSONArray()
        for (loc in list) {
            arr.put(
                JSONObject()
                    .put("courseId", loc.courseId)
                    .put("lat", loc.lat)
                    .put("lon", loc.lon)
                    .put("address", loc.address)
                    .put("onlyOnWeekdays", JSONArray(loc.onlyOnWeekdays)),
            )
        }
        writeAtomic(courseFile, arr.toString())
    }

    /** 读-改-写：给某门课设置预设位置（替换该课原有全部条目） */
    fun upsertCourseLocation(
        courseId: String,
        lat: Double,
        lon: Double,
        address: String,
    ): UpsertResult = synchronized(lock) {
        val result = GeoRules.upsertCourseLocation(readCourse(), courseId, lat, lon, address)
        if (result.ok && !saveCourseLocations(result.locations)) {
            return UpsertResult(result.locations, false, "保存失败：写盘出错")
        }
        result
    }

    fun deleteCourseLocation(courseId: String): DeleteResult = synchronized(lock) {
        val result = GeoRules.deleteCourseLocation(readCourse(), courseId)
        if (result.removed) saveCourseLocations(result.locations)
        result
    }

    /** 这门课的预设位置（含通配 `*` 兜底）；没有返回 null */
    fun findPreset(courseId: String, weekday: Int): GeoLocation? =
        synchronized(lock) { GeoRules.findConfigLocation(readCourse(), courseId, weekday) }

    // —— 常用位置 ——

    fun listCommonLocations(): List<CommonLocation> = synchronized(lock) { readCommon() }

    fun addCommonLocation(name: String, lat: Double, lon: Double, address: String): AddCommonResult =
        synchronized(lock) {
            val cleanName = name.trim()
            if (cleanName.isEmpty()) return AddCommonResult(false, "请填写位置名称")
            if (cleanName.length > GeoRules.MAX_NAME_LENGTH) {
                return AddCommonResult(false, "位置名称不能超过 ${GeoRules.MAX_NAME_LENGTH} 个字符")
            }
            if (!lat.isFinite() || lat < -90 || lat > 90) {
                return AddCommonResult(false, "纬度需在 -90 ~ 90 之间")
            }
            if (!lon.isFinite() || lon < -180 || lon > 180) {
                return AddCommonResult(false, "经度需在 -180 ~ 180 之间")
            }
            val cleanAddress = address.trim()
            if (cleanAddress.length > GeoRules.MAX_ADDRESS_LENGTH) {
                return AddCommonResult(false, "地址文字不能超过 ${GeoRules.MAX_ADDRESS_LENGTH} 个字符")
            }
            val list = readCommon()
            if (list.size >= GeoRules.MAX_COMMON_LOCATIONS) {
                return AddCommonResult(
                    false,
                    "常用位置最多保存 ${GeoRules.MAX_COMMON_LOCATIONS} 条，请先删除不用的",
                )
            }
            val location = CommonLocation(
                id = "${System.currentTimeMillis()}-${Random.nextInt(0, 1_000_000)}",
                name = cleanName,
                lat = lat,
                lon = lon,
                address = cleanAddress,
            )
            if (!writeCommon(list + location)) return AddCommonResult(false, "保存失败：写盘出错")
            AddCommonResult(true, "常用位置已保存", location)
        }

    fun deleteCommonLocation(id: String): Boolean = synchronized(lock) {
        val list = readCommon()
        val next = list.filter { it.id != id }
        if (next.size == list.size) return false
        writeCommon(next)
    }

    /**
     * 这门课有没有预设位置（精确匹配或通配 `*`）。
     *
     * ⚠️ v3.17.8 在桌面端漏判过通配预设（只配了 `*` 的用户被误判成「没有位置」而只提醒不签到），
     * 这里必须把通配算进去，并用单测锁死。
     *
     * 常用位置只是「选位置」的候选来源，**不再自动兜底**：没有预设就该提醒用户去选位置。
     */
    fun hasPreset(courseId: String, weekday: Int): Boolean = findPreset(courseId, weekday) != null

    // —— 读写 ——

    private fun readCourse(): List<GeoLocation> {
        val root = readArray(courseFile) ?: return emptyList()
        val out = mutableListOf<GeoLocation>()
        for (i in 0 until root.length()) {
            val o = root.optJSONObject(i) ?: continue
            val courseId = Json.text(o, "courseId")
            val lat = o.optDouble("lat", Double.NaN)
            val lon = o.optDouble("lon", Double.NaN)
            if (courseId.isEmpty() || !lat.isFinite() || !lon.isFinite()) continue
            val weekdays = o.optJSONArray("onlyOnWeekdays")
            val days = mutableListOf<Int>()
            if (weekdays != null) {
                for (j in 0 until weekdays.length()) days.add(weekdays.optInt(j, -1))
            }
            out.add(
                GeoLocation(
                    courseId = courseId,
                    lat = lat,
                    lon = lon,
                    address = Json.text(o, "address"),
                    onlyOnWeekdays = days.filter { it in 0..6 },
                ),
            )
        }
        return out
    }

    private fun readCommon(): List<CommonLocation> {
        val root = readArray(commonFile) ?: return emptyList()
        val out = mutableListOf<CommonLocation>()
        for (i in 0 until root.length()) {
            val o = root.optJSONObject(i) ?: continue
            val id = Json.text(o, "id")
            val name = Json.text(o, "name")
            val lat = o.optDouble("lat", Double.NaN)
            val lon = o.optDouble("lon", Double.NaN)
            if (id.isEmpty() || name.isEmpty() || !lat.isFinite() || !lon.isFinite()) continue
            if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue
            out.add(CommonLocation(id, name, lat, lon, Json.text(o, "address")))
        }
        return out
    }

    private fun writeCommon(list: List<CommonLocation>): Boolean {
        val arr = JSONArray()
        for (loc in list) {
            arr.put(
                JSONObject()
                    .put("id", loc.id)
                    .put("name", loc.name)
                    .put("lat", loc.lat)
                    .put("lon", loc.lon)
                    .put("address", loc.address),
            )
        }
        return writeAtomic(commonFile, arr.toString())
    }

    /** 读一个 JSON 数组文件；不存在 / 损坏返回 null（损坏只记日志，从空列表开始） */
    private fun readArray(file: File): JSONArray? {
        if (!file.exists()) return null
        val text = try {
            file.readText()
        } catch (e: Exception) {
            log("读位置数据失败：${e.javaClass.simpleName}")
            return null
        }
        if (text.isBlank()) return null
        return try {
            JSONArray(text)
        } catch (_: Exception) {
            log("位置数据文件损坏（${file.name}），已从空列表开始")
            null
        }
    }

    private fun writeAtomic(file: File, text: String): Boolean = try {
        if (!dir.exists()) dir.mkdirs()
        val tmp = File(dir, file.name + ".tmp")
        tmp.writeText(text)
        if (file.exists() && !file.delete()) {
            log("位置数据旧文件删不掉，本次不写")
            tmp.delete()
            false
        } else if (!tmp.renameTo(file)) {
            log("位置数据写入失败")
            tmp.delete()
            false
        } else {
            true
        }
    } catch (e: Exception) {
        log("位置数据写入异常：${e.javaClass.simpleName}")
        false
    }

    companion object {
        const val COURSE_FILE = "course-locations.json"
        const val COMMON_FILE = "common-locations.json"
    }
}
