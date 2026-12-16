import {Component, inject, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {Router, RouterLink} from '@angular/router';
import {readRoomKey} from './config';
import {GithubLink} from './github-link';

@Component({
  selector: 'class-pulse-home',
  imports: [FormsModule, RouterLink, GithubLink],
  templateUrl: './home.html'
})
export class HomeComponent {
  private readonly router = inject(Router);
  key = '';
  readonly error = signal('');

  join(): void {
    try {
      const input = this.key.trim();
      readRoomKey(input);
      this.error.set('');
      void this.router.navigate(['/join'], {queryParams: {key: input}});
    } catch (reason) {
      this.error.set(reason instanceof Error ? reason.message : '請確認房間 Key。');
    }
  }
}
