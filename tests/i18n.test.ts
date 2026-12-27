import { describe, expect, it } from 'vitest';
import {
  COMIC_CALLOUTS,
  calloutText,
  getAvailableLocales,
  t,
  type ComicCalloutKey,
  type MessageKey,
} from '../src/i18n/messages';

describe('i18n message resources — CHROMA COURT', () => {
  it('provides non-empty copy for every key across uk and en locales', () => {
    const locales = getAvailableLocales();
    expect(locales).toEqual(['uk', 'en']);

    const requiredKeys: MessageKey[] = [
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
      'playLanJoin',
      'playQuickMatch',
      'mmTitle',
      'mmSearching',
      'mmWarmupBtn',
      'mmCancelBtn',
      'mmWarmupPill',
      'mmFoundTitle',
      'mmAcceptBtn',
      'mmDeclineBtn',
      'lbBtn',
      'lbTitle',
      'lbColRank',
      'lbColPlayer',
      'lbColElo',
      'lbColWL',
      'lbColBest',
      'lbEmpty',
      'lbOffline',
      'profileEditName',
      'profileSaveName',
      'howToPlayBtn',
      'howToPlayTitle',
      'controlsMouseTip',
      'controlsTouchTip',
      'settingsBtn',
      'settingsTitle',
      'languageLabel',
      'soundLabel',
      'closeBtn',
      'lanQrScreenTab',
      'lanQrPadTab',
      'lanScanScreenHint',
      'themesBtn',
      'themesTitle',
      'statPerfects',
      'statLongestRally',
      'rematchWaiting',
      'rematchRivalReady',
      'padSmash',
      'padWave',
      'hudCyan',
      'hudFuchsia',
      'hudBallSpeed',
      'hudWaveReady',
    ];

    for (const locale of locales) {
      for (const key of requiredKeys) {
        expect(t(locale, key).trim().length).toBeGreaterThan(0);
      }
      expect(t(locale, 'appTitle')).toBe('CHROMA COURT');
    }
  });

  it('localizes comic callouts and primary action buttons cleanly into Ukrainian', () => {
    const calloutKeys = Object.keys(COMIC_CALLOUTS) as ComicCalloutKey[];
    for (const key of calloutKeys) {
      expect(calloutText('en', key).trim().length).toBeGreaterThan(0);
      expect(calloutText('uk', key).trim().length).toBeGreaterThan(0);
    }

    expect(calloutText('en', 'smash')).toBe('SMASH!');
    expect(calloutText('uk', 'serve')).toBe('ПОДАЧА!');
    expect(calloutText('uk', 'smash')).toBe('СМЕШ!');
    expect(calloutText('uk', 'perfect')).toBe('ІДЕАЛ!');
    expect(calloutText('uk', 'wave')).toBe('ХВИЛЯ!');
    expect(calloutText('uk', 'curve')).toBe('ВИГИН!');
    expect(calloutText('uk', 'clash')).toBe('РЕЗОНАНС!');
    expect(calloutText('uk', 'overdrive')).toBe('ФОРСАЖ!');
    expect(calloutText('uk', 'ace')).toBe('ЕЙС!');
    expect(calloutText('uk', 'goal')).toBe('ГОЛ!');
    expect(calloutText('uk', 'matchPoint')).toBe('МАТЧБОЛ!');

    expect(t('uk', 'padSmash')).toBe('СМЕШ');
    expect(t('uk', 'padWave')).toBe('ХВИЛЯ');
    expect(t('uk', 'hudWaveReady')).toBe('ХВИЛЯ ГОТОВА');
    expect(t('uk', 'playLocal')).toBe('Удвох на 1 ПК');
    expect(t('uk', 'aiAcid')).toBe('Майстер');
    expect(t('en', 'aiAcid')).toBe('Master');
    expect(t('uk', 'lanQrScreenTab')).toBe('Екран');
    expect(t('uk', 'lanQrPadTab')).toBe('Геймпад');
    expect(t('en', 'lanQrScreenTab')).toBe('Screen');
    expect(t('en', 'lanQrPadTab')).toBe('Gamepad');
    expect(t('uk', 'statLongestRally')).toBe('СЕРІЯ УДАРІВ');
    expect(t('en', 'statLongestRally')).toBe('HIT STREAK');
    expect(t('uk', 'themeUnlockRally8')).toBe('Серія з 8+ відбивань');
    expect(t('uk', 'playQuickMatch')).toBe('Швидкий матч');
    expect(t('en', 'playQuickMatch')).toBe('Quick Match');
    expect(t('uk', 'mmWarmupBtn')).toBe('Розім’ятися проти AI');
    expect(t('en', 'mmWarmupBtn')).toBe('Warm up vs AI');
    expect(t('uk', 'mmFoundTitle')).toBe('СУПЕРНИКА ЗНАЙДЕНО!');
    expect(t('en', 'mmFoundTitle')).toBe('MATCH FOUND!');
    expect(t('uk', 'lbTitle')).toBe('ТАБЛИЦЯ ЛІДЕРІВ');
    expect(t('en', 'lbTitle')).toBe('LEADERBOARD');
    expect(t('uk', 'playLanHost')).toBe('Онлайн-кімната');
    expect(t('en', 'playLanHost')).toBe('Online Room');
    expect(t('uk', 'lanTransportWs')).toBe('WS-ретранслятор');
  });
});
