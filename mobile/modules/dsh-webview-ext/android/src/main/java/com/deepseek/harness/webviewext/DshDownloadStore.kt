package com.deepseek.harness.webviewext

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import java.io.File
import java.io.IOException
import java.io.InputStream

/**
 * Where a download the module fetched itself is written.
 *
 * API 29+ publishes through MediaStore's Downloads collection and needs no
 * permission. Below 29 the public Downloads directory needs
 * `WRITE_EXTERNAL_STORAGE`; a grant the user refused is not a failed download -
 * the file lands in the app-specific external Downloads directory, which costs
 * visibility in the Downloads app but keeps the page's download working.
 */
internal object DshDownloadStore {
  /**
   * Stream [input] into the user-visible Downloads location and return a
   * human-readable destination for the event payload.
   */
  fun save(
    context: Context,
    fileName: String,
    mimeType: String?,
    publicStorage: Boolean,
    input: InputStream,
  ): String = when {
    publicStorage && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ->
      saveToMediaStore(context, fileName, mimeType, input)
    publicStorage -> saveToPublicDirectory(fileName, input)
    else -> saveToAppDirectory(context, fileName, input)
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  private fun saveToMediaStore(
    context: Context,
    fileName: String,
    mimeType: String?,
    input: InputStream,
  ): String {
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
      put(MediaStore.MediaColumns.MIME_TYPE, mimeType?.takeIf { it.isNotBlank() } ?: FALLBACK_MIME)
      put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
      ?: throw IOException("MediaStore refused the download entry")
    try {
      val output = resolver.openOutputStream(uri)
        ?: throw IOException("MediaStore returned no output stream")
      output.use { target -> input.use { source -> source.copyTo(target) } }
    } catch (error: Exception) {
      resolver.delete(uri, null, null)
      throw error
    }
    values.clear()
    values.put(MediaStore.MediaColumns.IS_PENDING, 0)
    resolver.update(uri, values, null, null)
    return "${Environment.DIRECTORY_DOWNLOADS}/$fileName"
  }

  @Suppress("DEPRECATION")
  private fun saveToPublicDirectory(fileName: String, input: InputStream): String {
    val directory = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
    saveToFile(directory, fileName, input)
    return "${Environment.DIRECTORY_DOWNLOADS}/$fileName"
  }

  private fun saveToAppDirectory(context: Context, fileName: String, input: InputStream): String {
    val directory = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
    return saveToFile(directory, fileName, input).absolutePath
  }

  private fun saveToFile(directory: File, fileName: String, input: InputStream): File {
    if (!directory.exists() && !directory.mkdirs()) {
      throw IOException("could not create ${directory.absolutePath}")
    }
    val target = File(directory, fileName)
    input.use { source -> target.outputStream().use { output -> source.copyTo(output) } }
    return target
  }

  private const val FALLBACK_MIME = "application/octet-stream"
}
