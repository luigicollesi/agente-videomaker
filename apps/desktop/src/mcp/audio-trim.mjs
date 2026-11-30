/**
 * Explicit source-time trims are bounded by the media file, not by its slot
 * on the film timeline. Validate with the exact probed file duration rather
 * than a rounded library search label.
 */
export function validateAudioTrim(time, duration, source = 'audio') {
  if (!Array.isArray(time) || time.length !== 2 || time.some(n => !Number.isFinite(n)) ||
      time[0] < 0 || time[1] <= time[0]) {
    throw Error('Invalid audio source trim');
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    throw Error('Cannot verify audio duration for ' + source + '; omit the source trim or use a verified file');
  }
  // Keep the same one-millisecond tolerance as film-doc clipSpan for
  // frame/ms rounding, but never allow a rounded 0.1s label to add source audio.
  const epsilon = 0.001001;
  if (time[0] > duration + epsilon || time[1] > duration + epsilon) {
    const safeEnd = Math.floor(duration * 1000 + 1e-9) / 1000;
    throw Error(`${source}: source trim [${time.join(', ')}] exceeds actual audio duration ${duration} s. ` +
      `Use a source end at or before ${safeEnd} s, or omit time to play the entire file. ` +
      'Do not use a rounded library duration as a source trim.');
  }
  return { source, duration, time };
}
