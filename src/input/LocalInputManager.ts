import type { PlayerInput } from '../game/types';
import { screenDirToWorld, type CourtOrientation } from './orientationMath';

/**
 * Captures keyboard (WASD + Arrows) and HTML5 Gamepad API inputs for Solo or Local 2P Gravity Tennis.
 * Maps actions cleanly to { moveX, moveY, smash, wave }.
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

  hasMovementInput(allowArrowAliases = false): boolean {
    if (
      this.pressed.has('KeyA') ||
      this.pressed.has('KeyD') ||
      this.pressed.has('KeyW') ||
      this.pressed.has('KeyS')
    ) {
      return true;
    }
    if (
      allowArrowAliases &&
      (this.pressed.has('ArrowLeft') ||
        this.pressed.has('ArrowRight') ||
        this.pressed.has('ArrowUp') ||
        this.pressed.has('ArrowDown'))
    ) {
      return true;
    }
    const pad = navigator.getGamepads?.()?.[0];
    if (pad) {
      const deadzone = 0.18;
      if (Math.abs(pad.axes[0] ?? 0) > deadzone || Math.abs(pad.axes[1] ?? 0) > deadzone) {
        return true;
      }
    }
    return false;
  }

  readPlayer1(
    allowArrowAliases = false,
    orientation: CourtOrientation = 'horizontal',
  ): PlayerInput {
    let x = 0;
    let y = 0;
    if (this.pressed.has('KeyA') || (allowArrowAliases && this.pressed.has('ArrowLeft'))) x -= 1;
    if (this.pressed.has('KeyD') || (allowArrowAliases && this.pressed.has('ArrowRight'))) x += 1;
    if (this.pressed.has('KeyW') || (allowArrowAliases && this.pressed.has('ArrowUp'))) y += 1;
    if (this.pressed.has('KeyS') || (allowArrowAliases && this.pressed.has('ArrowDown'))) y -= 1;

    const smash =
      this.pressed.has('Space') ||
      (allowArrowAliases && (this.pressed.has('Enter') || this.pressed.has('KeyJ')));
    const wave =
      this.pressed.has('ShiftLeft') ||
      this.pressed.has('KeyE') ||
      (allowArrowAliases && (this.pressed.has('ShiftRight') || this.pressed.has('KeyK')));

    const raw = this.mergeGamepad(0, { moveX: x, moveY: y, smash, wave });
    const worldDir = screenDirToWorld(raw.moveX, raw.moveY, orientation);
    return {
      moveX: worldDir.x,
      moveY: worldDir.y,
      smash: raw.smash,
      wave: raw.wave,
    };
  }

  readPlayer2(): PlayerInput {
    let x = 0;
    let y = 0;
    if (this.pressed.has('ArrowLeft')) x -= 1;
    if (this.pressed.has('ArrowRight')) x += 1;
    if (this.pressed.has('ArrowUp')) y += 1;
    if (this.pressed.has('ArrowDown')) y -= 1;

    const smash = this.pressed.has('Enter') || this.pressed.has('Numpad0');
    const wave =
      this.pressed.has('Slash') ||
      this.pressed.has('ShiftRight') ||
      this.pressed.has('Period');

    return this.mergeGamepad(1, { moveX: x, moveY: y, smash, wave });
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
    // Standard Gamepad: A (0) / RB (5) = SMASH, B (1) / LB (4) = WAVE
    const smash = kb.smash || Boolean(pad.buttons[0]?.pressed) || Boolean(pad.buttons[5]?.pressed);
    const wave = kb.wave || Boolean(pad.buttons[1]?.pressed) || Boolean(pad.buttons[4]?.pressed);

    return { moveX, moveY, smash, wave };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }
}
