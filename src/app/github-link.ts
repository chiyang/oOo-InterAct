import {Component, input} from '@angular/core';

@Component({
  selector: 'a[oooGithub]',
  host: {
    class: 'github-link',
    href: 'https://github.com/chiyang/oOo-InterAct',
    target: '_blank',
    rel: 'noopener noreferrer',
    title: '在新分頁開啟 oOo InterAct 的 GitHub 專案'
  },
  template: `
    <img [src]="oooGithub() === 'hero' ? 'github-white.svg' : 'github-black.svg'" alt="">
    @if (oooGithub() === 'header') {
      <span class="sr-only">oOo InterAct GitHub 專案</span>
    } @else {
      <span lang="en">View on GitHub</span>
      <span aria-hidden="true">↗</span>
    }
    <span class="sr-only">（另開分頁）</span>
  `
})
export class GithubLink {
  readonly oooGithub = input.required<'header' | 'hero'>();
}
