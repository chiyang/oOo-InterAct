import {Component, computed, effect, ElementRef, input, output, signal, viewChild} from '@angular/core';
import type {Database} from 'firebase/database';
import {AnalysisDisplay} from './analysis-display';
import type {AnalysisLink} from './analysis-link';
import {AudienceActivityComponent} from './audience-activity';
import {OnlineCountComponent} from './online-count';
import {ProjectedRoster} from './projected-roster';
import {syncProjectionScroll} from './projection-scroll';
import {phaseLabel, type RoomState} from './rooms';

@Component({
  selector: 'ooo-projection-surface',
  imports: [AnalysisDisplay, AudienceActivityComponent, OnlineCountComponent, ProjectedRoster],
  templateUrl: './projection-surface.html'
})
export class ProjectionSurface {
  readonly database = input.required<Database>();
  readonly roomId = input.required<string>();
  readonly title = input.required<string>();
  readonly state = input.required<RoomState>();
  readonly analysis = input.required<AnalysisLink>();
  readonly embedded = input(false);
  readonly qr = input('');
  readonly rosterVisible = input.required<boolean>();
  readonly rosterToggle = output<void>();
  readonly labels = phaseLabel;
  readonly awayFromTop = signal(false);
  readonly scrollError = signal(false);
  private readonly viewport = viewChild.required<ElementRef<HTMLElement>>('viewport');
  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly rosterBox = viewChild<ElementRef<HTMLElement>>('rosterBox');
  private readonly roster = viewChild('roster', {read: ElementRef});
  private readonly stage = viewChild(AudienceActivityComponent);
  private readonly view = computed(() => {
    const analysis = this.analysis(), frame = analysis.frame();
    if (frame) return 'analysis/' + analysis.viewKey() + '/' + frame.view;
    if (analysis.waiting()) return 'waiting';
    return this.state().phase + '/' + (this.stage()?.projectionKey() ?? '');
  });

  backToTop() {
    this.viewport().nativeElement.scrollTop = 0;
  }

  constructor() {
    const failed = () => this.scrollError.set(true);
    effect(cleanup => {
      this.awayFromTop.set(false);
      cleanup(syncProjectionScroll(this.database(), this.roomId(), 'main', this.view(),
        this.viewport().nativeElement, this.content().nativeElement, failed));
    });
    effect(cleanup => {
      const box = this.rosterBox(), roster = this.roster();
      if (box && roster) cleanup(syncProjectionScroll(this.database(), this.roomId(), 'roster', 'roster',
        box.nativeElement, roster.nativeElement, failed));
    });
  }
}
