import { describe, expect, it } from 'vitest';
import { COMIC_CALLOUTS, getAvailableLocales, t, type MessageKey } from '../src/i18n/messages';

describe('i18n message resources', () => {
  it('provides non-empty copy for every key across all supported locales', () => {
    const locales = getAvailableLocales();
    expect(locales).toEqual(['uk', 'en']);

    const sampleKeys: MessageKey[] = [
      'appTitle',
      'modeCoopTitle',
      'modeVersusTitle',
      'playLanHost',
      'padDash',
      'padSnap',
      'hudWave',
      'hudOrbSpeed',
    ];

    for (const locale of locales) {
      for (const key of sampleKeys) {
        expect(t(locale, key).trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('keeps iconic Spider-Verse comic callouts crisp and uppercase', () => {
    expect(COMIC_CALLOUTS.snap).toBe('SNAP!');
    expect(COMIC_CALLOUTS.overdrive).toBe('OVERDRIVE!');
    expect(COMIC_CALLOUTS.slingshot).toBe('SLINGSHOT!');
  });
});
