<div align="center">

<img src="public/icons/icon.svg" alt="CHROMA COURT icon" width="88" height="88" />

# CHROMA COURT

1v1 gravity tennis in the browser.

<p>
  <img src="docs/badges/typescript.svg" alt="TypeScript" />
  <img src="docs/badges/threejs-webgpu.svg" alt="Three.js WebGPU" />
  <img src="docs/badges/rapier2d-wasm.svg" alt="Rapier2D WASM" />
  <img src="docs/badges/webrtc-p2p.svg" alt="WebRTC P2P" />
  <img src="docs/badges/bun.svg" alt="Bun" />
  <img src="docs/badges/pwa.svg" alt="PWA" />
</p>

</div>

## About

CHROMA COURT is a 1v1 browser tennis game played to 5 points. Move across your half of the court, smash the ball when it enters your ring, or fire a gravity wave to bend the court floor and curve the ball mid-flight.

Play solo against AI (`Chill`, `Pro`, `Master`), locally on one keyboard, or over LAN with a room code or QR code. Desktop uses a horizontal view and mobile uses a vertical view, and both can play against each other in the same match.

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

## License

MIT
