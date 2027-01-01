/**
 * The scale of the host's fixed delays: poll intervals, retry backoffs, timeout
 * floors and restart delays.
 *
 * Production leaves it at 1. A test sets DSH_MEETING_TIME_SCALE to a fraction
 * (0.05 runs every schedule twenty times faster), so a retry ladder that takes
 * minutes finishes in seconds while every ratio between the delays is kept.
 * The value is read at each use rather than when the module loads, so a test
 * can set it before it starts a loop without reloading anything.
 */

/** @param {number} ms a delay in milliseconds at the production scale */
export function scaled(ms) {
  const asked = Number(process.env.DSH_MEETING_TIME_SCALE)
  const factor = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 1) : 1
  return Math.max(1, Math.round(ms * factor))
}
