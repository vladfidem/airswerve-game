import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './worker/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'airswerve',
    compatibilityDate: '2026-12-27',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*', '/ws', '/ws/*'],
    },
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.1,
      },
    },
    env: {
      DB: bindings.d1({
        name: 'airswerve-db',
      }),
      ROOM_DO: bindings.durableObject({
        worker: 'airswerve',
        exportName: 'RoomDO',
      }),
      MATCHMAKER_DO: bindings.durableObject({
        worker: 'airswerve',
        exportName: 'MatchmakerDO',
      }),
    },
    exports: {
      RoomDO: exports.durableObject({ storage: 'sqlite' }),
      MatchmakerDO: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
