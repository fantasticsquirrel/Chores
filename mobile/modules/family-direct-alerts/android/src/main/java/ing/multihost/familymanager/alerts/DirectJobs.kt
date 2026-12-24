package ing.multihost.familymanager.alerts

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Build
import java.util.concurrent.Executors

internal object DirectJobs {
  private const val PERIODIC_JOB_ID = 0x46444101
  private const val WAKE_JOB_ID = 0x46444102
  private const val PERIOD_MS = 15L * 60L * 1000L

  fun schedulePeriodic(context: Context): Boolean {
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return false
    try {
      // Scheduling an existing periodic job replaces it and resets its cadence. Keep the
      // active registration, including while JobScheduler is running that job.
      if (scheduler.getPendingJob(PERIODIC_JOB_ID) != null) return true
    } catch (_: RuntimeException) {
      return false
    }
    val info = JobInfo.Builder(PERIODIC_JOB_ID, ComponentName(context, DirectJobService::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setPersisted(true)
      .setPeriodic(PERIOD_MS)
      .build()
    return try {
      scheduler.schedule(info) == JobScheduler.RESULT_SUCCESS
    } catch (_: RuntimeException) {
      false
    }
  }

  fun request(context: Context) {
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
    fun builder() = JobInfo.Builder(WAKE_JOB_ID, ComponentName(context, DirectJobService::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
    val expedited = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder().setExpedited(true).build() else builder().build()
    try {
      val result = scheduler.schedule(expedited)
      if (result == JobScheduler.RESULT_FAILURE && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        scheduler.schedule(builder().setMinimumLatency(1_000).build())
      }
    } catch (_: RuntimeException) {
      // The next periodic tick/manual sync remains available; wakes are only a bounded hint.
    }
  }

  fun cancelAll(context: Context) {
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
    try {
      scheduler.cancel(PERIODIC_JOB_ID)
      scheduler.cancel(WAKE_JOB_ID)
    } catch (_: RuntimeException) {
      // State and notifications are already invalidated even if the OS scheduler is unavailable.
    }
  }
}

/** Public integration seam for an optional authenticated wake receiver. Carries no payload. */
object DirectWake {
  @JvmStatic
  fun request(context: Context) {
    val applicationContext = context.applicationContext
    if (DirectCoordinator.get(applicationContext).hasConsent()) DirectJobs.request(applicationContext)
  }
}

class DirectJobService : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    executor.execute {
      val retry = DirectCoordinator.get(applicationContext).backgroundSync()
      jobFinished(params, retry)
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean = true

  companion object {
    private val executor = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "family-direct-alerts-job").apply { isDaemon = true }
    }
  }
}
