import {DOCUMENT} from '@angular/common';
import {Component, HostListener, inject, signal} from '@angular/core';
import {RouterLink, RouterLinkActive, RouterOutlet} from '@angular/router';
import {GithubLink} from './github-link';
import {studentMembership} from './student-membership';

const themes = [
  {id: 'tmu', label: '北醫紅褐'},
  {id: 'blue', label: '靛藍'},
  {id: 'plum', label: '暮紫'},
  {id: 'green', label: '墨綠'}
];
const themeStorageKey = 'classpulse.theme.v1';

@Component({
  selector: 'class-pulse-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, GithubLink],
  templateUrl: './app.html'
})
export class AppComponent {
  private readonly document = inject(DOCUMENT);
  readonly roomMember = inject(studentMembership).asReadonly();
  readonly themes = themes;
  readonly theme = signal('tmu');

  constructor() {
    this.restoreTheme();
  }

  // A projector is a separate tab. Apply the change without writing it back.
  @HostListener('window:storage', ['$event'])
  onThemeChange(event: StorageEvent): void {
    if (event.key !== themeStorageKey && event.key !== null) return;
    this.restoreTheme();
  }

  changeTheme(id: string): void {
    if (!themes.some(theme => theme.id === id)) return;
    this.applyTheme(id);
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

  private restoreTheme(): void {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(themeStorageKey);
    } catch {
      // Use the default palette when browser storage is unavailable.
    }
    this.applyTheme(themes.find(theme => theme.id === saved)?.id ?? 'tmu');
  }

  private applyTheme(id: string): void {
    this.theme.set(id);
    const root = this.document.documentElement;
    root.dataset['theme'] = id;
    const background = getComputedStyle(root).getPropertyValue('--canvas').trim();
    if (background) this.document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background);
  }
}
