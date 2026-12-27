<div align="center">

<img src="public/icons/icon.svg" alt="CHROMA COURT icon" width="88" height="88" />

# CHROMA COURT

1v1 gravity tennis in the browser — bend the court with gravity waves to curve the ball in real time.

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Three.js WebGPU](https://img.shields.io/badge/Three.js-WebGPU-00F0FF?style=flat-square&logo=threedotjs&logoColor=black)
![Rapier2D](https://img.shields.io/badge/Rapier2D-WASM-FF1E8E?style=flat-square)
![WebRTC](https://img.shields.io/badge/WebRTC-P2P-C8FF00?style=flat-square)

</div>

## About

A fast 1v1 browser tennis game styled after Spider-Verse and Acid Pop. Two players face off across a split neon court, first to 5 points. You can smash the ball inside your glowing ring, dash outside it, and trigger gravity waves that warp the 3D grid floor and curve the ball mid-flight.

Play solo against AI (`Chill`, `Pro`, `Master`), locally on one keyboard, or over LAN by sharing a room code or QR code (with desktop horizontal and mobile vertical views working together).

## Screenshots

<table>
  <tr>
    <td align="center" width="66%">
      <img src="docs/media/desktop-match.png" alt="Desktop match with gravity wave resonance" />
    </td>
    <td align="center" width="34%">
      <img src="docs/media/mobile-vertical.png" alt="Mobile vertical portrait court" />
    </td>
  </tr>
</table>

## Controls

| Platform | Move | Smash / Dash | Gravity Wave |
| :--- | :--- | :--- | :--- |
| **Mouse (Solo & LAN)** | Cursor | `Left Click` | `Right Click` |
| **Phone** | Drag on court | `SMASH` button | `WAVE` button |
| **Keyboard P1** | `W` `A` `S` `D` | `Space` | `Left Shift` / `E` |
| **Keyboard P2** | `Arrow Keys` | `Enter` | `/` / `Right Shift` |
| **Gamepad** | Left Stick | `A` / `RB` | `B` / `LB` |

## Unlockable Themes

| Theme | How to Unlock |
| :--- | :--- |
| **Acid Spider-Verse** | Default |
| **Cyber Gold** | Play 1 match |
| **Ultraviolet** | Hit `2.0x` ball speed |
| **Toxic Matrix** | Reach an `8+` hit streak |
| **Mono Comic Ink** | Win 5 matches or beat **Master** AI |

## Quick Start

Requires [Bun](https://bun.sh).

```bash
bun install
bun run dev
```

For production on a single port (`:3000`):

```bash
bun run build
bun run start
```

## Roadmap

- [ ] Online rooms & quick matchmaking on Cloudflare Workers + Durable Objects (with optional AI warm-up while waiting)
- [ ] Leaderboard on Cloudflare D1
- [ ] Court mutators

## License

MIT
