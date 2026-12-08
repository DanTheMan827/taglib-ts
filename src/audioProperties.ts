/** @packageDocumentation Abstract AudioProperties base class shared by all format-specific audio-properties implementations. */

import { ReadStyle } from "./toolkit/types.js";

/** Maximum value reported by native signed audio-property fields. */
export const MAX_AUDIO_PROPERTY = 0x7fffffff;

/** Whether a nonnegative audio property can be converted using native rounding. */
export function fitsAudioProperty(value: number, max = MAX_AUDIO_PROPERTY): boolean {
  return value >= 0 && value + 0.5 <= max;
}

/** Native audio properties use zero for unsupported or unrepresentable values. */
export function roundAudioProperty(value: number, max = MAX_AUDIO_PROPERTY): number {
  return fitsAudioProperty(value, max) ? Math.trunc(value + 0.5) : 0;
}

/**
 * Abstract base class providing common audio properties such as length,
 * bitrate, sample rate, and channel count.
 */
export abstract class AudioProperties {
  /** The read style used when parsing the audio stream. */
  protected _readStyle: ReadStyle;

  /**
   * @param readStyle Controls the trade-off between parsing accuracy and
   *                  performance. Defaults to {@link ReadStyle.Average}.
   */
  constructor(readStyle: ReadStyle = ReadStyle.Average) {
    this._readStyle = readStyle;
  }

  /** Duration rounded to the nearest second. */
  get lengthInSeconds(): number {
    return Math.trunc(this.lengthInMilliseconds / 1000);
  }

  /** Exact duration in milliseconds. */
  abstract get lengthInMilliseconds(): number;

  /**
   * Average bitrate of the audio stream in kb/s.
   * Returns `0` if the value is not available.
   */
  get bitrate(): number {
    return 0;
  }

  /**
   * Sample rate of the audio stream in Hz.
   * Returns `0` if the value is not available.
   */
  get sampleRate(): number {
    return 0;
  }

  /** Number of audio channels (e.g. `1` for mono, `2` for stereo). */
  abstract get channels(): number;
}
