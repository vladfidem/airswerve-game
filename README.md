<div align="center">

<img src="public/icons/icon.svg" alt="Airswerve icon" width="88" height="88" />

# AIRSWERVE

1v1 in the browser. Hit the ball, bend the floor.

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

Airswerve is a 1v1 browser game played to 5 points. Move across your half of the court, hit the ball when it enters your ring, or fire a wave to dent the floor and curve the ball mid-flight.

Play solo against a bot (`Easy`, `Medium`, `Hard`), locally on one keyboard, or online with quick match, a room code, or a QR code. Desktop uses a horizontal view and mobile uses a vertical view, and both can play in the same match.

## Screenshots

<table>
  <tr>
    <td align="center" width="66%">
      <img src="docs/media/desktop-match.png" alt="Desktop match with overlapping waves bending the court" />
    </td>
    <td align="center" width="34%">
      <img src="docs/media/mobile-vertical.png" alt="Mobile vertical portrait court" />
    </td>
  </tr>
</table>

## Controls

| Platform | Move | Hit / Dash | Wave |
| :--- | :--- | :--- | :--- |
| **Mouse (Solo & Online)** | Cursor | `Left Click` | `Right Click` |
| **Phone** | Drag on court | `SMASH` button | `WAVE` button |
| **Keyboard P1** | `W` `A` `S` `D` | `Space` | `Left Shift` / `E` |
| **Keyboard P2** | `Arrow Keys` | `Enter` | `/` / `Right Shift` |
| **Gamepad** | Left Stick | `A` / `RB` | `B` / `LB` |

## Unlockable Themes

| Theme | How to Unlock |
| :--- | :--- |
| **Night Comic** | Default |
| **Brass & Cherry** | Play 1 match |
| **Plum & Mint** | Hit `2.0x` ball speed |
| **Old Monitor** | Reach an `8-hit` rally |
| **Newsprint** | Win 5 games or beat **Hard** bot |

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
