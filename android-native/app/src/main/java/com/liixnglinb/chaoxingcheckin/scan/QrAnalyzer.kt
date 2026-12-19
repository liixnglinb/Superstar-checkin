package com.liixnglinb.chaoxingcheckin.scan

import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer

/**
 * 相机帧二维码识别（CameraX 取帧 + ZXing 解码，不依赖 GMS）。
 *
 * 只取 Y 平面（灰度）解码；竖屏时画面常被旋转 90°，原图解不出就再试一次旋转。
 * 每 [THROTTLE_MS] 最多解一帧，避免每帧都占满 CPU。
 */
class QrAnalyzer(private val onText: (String) -> Unit) : ImageAnalysis.Analyzer {

    private val reader = MultiFormatReader().apply {
        setHints(
            mapOf(
                DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                DecodeHintType.TRY_HARDER to true,
            ),
        )
    }

    private var lastAt = 0L

    override fun analyze(image: ImageProxy) {
        try {
            val now = System.currentTimeMillis()
            if (now - lastAt < THROTTLE_MS) return
            lastAt = now

            val width = image.width
            val height = image.height
            if (width <= 0 || height <= 0) return
            val text = decode(yPlane(image, width, height), width, height)
            if (!text.isNullOrEmpty()) onText(text)
        } catch (_: Exception) {
            /* 单帧解码失败不致命，下一帧继续 */
        } finally {
            reader.reset()
            image.close()
        }
    }

    private fun decode(y: ByteArray, width: Int, height: Int): String? {
        val source = PlanarYUVLuminanceSource(y, width, height, 0, 0, width, height, false)
        decodeSource(source)?.let { return it }
        return decodeSource(source.rotateCounterClockwise())
    }

    private fun decodeSource(source: LuminanceSource): String? = try {
        reader.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
    } catch (_: Exception) {
        null
    }

    /** 取 Y 平面；行跨距与宽度不一致时逐行拷贝 */
    private fun yPlane(image: ImageProxy, width: Int, height: Int): ByteArray {
        val plane = image.planes[0]
        val buffer = plane.buffer
        val rowStride = plane.rowStride
        val out = ByteArray(width * height)
        buffer.rewind()
        if (rowStride == width) {
            buffer.get(out, 0, width * height)
            return out
        }
        val row = ByteArray(rowStride)
        var offset = 0
        for (y in 0 until height) {
            buffer.get(row, 0, rowStride)
            System.arraycopy(row, 0, out, offset, width)
            offset += width
        }
        return out
    }

    companion object {
        private const val THROTTLE_MS = 150L
    }
}
