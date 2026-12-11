import {DOCUMENT} from '@angular/common';
import {Component, inject, signal} from '@angular/core';
import {RouterLink, RouterLinkActive, RouterOutlet} from '@angular/router';

const themes = [
  {id: 'tmu', label: '北醫紅褐'},
  {id: 'blue', label: '靛藍'},
  {id: 'plum', label: '暮紫'},
  {id: 'green', label: '墨綠'}
];
const themeStorageKey = 'classpulse.theme.v1';

@Component({
  selector: 'class-pulse-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './app.html'
})
export class AppComponent {
  private readonly document = inject(DOCUMENT);
  readonly themes = themes;
  readonly theme = signal('tmu');

  constructor() {
    try {
      const saved = localStorage.getItem(themeStorageKey);
      if (saved && themes.some(theme => theme.id === saved)) this.theme.set(saved);
    } catch {
      // The default theme is available when browser storage is unavailable.
    }
    this.applyTheme();
  }

  changeTheme(id: string): void {
    if (!themes.some(theme => theme.id === id)) return;
    this.theme.set(id);
    this.applyTheme();
    try {
      localStorage.setItem(themeStorageKey, id);
    } catch {
      // The theme can still be changed for the current page.
    }
  }

  focusMain(event: Event): void {
    event.preventDefault();
    this.document.getElementById('main-content')?.focus();
  }

  private applyTheme(): void {
    const root = this.document.documentElement;
    root.dataset['theme'] = this.theme();
    const background = getComputedStyle(root).getPropertyValue('--canvas').trim();
    if (background) this.document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background);
  }
}
