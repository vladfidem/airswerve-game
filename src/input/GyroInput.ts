import { clamp } from '../game/physics/GravityField';

/**
 * Converts mobile device gyroscope tilt (DeviceOrientationEvent beta/gamma)
 * into a smooth normalized 2D movement vector with zero-calibration and deadzone.
 */
export class GyroInput {
  private enabled = false;
  private supported = typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  private baseBeta: number | null = null;
  private baseGamma: number | null = null;
  private vecX = 0;
  private vecY = 0;

  private readonly onOrientation = (ev: DeviceOrientationEvent) => {
    if (!this.enabled || ev.beta === null || ev.gamma === null) return;

    if (this.baseBeta === null || this.baseGamma === null) {
      this.baseBeta = ev.beta;
      this.baseGamma = ev.gamma;
    }

    const isLandscape = window.innerWidth > window.innerHeight;
    const dBeta = ev.beta - this.baseBeta;
    const dGamma = ev.gamma - this.baseGamma;

    const rawX = isLandscape ? dBeta : dGamma;
    const rawY = isLandscape ? -dGamma : -dBeta;

    const sensitivity = 26; // degrees for full deflection
    const nx = clamp(rawX / sensitivity, -1, 1);
    const ny = clamp(rawY / sensitivity, -1, 1);

    this.vecX = Math.abs(nx) < 0.08 ? 0 : nx;
    this.vecY = Math.abs(ny) < 0.08 ? 0 : ny;
  };

  isSupported(): boolean {
    return this.supported;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async enable(): Promise<boolean> {
    if (!this.supported) return false;
    const devOri = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOri.requestPermission === 'function') {
      try {
        const res = await devOri.requestPermission();
        if (res !== 'granted') return false;
      } catch {
        return false;
      }
    }
    this.baseBeta = null;
    this.baseGamma = null;
    this.enabled = true;
    window.addEventListener('deviceorientation', this.onOrientation);
    return true;
  }

  disable(): void {
    this.enabled = false;
    this.vecX = 0;
    this.vecY = 0;
    window.removeEventListener('deviceorientation', this.onOrientation);
  }

  getVector(): { x: number; y: number } {
    return { x: this.vecX, y: this.vecY };
  }

  dispose(): void {
    this.disable();
  }
}
