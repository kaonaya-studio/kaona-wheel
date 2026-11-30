import {
  isKaonaSoundMuted,
  playKaonaSound,
  setKaonaSoundMuted,
  setKaonaSoundVolume,
} from "./kaonaKit";

/**
 * Kaona Wheel Sound Feedback Facade (backed by Kaona Kit 1.0.0 `KaonaSons`).
 * Non-blocking: `KaonaSons.jouer()` never delays wheel actions or IPC dispatch.
 * Respects `localStorage['kaona:sons']` via `KaonaSons.couper()`.
 */
class WheelSoundEngine {
  private _enabled = true;
  private _volume = 0.8;

  public get enabled(): boolean {
    return this._enabled && !isKaonaSoundMuted();
  }

  public set enabled(val: boolean) {
    this._enabled = Boolean(val);
    setKaonaSoundMuted(!this._enabled);
  }

  public get volume(): number {
    return this._volume;
  }

  public set volume(val: number) {
    this._volume = Math.max(0, Math.min(1, Number.isFinite(val) ? val : 0.8));
    setKaonaSoundVolume(this._volume);
  }

  /** Syncs initial state honoring `localStorage['kaona:sons'] === 'off'` if already set. */
  public syncFromSettings(soundHaptics?: boolean, soundVolume?: number): void {
    const storedMuted = isKaonaSoundMuted();
    const effectiveEnabled = storedMuted ? false : soundHaptics !== false;
    this._enabled = effectiveEnabled;
    setKaonaSoundMuted(!effectiveEnabled);
    if (typeof soundVolume === "number" && Number.isFinite(soundVolume)) {
      this.volume = soundVolume;
    }
  }

  public sliceTick(_sliceIndex = 0, _ring: 1 | 2 = 1): void {
    if (!this.enabled) return;
    playKaonaSound("hover");
  }

  public pushPastBloom(): void {
    if (!this.enabled) return;
    playKaonaSound("hover");
  }

  public confirmFire(): void {
    if (!this.enabled) return;
    playKaonaSound("click");
  }

  public toggle(on: boolean): void {
    if (!this.enabled) return;
    playKaonaSound(on ? "toggle-on" : "toggle-off");
  }

  public error(): void {
    if (!this.enabled) return;
    playKaonaSound("error");
  }

  public timerChime(): void {
    if (!this.enabled) return;
    playKaonaSound("done");
  }
}

export const haptics = new WheelSoundEngine();
