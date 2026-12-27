<div align="center">

<img src="public/icons/icon.svg" alt="CHROMA COURT icon" width="96" height="96" />

# CHROMA COURT

**Spider-Verse × Acid Pop 1v1 Gravity Tennis**

Real-time WebGPU court deformation, deterministic Rapier2D physics, WebRTC P2P multiplayer across desktop & mobile, and a procedural 124 BPM Web Audio synthwave engine.

![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Three.js WebGPU](https://img.shields.io/badge/Three.js-WebGPU_%2B_TSL-00F0FF?style=for-the-badge&logo=threedotjs&logoColor=black)
![Rapier2D WASM](https://img.shields.io/badge/Rapier2D-WASM_120Hz-FF1E8E?style=for-the-badge)
![WebRTC P2P](https://img.shields.io/badge/WebRTC-P2P_DataChannel-C8FF00?style=for-the-badge)
![Bun](https://img.shields.io/badge/Bun-Signaling-050308?style=for-the-badge&logo=bun&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-43%2F43_Passing-18FF92?style=for-the-badge&logo=vitest&logoColor=black)
![PWA](https://img.shields.io/badge/PWA-Standalone-B56BFF?style=for-the-badge)

</div>

---

## Showcase

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/media/desktop-lobby.png" alt="Desktop lobby over live AI-vs-AI gravity rally" />
      <br /><sub><b>Live AI-vs-AI Lobby</b> — WebGPU court &amp; Neo-Brutalist UI</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/media/desktop-match.png" alt="Desktop match showing wave resonance and comic callouts" />
      <br /><sub><b>Wave Resonance &amp; Callouts</b> — 40 ms hit-stop &amp; real-time curve</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/media/mobile-vertical.png" alt="Mobile vertical portrait court with thumb controls" />
      <br /><sub><b>Mobile Vertical Court</b> — Auto-rotated 90° so you are always at the bottom</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/media/lan-qr.png" alt="LAN QR join panel with Screen and Gamepad tabs" />
      <br /><sub><b>Instant LAN + QR Join</b> — Screen (PC/Phone) or Gamepad mode</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/media/themes-modal.png" alt="5 unlockable arena themes modal" width="320" />
  <br /><sub><b>5 Unlockable Arena Themes</b> — Dynamically repaints WebGPU TSL shaders &amp; UI</sub>
</p>

---

## Why It Plays Differently

Classic pong/tennis games only send a ball in straight lines. **CHROMA COURT** turns the arena floor itself into a playable gravitational surface:

- **3-Second Readability** — Split court with a laser center net, auto-bounce paddle safety, a glowing **Strike Ring** that flashes lime when the ball is in **SMASH** range, and a real-time holographic **curved trajectory preview**.
- **Unified `GravityField`** — Expanding waves and smash craters use the exact same mathematical sampling function for both `120 Hz` Rapier2D ball steering and Three.js WebGPU `68×42` court grid deformation (*What You See Is What Moves the Ball*).
- **Gravity Wave Clashes** — When opposing waves collide near the ball, a neutral resonance crater erupts with a `40 ms` hit-stop, radial chromatic aberration, and a sharp trajectory spike.
- **Cross-Orientation LAN Multiplayer** — A desktop host plays **horizontally** while a phone guest plays **vertically** (always at the bottom, even as Fuchsia!) over the exact same `GameSnapshot` and `WebRTC DataChannel` with zero physics desync.
- **2 Modes for Joining a Room** — Share the 4-character room code or QR code as either **Screen** (second PC or phone playing on its own screen) or **Gamepad** (phone acts as a tactile virtual stick + gyroscope controller with strike-zone haptics).
- **Unlockable Arena Themes** — Earn **Cyber Gold**, **Ultraviolet**, **Toxic Matrix**, and **Mono Comic Ink** by playing matches, hitting `2.0x+` ball speed, chaining `8+` hit rallies, or beating the **Master** AI.
- **Match Stats & 1-Click Synced Rematch** — Victory screen highlights max ball speed, perfect smashes, and longest rally; online players trigger instant rematches without returning to the lobby.
- **Procedural 124 BPM Synthwave Audio** — Pure Web Audio API sequencer with harmonic pentatonic hits, sub-bass gravity wave drops, and continuous rally-scaled intensity.
- **Bilingual UA / EN + Standalone PWA** — Full localization including stylized comic callouts (`SMASH!` / `СМЕШ!`, `CLASH!` / `РЕЗОНАНС!`, `OVERDRIVE!` / `ФОРСАЖ!`), device-aware control hints, and home-screen install support.

---

## Architecture

```mermaid
flowchart LR
  Inputs["Inputs<br/>Mouse · Touch · Keyboard<br/>Gamepad · AI · WebRTC LAN"] --> Orient["Orientation Transform<br/>Horizontal / Vertical P1 / Vertical P2"]
  Orient --> Sim["GameSimulation (120 Hz)"]
  Sim <--> Rapier["RapierWorld (WASM)"]
  Sim <--> Field["GravityField<br/>Waves · Craters · Clash"]
  Field -->|heightZ + energy| Renderer["ChromaRenderer<br/>Three.js WebGPU + TSL"]
  Sim -->|GameSnapshot + Events| Renderer
  Sim -->|SFX + Rally Intensity| Audio["SynthwaveAudio<br/>124 BPM Web Audio"]
  Net["LanTransport (WebRTC P2P)<br/>+ Bun WebSocket Signaling"] <--> Sim
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for module seams and invariants.

---

## Controls

| Platform | Move | Smash / Dive Dash | Gravity Wave |
| :--- | :--- | :--- | :--- |
| **Mouse (Solo & LAN)** | Cursor position | `Left Click` | `Right Click` |
| **Phone (Vertical Court)** | Drag on court | `SMASH` button | `WAVE` button |
| **Keyboard P1 (Cyan)** | `W` `A` `S` `D` | `Space` | `Left Shift` / `E` |
| **Keyboard P2 (Local 2P)** | `Arrow Keys` | `Enter` | `/` / `Right Shift` |
| **USB / BT Gamepad** | Left Stick | `A` / `RB` | `B` / `LB` |
| **Pause / Settings** | — | `Esc` or `❚❚` | — |

---

## Quick Start

Requires [Bun](https://bun.sh) (v1.2+ recommended).

```bash
# Install dependencies
bun install

# Start Vite dev client (:5173) + Bun LAN signaling server (:3001) on 0.0.0.0
bun run dev
```

Open `http://localhost:5173`, or share your local Wi-Fi URL via **LAN + QR** to play against a second laptop or phone.

### Single-Port Production Build (`:3000`)

```bash
bun run build
bun run start
```

### Verification

```bash
bun run test       # Vitest unit & integration suites
bun run typecheck  # TypeScript strict check (tsc --noEmit)
bun run build      # Vite production bundle + PWA assets
```

---

## Unlockable Themes

| Theme | Palette | How to Unlock |
| :--- | :--- | :--- |
| **Acid Spider-Verse** | Cyan · Fuchsia · Lime | Unlocked by default |
| **Cyber Gold** | Gold · Crimson · Teal | Play 1 match |
| **Ultraviolet** | Violet · Coral · Mint | Hit `2.0x` ball speed |
| **Toxic Matrix** | Emerald · Amber · Ice | Reach an `8`-hit rally |
| **Mono Comic Ink** | Cream · Carmine · Yellow | Win 5 matches or beat **Master** AI |

---

## Roadmap

- [x] `v1.0.0` — Initial WebGPU + Rapier2D + WebRTC LAN prototype
- [x] `v2.0.0` — Gravity Tennis redesign (`CHROMA COURT`) with unified `GravityField`
- [x] `v2.1.0` — Vertical mobile portrait court, mouse & touch controls, full UA/EN localization
- [x] `v2.1.1` — Universal `Screen / Gamepad` LAN tabs, Master AI tier, device-aware help, PWA manifest
- [x] `v2.2.0` — Match stats, 1-click synced rematch, 5 unlockable themes, GitHub showcase
- [ ] `v3.0.0` — Cloudflare Workers + Durable Objects online rooms, quick matchmaking (with optional AI warm-up), D1 Elo leaderboard, and GitHub Actions CI/CD
- [ ] `v3.1.0` — Court mutators (Center Singularity, Speed Walls, Mini Goals)

---

## License

MIT
