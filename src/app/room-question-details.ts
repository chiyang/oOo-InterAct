import {Component, computed, input} from '@angular/core';
import {AddToBank} from './add-to-bank';
import type {Database} from 'firebase/database';
import {activityLabels, displayOptions, ratingMaximum, ratingUnit, type PublicQuestion, type Question} from './activity-content';
import {teachingInstructions} from './ai-assessment';
import {DrivePicture} from './drive-picture';
import {FormatResponse} from './format-response';
import {optionColor} from './option-colors';
import {isMultiChoice,keyText,multiScoringLabels,multiScoringMode,referenceText,validRegions} from './question-formats';
import {precisionLabel} from './score-precision';

@Component({
  selector: 'ooo-room-question-details',
  imports: [AddToBank, DrivePicture, FormatResponse],
  templateUrl: './room-question-details.html'
})
export class RoomQuestionDetails {
  readonly database = input.required<Database>();
  readonly question = input.required<PublicQuestion>();
  readonly source = input<Question>();
  readonly inForm = input(false);
  readonly disabled = input(false);
  readonly labels = activityLabels;
  readonly options = computed(() => displayOptions(this.question()));
  readonly notes = computed(() => {
    const q=this.source();
    return q ? teachingInstructions({...q,notes:{...q.notes,reference:undefined}}) : [];
  });
  readonly referenceText=referenceText;
  readonly regionKey=computed(()=>{
    const q=this.source(), reference=q?.notes?.reference;
    if (q?.kind!=='hotspot') return undefined;
    return q.correct ?? (reference && validRegions(reference,q.spec?.limit ?? 1) ? reference : undefined);
  });
  readonly ratingMaximum = ratingMaximum;
  readonly ratingUnit = ratingUnit;
  readonly precisionLabel = precisionLabel;
  readonly optionColor = optionColor;
  readonly keyText = keyText;
  readonly settings = computed(() => {
    const q = this.question(), spec = q.spec, source = this.source();
    return [
      q.shuffle || spec?.shuffle ? '隨機排序' : '',
      q.reason ? '回答理由' + (q.reason === 'required' ? '必填' : '選填') : '',
      q.confidence ? '信心程度' + (q.confidence === 5 ? '五級' : '百分比') : '',
      q.otherOption ? '選 ' + q.otherOption.toUpperCase() + ' 須補充說明' : '',
      spec?.optionalRows ? '允許跳過部分列' : '',
      spec?.reuse ? '可重複配對' : '',
      spec?.strict ? '區分大小寫及全半形' : '',
      spec?.duplicates ? '可重複填詞' : '',
      spec?.tolerance ? '容許誤差 ±' + spec.tolerance + (spec.relative ? '%' : '') : '',
      spec?.halfTolerance ? '半分誤差 ±' + spec.halfTolerance + (spec.relative ? '%' : '') : '',
      source?.correct && spec && isMultiChoice(q) ? multiScoringLabels[multiScoringMode(spec)] :
        spec?.weights ? '各格配分 ' + spec.weights.join('、') : spec?.partial ? '部分給分' : '',
      source?.ai?.scoring && !source.ai.directScore ? 'AI 建議分數' : ''
    ].filter(Boolean).join(' · ');
  });
}
