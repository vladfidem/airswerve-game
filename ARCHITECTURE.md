# CHROMA COURT (Gravity Tennis v2.0) — Architecture

## Module Seams

Each module exposes a narrow, testable interface with implementation complexity hidden behind it:

- `src/i18n/messages.ts` — Centralized bilingual (`uk` / `en`) copy catalog and Gravity Tennis comic callouts (`SERVE!`, `SMASH!`, `PERFECT!`, `WAVE!`, `CURVE!`, `CLASH!`, `OVERDRIVE!`, `ACE!`, `GOAL!`, `MATCH POINT!`).
- `src/game/types.ts` — Shared immutable snapshot, `PlayerInput` (`{ moveX, moveY, smash, wave }`), `AiDifficulty` (`'chill' | 'pro' | 'acid'`), `GravityWaveState`, `GravityWellState`, `BallState`, `PlayerState`, and `GameEvent` contracts across physics, simulation, rendering, audio, and networking.
- `src/game/physics/GravityField.ts` — Deterministic gravity wave & crater field exposing `sampleGravityField(x, y, waves, wells)` (`{ heightZ, forceX, forceY, energy }`), opposing-wave `CLASH!` detection, and forward-integrated curved trajectory prediction. Used identically by simulation physics and the 3D court renderer.
- `src/game/physics/RapierWorld.ts` — Deterministic Rapier2D (WASM) physics wrapper handling split-court half-bounds (clamping players to their own side of the center net at `x = 0`), high-restitution top/bottom bank walls, open left/right goal baselines, dive-dash impulses, and CCD ball dynamics.
- `src/game/engine/GameSimulation.ts` — Fixed-timestep (`120 Hz`) Gravity Tennis engine orchestrating the live AI-vs-AI attract rally, `0.85s` serve countdown, auto-bounce paddle safety, directional `SMASH` / `PERFECT!` hits with 40 ms hit-stop and crater spawning, `WAVE` emission, real-time gravitational ball bending, and First-to-5 scoring.
- `src/game/engine/BotController.ts` — 3-difficulty (`chill` / `pro` / `acid`) AI rival operating strictly through the standard `PlayerInput` seam.
- `src/render/ChromaRenderer.ts`, `src/render/JuiceState.ts`, `src/render/ComicCalloutLayer.ts` — Three.js WebGPU (`three/webgpu` + `three/tsl` with automatic WebGL2 fallback and device-loss recovery) 2.5D renderer with a `68×42` `GravityField`-deformed court grid, laser center net, ground Strike Rings + Wave cooldown arcs, holographic curved trajectory ribbon, 3D serve arrow, halftone + radial chromatic aberration post-processing, and 3,600 GPU instanced particles.
- `src/audio/SynthwaveAudio.ts` & `src/audio/musicScale.ts` — Procedural Web Audio API 124 BPM synthwave sequencer and harmonic SFX engine synchronized to `ball.speedMultiplier`, `rallyCount`, and Gravity Tennis events (`serve`, `bounce`, `smash`, `perfect`, `wave`, `clash`, `goal`, `victory`).
- `src/net/SignalingProtocol.ts`, `src/net/LanTransport.ts`, & `server/index.ts` — Bun HTTP + WebSocket LAN signaling server with local Wi-Fi IP discovery, 4-char room codes, WebRTC `RTCDataChannel` P2P transport (with WS relay fallback), RTT telemetry, and live `pad-hud` feedback (`ballInZone`, `waveReady`, `scoreText`, `hitPulse`).
- `src/input/LocalInputManager.ts` & `src/input/GyroInput.ts` — Unified keyboard, HTML5 Gamepad API, and mobile gyroscope input adapters.
- `src/ui/AppController.ts` & `src/ui/PhoneGamepadView.ts` — Spider-Verse × Acid Pop Neo-Brutalist Hero Lobby, broadcast-style Scoreboard HUD, LAN QR host/join views, and Mobile Tactile Gravity Pad (`SMASH` strike-zone pulse + `WAVE` cooldown bar + user-gesture-gated haptics).
