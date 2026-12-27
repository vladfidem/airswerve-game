import type { Vec2 } from '../game/types';
import { worldTargetToMoveInput, type CourtOrientation } from './orientationMath';

export interface PointerReadResult {
  hasTarget: boolean;
  moveX: number;
  moveY: number;
  smash: boolean;
  wave: boolean;
}

const TOUCH_FORWARD_OFFSET = 1.25;

/**
 * Handles optional mouse cursor steering (LMB = Smash/Dash, RMB = Wave)
 * and single-finger touch dragging directly on the court canvas.
 * Yields smoothly whenever keyboard movement keys are held.
 */
export class PointerInput {
  private readonly host: HTMLElement;
  private readonly unproject: (clientX: number, clientY: number) => Vec2 | null;

  private mouseActive = false;
  private mouseClientX = 0;
  private mouseClientY = 0;
  private mouseSmash = false;
  private mouseWave = false;

  private touchPointerId: number | null = null;
  private touchClientX = 0;
  private touchClientY = 0;

  private readonly onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') {
      this.mouseActive = true;
      this.mouseClientX = e.clientX;
      this.mouseClientY = e.clientY;
    } else if (e.pointerType === 'touch' && e.pointerId === this.touchPointerId) {
      e.preventDefault();
      this.touchClientX = e.clientX;
      this.touchClientY = e.clientY;
    }
  };

  private readonly onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') {
      this.mouseActive = true;
      this.mouseClientX = e.clientX;
      this.mouseClientY = e.clientY;
      if (e.button === 0) {
        this.mouseSmash = true;
      } else if (e.button === 2) {
        e.preventDefault();
        this.mouseWave = true;
      }
    } else if (e.pointerType === 'touch' && this.touchPointerId === null) {
      e.preventDefault();
      this.touchPointerId = e.pointerId;
      this.touchClientX = e.clientX;
      this.touchClientY = e.clientY;
    }
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') {
      if (e.button === 0) this.mouseSmash = false;
      if (e.button === 2) this.mouseWave = false;
    } else if (e.pointerType === 'touch' && e.pointerId === this.touchPointerId) {
      this.touchPointerId = null;
    }
  };

  private readonly onPointerCancel = (e: PointerEvent) => {
    if (e.pointerType === 'touch' && e.pointerId === this.touchPointerId) {
      this.touchPointerId = null;
    }
  };

  private readonly onWindowPointerUp = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') {
      if (e.button === 0) this.mouseSmash = false;
      if (e.button === 2) this.mouseWave = false;
    } else if (e.pointerType === 'touch' && e.pointerId === this.touchPointerId) {
      this.touchPointerId = null;
    }
  };

  private readonly onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  private readonly onBlur = () => {
    this.mouseSmash = false;
    this.mouseWave = false;
    this.touchPointerId = null;
  };

  private readonly onMouseLeave = () => {
    this.mouseSmash = false;
    this.mouseWave = false;
  };

  constructor(
    canvasHost: HTMLElement,
    unproject: (clientX: number, clientY: number) => Vec2 | null,
  ) {
    this.host = canvasHost;
    this.unproject = unproject;

    this.host.addEventListener('pointermove', this.onPointerMove);
    this.host.addEventListener('pointerdown', this.onPointerDown);
    this.host.addEventListener('pointerup', this.onPointerUp);
    this.host.addEventListener('pointercancel', this.onPointerCancel);
    this.host.addEventListener('mouseleave', this.onMouseLeave);
    this.host.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('blur', this.onBlur);
  }

  clearMouseFollow(): void {
    this.mouseActive = false;
  }

  resetTriggers(): void {
    this.mouseSmash = false;
    this.mouseWave = false;
    this.touchPointerId = null;
  }

  readPointer(playerPos: Vec2, orientation: CourtOrientation): PointerReadResult {
    // Active touch drag takes priority over idle mouse cursor
    if (this.touchPointerId !== null) {
      const worldPt = this.unproject(this.touchClientX, this.touchClientY);
      if (worldPt) {
        // Offset target slightly toward the center net so thumb doesn't obscure the avatar
        const offsetTarget: Vec2 =
          orientation === 'vertical-p1'
            ? { x: worldPt.x + TOUCH_FORWARD_OFFSET, y: worldPt.y }
            : orientation === 'vertical-p2'
              ? { x: worldPt.x - TOUCH_FORWARD_OFFSET, y: worldPt.y }
              : worldPt;
        const vec = worldTargetToMoveInput(playerPos, offsetTarget);
        return {
          hasTarget: true,
          moveX: vec.x,
          moveY: vec.y,
          smash: this.mouseSmash,
          wave: this.mouseWave,
        };
      }
    }

    if (this.mouseActive) {
      const worldPt = this.unproject(this.mouseClientX, this.mouseClientY);
      if (worldPt) {
        const vec = worldTargetToMoveInput(playerPos, worldPt);
        return {
          hasTarget: true,
          moveX: vec.x,
          moveY: vec.y,
          smash: this.mouseSmash,
          wave: this.mouseWave,
        };
      }
    }

    return {
      hasTarget: false,
      moveX: 0,
      moveY: 0,
      smash: this.mouseSmash,
      wave: this.mouseWave,
    };
  }

  dispose(): void {
    this.host.removeEventListener('pointermove', this.onPointerMove);
    this.host.removeEventListener('pointerdown', this.onPointerDown);
    this.host.removeEventListener('pointerup', this.onPointerUp);
    this.host.removeEventListener('pointercancel', this.onPointerCancel);
    this.host.removeEventListener('mouseleave', this.onMouseLeave);
    this.host.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('blur', this.onBlur);
  }
}
