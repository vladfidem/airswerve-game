import { calloutText, type Locale } from '../i18n/messages';
import type { ActiveCallout } from './JuiceState';

export interface ScreenProjector {
  project(worldX: number, worldY: number): { x: number; y: number; visible: boolean };
}

/**
 * Renders Spider-Verse comic text callouts localized to the active UI language
 * (`SMASH!` / `СМЕШ!`, `WAVE!` / `ХВИЛЯ!`, `GOAL!` / `ГОЛ!`, etc.).
 */
export class ComicCalloutLayer {
  private readonly container: HTMLElement;
  private readonly nodes = new Map<number, HTMLElement>();

  constructor(container: HTMLElement) {
    this.container = container;
  }

  sync(callouts: readonly ActiveCallout[], projector: ScreenProjector, locale: Locale): void {
    const aliveIds = new Set<number>();

    for (const c of callouts) {
      aliveIds.add(c.id);
      const localized = calloutText(locale, c.key);
      let el = this.nodes.get(c.id);
      if (!el) {
        el = document.createElement('div');
        el.className = `comic-callout comic-callout--${c.color}`;
        el.textContent = localized;
        this.container.appendChild(el);
        this.nodes.set(c.id, el);
      } else if (el.textContent !== localized) {
        el.textContent = localized;
      }

      const screen = projector.project(c.x, c.y);
      const t = c.age / c.duration;
      const pop = t < 0.16 ? 0.6 + (t / 0.16) * 0.52 : 1.12 - (t - 0.16) * 0.24;
      const rise = t * 34;
      const opacity = t > 0.68 ? Math.max(0, 1 - (t - 0.68) / 0.32) : 1;

      el.style.transform = `translate3d(${screen.x.toFixed(1)}px, ${(screen.y - rise).toFixed(1)}px, 0) translate(-50%, -50%) rotate(${c.tiltDeg}deg) scale(${pop.toFixed(3)})`;
      el.style.opacity = opacity.toFixed(3);
      el.style.display = screen.visible ? 'block' : 'none';
    }

    for (const [id, el] of this.nodes) {
      if (!aliveIds.has(id)) {
        el.remove();
        this.nodes.delete(id);
      }
    }
  }

  clear(): void {
    for (const el of this.nodes.values()) {
      el.remove();
    }
    this.nodes.clear();
  }
}
