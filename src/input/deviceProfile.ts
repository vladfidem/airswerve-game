export type DeviceProfile = 'touch' | 'desktop';

export interface DeviceSignals {
  coarsePointer: boolean;
  finePointer: boolean;
  maxTouchPoints: number;
  width: number;
}

/**
 * Classifies whether the current player is primarily on a touch/mobile device
 * or a desktop/laptop device so control hints stay relevant and uncluttered.
 */
export function classifyDeviceProfile(signals: DeviceSignals): DeviceProfile {
  if (signals.coarsePointer && !signals.finePointer) {
    return 'touch';
  }
  if (signals.maxTouchPoints > 0 && signals.width <= 900) {
    return 'touch';
  }
  return 'desktop';
}

export function detectDeviceProfile(): DeviceProfile {
  if (typeof window === 'undefined') {
    return 'desktop';
  }

  const mm = typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null;
  const coarsePointer = Boolean(mm?.('(pointer: coarse)').matches);
  const finePointer = Boolean(mm?.('(pointer: fine)').matches);
  const maxTouchPoints = typeof navigator !== 'undefined' ? (navigator.maxTouchPoints ?? 0) : 0;
  const width = window.innerWidth || 1280;

  return classifyDeviceProfile({ coarsePointer, finePointer, maxTouchPoints, width });
}
