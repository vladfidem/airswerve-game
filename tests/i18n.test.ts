import { describe, expect, it } from 'vitest';
import {
  COMIC_CALLOUTS,
  calloutText,
  getAvailableLocales,
  t,
  type ComicCalloutKey,
  type MessageKey,
} from '../src/i18n/messages';

describe('i18n message resources — AIRSWERVE', () => {
  it('provides non-empty copy for every key across uk and en locales', () => {
    const locales = getAvailableLocales();
    expect(locales).toEqual(['uk', 'en']);

    const requiredKeys: MessageKey[] = [
      'appTitle',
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
      'hudYou',
      'hudBot',
      'hudCyan',
      'hudFuchsia',
      'hudBallSpeed',
      'hudWaveReady',
      'ariaScoreboard',
      'ariaExit',
      'ariaWaveCharge',
      'victoryYou',
      'victoryBot',
      'victoryNamed',
    ];

    for (const locale of locales) {
      for (const key of requiredKeys) {
        expect(t(locale, key).trim().length).toBeGreaterThan(0);
      }
      expect(t(locale, 'appTitle')).toBe('AIRSWERVE');
    }
  });

  it('uses human, consistent Ukrainian and English copy for callouts and UI labels', () => {
    const calloutKeys = Object.keys(COMIC_CALLOUTS) as ComicCalloutKey[];
    for (const key of calloutKeys) {
      expect(calloutText('en', key).trim().length).toBeGreaterThan(0);
      expect(calloutText('uk', key).trim().length).toBeGreaterThan(0);
    }

    expect(calloutText('en', 'smash')).toBe('SMASH!');
    expect(calloutText('en', 'perfect')).toBe('CLEAN!');
    expect(calloutText('en', 'curve')).toBe('SWERVE!');
    expect(calloutText('en', 'clash')).toBe('BOOM!');
    expect(calloutText('en', 'overdrive')).toBe('ON FIRE!');

    expect(calloutText('uk', 'serve')).toBe('ПОДАЧА!');
    expect(calloutText('uk', 'smash')).toBe('СМЕШ!');
    expect(calloutText('uk', 'perfect')).toBe('ЧИСТО!');
    expect(calloutText('uk', 'wave')).toBe('ХВИЛЯ!');
    expect(calloutText('uk', 'curve')).toBe('КРУЧЕНИЙ!');
    expect(calloutText('uk', 'clash')).toBe('БУМ!');
    expect(calloutText('uk', 'overdrive')).toBe('НА МАКС!');
    expect(calloutText('uk', 'ace')).toBe('ЕЙС!');
    expect(calloutText('uk', 'goal')).toBe('ГОЛ!');
    expect(calloutText('uk', 'matchPoint')).toBe('МАТЧБОЛ!');

    expect(t('uk', 'padSmash')).toBe('СМЕШ');
    expect(t('uk', 'padWave')).toBe('ХВИЛЯ');
    expect(t('uk', 'padTitle')).toBe('ПУЛЬТ');
    expect(t('en', 'padTitle')).toBe('CONTROLLER');
    expect(t('en', 'padConnected')).toBe('CONNECTED');
    expect(t('uk', 'hudWaveReady')).toBe('ХВИЛЯ ГОТОВА');
    expect(t('uk', 'playLocal')).toBe('Удвох на 1 ПК');
    expect(t('uk', 'playBot')).toBe('Проти бота');
    expect(t('en', 'playBot')).toBe('Play vs Bot');
    expect(t('uk', 'aiChill')).toBe('Легкий');
    expect(t('uk', 'aiPro')).toBe('Середній');
    expect(t('uk', 'aiAcid')).toBe('Складний');
    expect(t('en', 'aiAcid')).toBe('Hard');
    expect(t('uk', 'lanQrScreenTab')).toBe('Екран');
    expect(t('uk', 'lanQrPadTab')).toBe('Геймпад');
    expect(t('en', 'lanQrScreenTab')).toBe('Screen');
    expect(t('en', 'lanQrPadTab')).toBe('Gamepad');
    expect(t('uk', 'statLongestRally')).toBe('НАЙДОВША СЕРІЯ');
    expect(t('en', 'statLongestRally')).toBe('LONGEST RALLY');
    expect(t('uk', 'themeUnlockRally8')).toBe('Серія з 8+ ударів');
    expect(t('uk', 'playQuickMatch')).toBe('Швидкий матч');
    expect(t('en', 'playQuickMatch')).toBe('Quick Match');
    expect(t('uk', 'mmWarmupBtn')).toBe('Розім’ятися з ботом');
    expect(t('en', 'mmWarmupBtn')).toBe('Warm up vs bot');
    expect(t('uk', 'mmFoundTitle')).toBe('СУПЕРНИКА ЗНАЙДЕНО!');
    expect(t('en', 'mmFoundTitle')).toBe('MATCH FOUND!');
    expect(t('uk', 'lbTitle')).toBe('ТАБЛИЦЯ ЛІДЕРІВ');
    expect(t('en', 'lbTitle')).toBe('LEADERBOARD');
    expect(t('uk', 'playLanHost')).toBe('Створити кімнату');
    expect(t('en', 'playLanHost')).toBe('Create Room');
    expect(t('uk', 'lanTransportWs')).toBe('Сервер');
    expect(t('en', 'lanTransportWs')).toBe('Relay');
    expect(t('uk', 'lanEnterCode')).toBe('Код із 4 символів');
    expect(t('uk', 'lanInvalidCode')).toBe('Потрібні 4 символи коду.');
    expect(t('uk', 'hudYou')).toBe('ТИ');
    expect(t('uk', 'hudBot')).toBe('БОТ');
    expect(t('en', 'hudYou')).toBe('YOU');
    expect(t('en', 'hudBot')).toBe('BOT');
    expect(t('uk', 'themeSpiderAcid')).toBe('Нічний комікс');
    expect(t('uk', 'themeCyberGold')).toBe('Латунь і вишня');
    expect(t('uk', 'themeToxicMatrix')).toBe('Старий монітор');
  });
});
