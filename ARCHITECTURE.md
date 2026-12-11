# CHROMA TETHER — Architecture

## Module Seams

Each module exposes a narrow, testable interface with implementation complexity hidden behind it:

- `src/i18n/messages.ts` — Centralized bilingual (`uk` / `en`) copy catalog and comic callout strings.
- `src/game/types.ts` — Shared immutable snapshot, input, and event types across physics, simulation, rendering, audio, and networking.
- `src/game/physics/RapierWorld.ts` — Deterministic Rapier2D (WASM) physics wrapper handling arena bounds, dynamic bodies, Hookean elastic tether forces, impulses, and line-segment sweep tests.
- `src/game/engine/GameSimulation.ts` — Fixed-timestep (`120 Hz`) game engine implementing Co-op Arena (waves, shielded brutes, chasms, multi-phase Prism Warden boss) and Versus 1v1 Kinetic Pinball (unstable orb, tether loop whip, overdrive escalation).
- `src/game/engine/BotController.ts` — Autonomous P2 partner (Co-op) and rival (Versus) AI operating purely through the standard `PlayerInput` seam.
- `src/render/ChromaRenderer.ts` — Three.js WebGPU (`three/webgpu` + `three/tsl` with automatic WebGL2 fallback) 2.5D renderer with deformable gravity-wave arena grid, halftone shader, chromatic aberration, 40 ms hit-stop, comic callouts, and GPU instanced particles.
- `src/audio/SynthwaveAudio.ts` — Procedural Web Audio API 124 BPM synthwave sequencer and harmonic SFX engine synchronized to tether tension and kinetic impacts.
- `src/net/SignalingProtocol.ts` & `server/index.ts` — Bun HTTP + WebSocket LAN signaling server with local Wi-Fi IP discovery, short room codes, WebRTC SDP/ICE relay, and WebSocket relay fallback.
- `src/net/LanTransport.ts` — Client WebRTC `RTCDataChannel` P2P transport with automatic WebSocket relay fallback and RTT telemetry.
- `src/ui/` — Neo-Brutalist HUD, Lobby + QR join overlay, and Mobile Tactile Gamepad (virtual stick + gyroscope tilt + haptics).
