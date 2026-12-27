# CHROMA COURT — Gravity Tennis (`v2.1.1`)

Hyper-juicy 1v1 **Spider-Verse × Acid Pop** gravity tennis (Solo vs AI / Local 2P / LAN WebRTC + QR Phone Gamepad) where **expanding gravity waves and court craters visibly warp the 3D arena floor and physically curve the ball in real time**.

## Highlights

- **3-Second Readability (`MOVE + SMASH` · `WAVE bends court` · `First to 5`)**: Split court (Cyan Left vs. Fuchsia Right) with a laser Center Net, auto-bounce paddle safety, glowing Acid Lime **Strike Ring** around each player when the ball enters smash range, and a real-time holographic **Curved Trajectory Ribbon** ahead of the ball.
- **Unified `GravityField` Physics & Visuals**: Every `WAVE` (`Shift` / `E` / `/`) and `SMASH` crater deforms the `68×42` court grid along Z and directly accelerates the ball at `120 Hz` (*What You See Is What Moves the Ball*). Opposing waves colliding near the ball trigger a resonant **`CLASH!`**.
- **Smart 3-Difficulty AI Rival**: Switch between **Chill**, **Pro**, and **Master** (`Лайт` / `Про` / `Майстер`) in Solo vs AI — plus a live AI-vs-AI Gravity Tennis attract rally running behind the lobby.
- **PWA Standalone Support**: Install CHROMA COURT directly to your phone's home screen (`manifest.webmanifest` + high-res icons) for full-screen distraction-free play.
- **Instant LAN Multiplayer (WebRTC P2P + Bun WebSockets)**: Host a LAN room to get a 4-character room code, local Wi-Fi link, and **SVG QR code**. Join in 1 second from a second laptop or from your phone as a **Tactile + Gyroscope Gravity Pad** whose giant `SMASH` button pulses Acid Lime and vibrates when the ball enters your Strike Ring.
- **WebGPU + TSL Visuals**: Three.js `three/webgpu` + `three/tsl` (with automatic WebGL2 fallback and device-loss recovery), Spider-Verse halftone & radial chromatic aberration post-processing, 40 ms hit-stop, comic callouts (`SERVE!`, `SMASH!`, `PERFECT!`, `WAVE!`, `CLASH!`, `OVERDRIVE!`, `GOAL!`), and 3,600 GPU instanced particles.
- **Deterministic Physics & Procedural Audio**: Rapier2D (WASM) `120 Hz` court simulation + Web Audio API 124 BPM synthwave engine with harmonic impacts and deep sub-bass gravity wave drops.
- **Bilingual UA / EN Interface**: Instant `UA / EN` switcher, keyboard hotseat, and automatic USB/Bluetooth gamepad support (`A` = SMASH, `B` = WAVE).

## Quick Start

```bash
bun install
bun run dev
```

- Open `http://localhost:5173` (or your local Wi-Fi URL printed by the dev server).
- To play across devices on the same Wi-Fi, click **Host LAN + QR** and scan the QR code on a phone or open the room link on a second laptop.

### Single-Port Production Build (`:3000`)

```bash
bun run build
bun run start
```

## Verification

```bash
bun run test
bun run typecheck
bun run build
```

## Controls (Desktop & Mobile)

- **Mouse (Solo & LAN)**: Move cursor to steer · `Left Click` — `SMASH` / Dive Dash · `Right Click` — `WAVE`
- **Mobile Portrait Court**: Automatically rotates vertically so you are always at the bottom (even against a horizontal Desktop host over LAN!). Drag anywhere on the court to move, tap bottom `SMASH` / `WAVE` buttons.
- **Player 1 (Cyan)**: `W A S D` — Move, `Space` — `SMASH` (in lime ring) / Dive Dash (outside), `Left Shift` / `E` — `WAVE`
- **Player 2 (Fuchsia, Local 2P)**: `Arrows` — Move, `Enter` — `SMASH` / Dive Dash, `/` or `Right Shift` — `WAVE`
- **Solo vs AI**: Both `WASD` and `Arrows` work for Player 1
- **USB / Bluetooth Gamepad**: Left Stick — Move, `A` / `RB` — `SMASH`, `B` / `LB` — `WAVE`
- **Pause / Settings / Language / Sound / How to Play**: `Esc` or `❚❚` button
