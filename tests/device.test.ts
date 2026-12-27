import { describe, expect, it } from 'vitest';
import { classifyDeviceProfile } from '../src/input/deviceProfile';

describe('classifyDeviceProfile', () => {
  it('classifies mobile portrait phones as touch', () => {
    expect(
      classifyDeviceProfile({
        coarsePointer: true,
        finePointer: false,
        maxTouchPoints: 5,
        width: 390,
      }),
    ).toBe('touch');
  });

  it('classifies standard desktop/laptop pointers as desktop', () => {
    expect(
      classifyDeviceProfile({
        coarsePointer: false,
        finePointer: true,
        maxTouchPoints: 0,
        width: 1280,
      }),
    ).toBe('desktop');
  });

  it('keeps wide touch laptops as desktop while treating narrow touch viewports as touch', () => {
    expect(
      classifyDeviceProfile({
        coarsePointer: false,
        finePointer: true,
        maxTouchPoints: 10,
        width: 1440,
      }),
    ).toBe('desktop');

    expect(
      classifyDeviceProfile({
        coarsePointer: false,
        finePointer: true,
        maxTouchPoints: 5,
        width: 480,
      }),
    ).toBe('touch');
  });
});
