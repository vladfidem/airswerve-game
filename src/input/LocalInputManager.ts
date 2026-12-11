import type { PlayerInput } from '../game/types';

/**
 * Captures keyboard (WASD + Arrows) and HTML5 Gamepad API inputs for 1P or Local 2P hotseat.
 */
export class LocalInputManager {
  private readonly pressed = new Set<string>();
  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly onKeyUp: (e: KeyboardEvent) => void;
  private readonly onBlur: () => void;

  constructor() {
    this.onKeyDown = (e: KeyboardEvent) => {
      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code) &&
        !(document.activeElement instanceof HTMLInputElement)
      ) {
        e.preventDefault();
      }
      this.pressed.add(e.code);
    };
    this.onKeyUp = (e: KeyboardEvent) => {
      this.pressed.delete(e.code);
    };
    this.onBlur = () => {
      this.pressed.clear();
    };

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  readPlayer1(allowArrowAliases = false): PlayerInput {
    let x = 0;
    let y = 0;
    if (this.pressed.has('KeyA') || (allowArrowAliases && this.pressed.has('ArrowLeft'))) x -= 1;
    if (this.pressed.has('KeyD') || (allowArrowAliases && this.pressed.has('ArrowRight'))) x += 1;
    if (this.pressed.has('KeyW') || (allowArrowAliases && this.pressed.has('ArrowUp'))) y += 1;
    if (this.pressed.has('KeyS') || (allowArrowAliases && this.pressed.has('ArrowDown'))) y -= 1;

    const dash =
      this.pressed.has('Space') ||
      (allowArrowAliases && (this.pressed.has('Enter') || this.pressed.has('KeyJ')));
    const snap =
      this.pressed.has('ShiftLeft') ||
      this.pressed.has('KeyE') ||
      (allowArrowAliases && (this.pressed.has('ShiftRight') || this.pressed.has('KeyK')));

    return this.mergeGamepad(0, { moveX: x, moveY: y, dash, snap });
  }

  readPlayer2(): PlayerInput {
    let x = 0;
    let y = 0;
    if (this.pressed.has('ArrowLeft')) x -= 1;
    if (this.pressed.has('ArrowRight')) x += 1;
    if (this.pressed.has('ArrowUp')) y += 1;
    if (this.pressed.has('ArrowDown')) y -= 1;

    const dash = this.pressed.has('Enter') || this.pressed.has('Numpad0');
    const snap =
      this.pressed.has('Slash') ||
      this.pressed.has('ShiftRight') ||
      this.pressed.has('Period');

    return this.mergeGamepad(1, { moveX: x, moveY: y, dash, snap });
  }

  private mergeGamepad(index: number, kb: PlayerInput): PlayerInput {
    const pads = navigator.getGamepads?.();
    const pad = pads?.[index];
    if (!pad) return kb;

    const deadzone = 0.18;
    const gx = Math.abs(pad.axes[0] ?? 0) > deadzone ? (pad.axes[0] ?? 0) : 0;
    const gy = Math.abs(pad.axes[1] ?? 0) > deadzone ? -(pad.axes[1] ?? 0) : 0;

    const moveX = Math.abs(kb.moveX) > 0.1 ? kb.moveX : gx;
    const moveY = Math.abs(kb.moveY) > 0.1 ? kb.moveY : gy;
    const dash = kb.dash || Boolean(pad.buttons[0]?.pressed) || Boolean(pad.buttons[5]?.pressed);
    const snap = kb.snap || Boolean(pad.buttons[1]?.pressed) || Boolean(pad.buttons[4]?.pressed);

    return { moveX, moveY, dash, snap };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }
}
