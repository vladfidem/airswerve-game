import { describe, expect, it } from 'vitest';
import { COMIC_CALLOUTS, getAvailableLocales, t, type MessageKey } from '../src/i18n/messages';

describe('i18n message resources — CHROMA COURT', () => {
  it('provides non-empty copy for every key across uk and en locales', () => {
    const locales = getAvailableLocales();
    expect(locales).toEqual(['uk', 'en']);

    const sampleKeys: MessageKey[] = [
      'appTitle',
      'appSubtitle',
      'ruleMoveSmash',
      'ruleWave',
      'ruleWin',
      'aiChill',
      'aiPro',
      'aiAcid',
      'playBot',
      'playLocal',
      'playLanHost',
      'padSmash',
      'padWave',
      'hudCyan',
      'hudFuchsia',
      'hudBallSpeed',
      'hudWaveReady',
    ];

    for (const locale of locales) {
      for (const key of sampleKeys) {
        expect(t(locale, key).trim().length).toBeGreaterThan(0);
      }
      expect(t(locale, 'appTitle')).toBe('CHROMA COURT');
    }
  });

  it('keeps iconic Spider-Verse Gravity Tennis comic callouts crisp and uppercase', () => {
    expect(COMIC_CALLOUTS.serve).toBe('SERVE!');
    expect(COMIC_CALLOUTS.smash).toBe('SMASH!');
    expect(COMIC_CALLOUTS.perfect).toBe('PERFECT!');
    expect(COMIC_CALLOUTS.wave).toBe('WAVE!');
    expect(COMIC_CALLOUTS.clash).toBe('CLASH!');
    expect(COMIC_CALLOUTS.overdrive).toBe('OVERDRIVE!');
    expect(COMIC_CALLOUTS.goal).toBe('GOAL!');
  });
});
