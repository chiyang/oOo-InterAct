import {watchDisplayChanges} from './analysis-link';
import {shareOnlineProgress} from './online-progress';
import {answerHistoryPath, changeSharedAnswer, watchAnswer, type SavedAnswer, type SharedAnswer} from './ai-answer';
import {ReferenceToggle,ReferenceChoices} from './reference-toggle';
import {questionsPath,sameFloor,setFloor,watchFloor,type QuestionFloor,type AudienceQuestions} from './question-floor';
import type {ScoreTarget} from './ai-queue';
import {parseWordEdits, privateFrequencies, summarizeFormat, type WordEdits} from './format-summary';
import {answerText, choiceFormats, decodeFields, grade} from './question-formats';
import {AddToBank} from './add-to-bank';
import {RoomQuestionDetails} from './room-question-details';
import {feedbackCapabilities} from './ai-assessment';
import {canShowcase, changeShowcase, showcaseName, watchShowcase, type AnswerShowcase, type ShowcaseSelection} from './answer-showcase';
import {SubmittedQuestions} from './submitted-questions';
import {ShowcasePicker} from './showcase-picker';
import {validScore, precisionLabel, type ScoreStep} from './score-precision';
import {responseVersions, scoreDistribution} from './score-distribution';
import {QuestionAI} from './question-ai';
import {defaultDisplay, displayOptionsFor, replaySelection} from './result-display';
import {PersonalResult} from './feedback-panel';
import {SCORE_STORE} from './ai-score-panel';
import {reviewPath, type ScoreReview} from './ai-score-run';
import {watchFeedbackProgress, type FeedbackProgress} from './feedback-progress';
import {DatePipe, NgTemplateOutlet} from '@angular/common';
import {DrawingPreview} from './drawing-preview';
import {Component, computed, effect, inject, input, linkedSignal, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {get, onValue, ref, serverTimestamp, set, update, type Database} from 'firebase/database';
import {teacherActivityLabels, maxSetQuestions, newActivityId, optionLabel, orderedDrafts, ratingUnit, type PublicQuestion, type Question, type RoomDraft, type RoomDrafts} from './activity-content';
import {ActivityResultsComponent} from './activity-results';
import {
  activityQuestions, questionWithLiveOptions, replaceRoomDisplay, publishAudienceQuestion, bringQuestionsIntoRoom, closeActivity, deleteRoomDraft, endResultDisplay, publishActivity, publishActivityForm, publishActivityResult,
  deleteQuizGroup, publishQuizGroupItem, saveQuizGroup, publishedInOrder, reopenActivity, repliesToQuestion, republishActivity, reorderRoomDrafts, resultDisplayEnded, saveRoomDraft, summarizeReplies, usedDraftIds, watchQuizGroups,
  watchCurrentActivityId, watchOptionVisibility, watchResultVisibility, watchPublishedActivities, watchReplies, watchRoomDrafts, watchServerOffset,
  endReplay, repliesPath, gradeLabel, gradePath, refreshPublishedScores, replyDetails, answerPreference, presentActivityResult, setResultAnswers, resolveReplay, type Replay, type TeacherGrades, type ActivityResponses, type PublishedActivities, type PublishedActivity
} from './activity-session';
import {errorText} from './firebase';
import {LiveQuizSetupComponent} from './live-quiz-setup';
import {QuestionEditorComponent} from './question-editor';
import {QuestionPickerComponent, type PickedQuestion} from './question-picker';
import {roomPath, type DisplayMember, type Phase} from './rooms';
import {hideSpeedLeaderboard, lastQuiz, leaderboardIsCurrent, publishSpeedLeaderboard, watchSpeedLeaderboard, type SpeedLeaderboard} from './speed-leaderboard';
import {quizAdvanceSeconds, speedQuizPoints} from './speed-quiz';
import {competitionCopy, isQuizQuestion, makeQuizGroup, orderedQuizItems, quizGroupProgress, type QuizGroup} from './quiz-group';

type DetailView = 'edit' | 'published' | 'round';

@Component({
  selector: 'class-pulse-room-activities',
  imports: [ReferenceToggle, SubmittedQuestions, QuestionAI, PersonalResult, DrawingPreview, ShowcasePicker, AddToBank, RoomQuestionDetails, DatePipe, NgTemplateOutlet, FormsModule, LiveQuizSetupComponent, ActivityResultsComponent, QuestionEditorComponent, QuestionPickerComponent],
  templateUrl: './room-activities.html'
})
export class RoomActivitiesComponent {
  readonly references=new ReferenceChoices();
  readonly database = input.required<Database>();
  readonly roomId = input.required<string>();
  readonly phase = input.required<Phase>();
  readonly connected = input.required<boolean>();
  readonly disabled = input(false);
  readonly courseInstructions = input<string>();
  readonly materials = computed(() => [...new Set(this.list().flatMap(q => q.question.material ? [q.question.material] : []))]);
  readonly members = input<DisplayMember[]>([]);
  readonly drafts = signal<RoomDrafts>({});
  readonly published = signal<PublishedActivities>({});
  readonly currentId = signal<string | null>(null);
  readonly detail = signal<DetailView | null>(null);
  readonly draftId = signal<string | null>(null);
  readonly viewId = signal<string | null>(null);
  readonly replies = signal<ActivityResponses>({});
  readonly quizSetup = signal<string | null>(null);
  readonly editGroupId = signal('');
  readonly groups = signal<Record<string, QuizGroup>>({});
  readonly groupRows = computed(() => Object.entries(this.groups()).map(([id, group]) => ({id, ...group,
    ...quizGroupProgress(group, this.published())})).sort((a,b) => a.title.localeCompare(b.title, 'zh-TW') || a.id.localeCompare(b.id)));
  readonly editGroup = computed(() => this.groupRows().find(g => g.id === this.editGroupId()) ?? null);
  readonly pickerOpen = signal(false);
  readonly pending = signal(false);
  readonly error = signal('');
  readonly dialogError = signal('');
  readonly message = signal('');
  readonly formSelection = signal<string[]>([]);
  readonly roomDisplay = signal(defaultDisplay);
  readonly optionCountsEnabled = signal<boolean | undefined>(undefined);
  private readonly leaderboard = signal<SpeedLeaderboard | null>(null);
  private readonly serverOffset = signal<number | null>(null);
  readonly pausedFor = signal<string | null | undefined>(undefined);
  readonly labels = teacherActivityLabels;
  readonly maxSetQuestions = maxSetQuestions;
  readonly locked = computed(() => this.pending() || this.disabled() || !this.connected());
  readonly list = computed(() => orderedDrafts(this.drafts()));
  readonly used = computed(() => usedDraftIds(this.published()));
  readonly queue = computed(() => this.list().filter(item => !this.used().has(item.id)));
  readonly current = computed<PublishedActivity | null>(() => this.published()[this.currentId() ?? ''] ?? null);
  readonly finalGroupRound = computed(() => {
    const group = this.current()?.quizGroup;
    return !!group && group.number === group.total;
  });
  readonly leaderboardShared = computed(() => {
    const board = this.leaderboard();
    return this.phase() === 'active' && !!board && leaderboardIsCurrent(board, this.currentId(), this.current());
  });
  readonly canShareLeaderboard = computed(() => {
    const round = this.current();
    if (this.phase() !== 'active' || this.leaderboardShared() || !round?.speedScoring || !round.closedAt || round.quizSettings?.frequency === 'off') return false;
    if (this.finalGroupRound()) return Object.values(this.published()).some(q => q.quizGroup?.id === round.quizGroup!.id && q.quizSettings?.mode !== 'none');
    return round.quizSettings?.mode !== 'none' && round.quizSettings?.frequency !== 'final';
  });
  readonly canToggleAutoAdvance = computed(() => this.phase() === 'active' && !!this.current()?.quizSettings?.autoAdvance && !this.finalGroupRound());
  readonly canPublish = computed(() => this.phase() === 'active' && (!this.currentId() || !!this.current()?.closedAt));
  readonly displayedId = computed(() => this.detail() === 'round' ? this.viewId() || this.currentId() : null);
  readonly displayed = computed<PublishedActivity | null>(() => this.published()[this.displayedId() ?? ''] ?? null);
  readonly displayEnded = computed(() => {
    const round = this.displayed();
    return !!round && resultDisplayEnded(round);
  });
  readonly editedWords = signal(false);
  readonly reissueSource = computed(() => this.published()[this.displayed()?.reissuedFrom ?? '']);
  readonly selectedDraft = computed<RoomDraft | null>(() => this.drafts()[this.draftId() ?? ''] ?? null);
  readonly canEditDraft = computed(() => {
    const id = this.draftId();
    return this.detail() === 'edit' && (id ? !!this.selectedDraft() && !this.used().has(id) : this.phase() !== 'ended');
  });
  // Viewing the original question does not subscribe to student replies or grades.
  readonly editorForm = computed(() => this.detail() === 'published' ? this.published()[this.viewId() ?? '']?.form : undefined);
  private sourceFor(id: string, live: PublicQuestion) {
    const draft = this.drafts()[id]?.question;
    return draft && questionWithLiveOptions(draft, live);
  }
  readonly editorItems = computed(() => {
    if (this.detail() === 'edit') {
      const id = this.draftId();
      const question = this.selectedDraft()?.question;
      if (id && !question) return [];
      return [{id: id ?? '', question, canCopy: !!question}];
    }
    const id = this.viewId();
    if (this.detail() !== 'published' || !id) return [];
    const round = this.published()[id];
    if (!round) return [];
    return activityQuestions(round, id).map(item => {
      const source = this.sourceFor(item.id, item.question);
      return {id: item.id, question: source ?? item.question, canCopy: !!source};
    });
  });
  readonly detailTitle = computed(() => {
    if (this.detail() === 'edit' && this.canEditDraft()) return this.draftId() ? '編輯題目' : '新增題目';
    if (this.detail() === 'round') return this.displayed()?.form ? '表單與回覆' : '題目與回覆';
    return '題目';
  });
  readonly answerDisplay=signal<SharedAnswer|null>(null);
  readonly answerHistory=signal<SavedAnswer[]>([]);
  readonly floor=signal<QuestionFloor|null>(null);
  readonly followUps=signal<AudienceQuestions>({});
  readonly sameFloor=sameFloor;

  toggleFloor(target:QuestionFloor) {
    const open=!sameFloor(this.floor(),target);
    return this.run(async()=>{
      await setFloor(this.database(),this.roomId(),target,open);
      if (open && this.published()[target.round]?.form) this.setExpanded(target.round,true);
    });
  }

  private readonly answers = new Map<string,boolean>();
  private answerScope(id:string,question:string) {
    return id===this.currentId() && !this.leaderboardShared() ? undefined : question;
  }
  reveal(id:string,question:string) {
    const round = this.published()[id], scope = this.answerScope(id,question);
    if (!round?.closedAt) return false;
    const showing = !scope ? !this.replay() && !resultDisplayEnded(round) && !!(round.result || round.formResult)
      : this.replay()?.info.round===id && this.replay()?.info.question===scope;
    const preferred = this.answers.get([id,round.closedAt,scope].join('/'));
    return !showing && preferred!==undefined ? preferred : answerPreference(round,scope);
  }
  changeReveal(id:string,question:string,showing:boolean,checkbox:HTMLInputElement) {
    const round = this.published()[id], scope=this.answerScope(id,question);
    if (!round?.closedAt) return;
    const key = [id,round.closedAt,scope].join('/'), checked=checkbox.checked;
    if (!showing) { this.answers.set(key,checked); return; }
    return this.run(async()=>{
      try {
        await setResultAnswers(this.database(),this.roomId(),id,round.closedAt!,checked,scope);
        this.answers.delete(key);
      } catch (e) {
        checkbox.checked=!checked;
        throw e;
      }
    });
  }
  readonly selectedQuestion:Partial<Record<string,number>> = {};
  readonly expandedRows = signal<Partial<Record<string,boolean>>>({});
  readonly hideClosed = signal(false);
  // A different room, dialog or revision of the question list needs a fresh confirmation.
  readonly confirmingRemoval = linkedSignal({
    source: () => [this.roomId(), this.phase(), this.detail(), this.quizSetup(), this.expandedRows(), this.hideClosed(), this.drafts(), this.published(), this.groups()],
    computation: (): string | null => null
  });
  setExpanded(id:string,expanded:boolean) {
    this.expandedRows.update(rows=>({...rows,[id]:expanded}));
  }
  presenting(id:string,visible:boolean) {
    const review = this.replay();
    return review ? review.info.round === id : visible && this.currentId() === id && !this.leaderboardShared() && this.phase() === 'active';
  }
  classVisible(activity:PublishedActivity,id:string,question:string) {
    const review=this.replay()?.info;
    if (review && (review.round !== id || review.question !== question)) return false;
    if (!review && (this.currentId()!==id || this.leaderboardShared() || resultDisplayEnded(activity) || !(activity.result || activity.formResult))) return false;
    const options=displayOptionsFor(this.roomDisplay(),review);
    return options.screenClass || options.phoneClass;
  }
  readonly rows = computed(() => {
    const pending = this.queue().map(item => ({id: item.id, title: item.question.prompt,
      closed: false, closedAt:undefined, items:[], visible:false, hasKey:false,
      caption: this.labels[item.question.kind], status: '待發布', published: false, open: false, reopened: false, reissued: false,
      canUseSpeedScoring: !!competitionCopy(item.question)}));
    const published = publishedInOrder(this.published()).map(([id, round]) => {
      const questions = activityQuestions(round, id);
      const closed = !!round.closedAt || this.phase() === 'ended';
      const current = id === this.currentId() && !round.closedAt && this.phase() === 'active';
      const items = questions.flatMap(({id,question},index)=>{
        const source = this.sourceFor(id, question);
        return source ? [{id,question,source,label:(index+1)+' · '+source.prompt}] : [];
      });
      return {id, title: round.form?.title ?? round.question?.prompt,
        closed, closedAt:round.closedAt,
        items,
        visible:!!(round.result || round.formResult) && !resultDisplayEnded(round), hasKey:items.some(v=>!!v.source.correct),
        caption: round.speedScoring ? (round.quizGroup ? '組內第 ' + round.quizGroup.number + '/' + round.quizGroup.total : '限時競答') + ' · ' + round.question.seconds + ' 秒' : round.form ? '表單 · ' + questions.length + ' 題' : this.labels[questions[0].question.kind],
        status: current ? '作答中' : closed ? '已收題' : '已發布',
        published: true, open: current,
        reopened: !!round.resumedAt, reissued: !!round.reissuedFrom, canUseSpeedScoring: false};
    });
    return [...published, ...pending];
  });
  readonly blocks = computed(() => {
    const rows = this.rows().map((row, i) => ({...row, number: i + 1}));
    const byId = new Map(rows.map(row => [row.id, row]));
    const grouped = new Set<string>();
    const groups = this.groupRows().map(group => {
      const items = orderedQuizItems(group).map(item => {
        grouped.add(item.id);
        return {...item, row: byId.get(item.id), number: 0};
      });
      const first = items.find(item => item.row?.published)?.row;
      return {id: group.id, group, items, row: null, issued: !!first,
        position: first?.number ?? (group.afterOrder ?? Number.MAX_SAFE_INTEGER) + 0.5};
    });
    const singles = rows.filter(row => !grouped.has(row.id)).map(row => ({
      id: row.id, group: null, items: [], row, issued: row.published,
      position: row.published ? row.number : this.drafts()[row.id].order
    }));
    const blocks = [...groups, ...singles].sort((a,b) => Number(b.issued) - Number(a.issued) || a.position - b.position ||
      (a.group?.createdAt ?? 0) - (b.group?.createdAt ?? 0) || a.id.localeCompare(b.id));
    // Issued numbers always follow the actual publication sequence, including the projector.
    let next = rows.filter(row => row.published).length;
    for (const block of blocks) {
      if (block.row && !block.issued) block.row.number = ++next;
      for (const item of block.items) {
        if (!item.row) item.number = ++next;
      }
    }
    return blocks;
  });
  readonly closedCount = computed(() => this.rows().filter(row => row.closed).length);
  readonly visibleBlocks = computed(() => {
    const blocks = this.blocks();
    if (!this.hideClosed()) return blocks;
    // Filter after numbering so the teacher and projector keep the same question numbers.
    return blocks.map(block => block.group
      ? {...block, items: block.items.filter(item => !item.row?.closed)}
      : block
    ).filter(block => block.row ? !block.row.closed : block.items.length > 0);
  });
  readonly grades = signal<TeacherGrades>({});
  readonly reviews = signal<Record<string, Record<string, ScoreReview>>>({});
  async mark(questionId:string, uid:string, receivedAt:number, score:number, max:number, step:ScoreStep = 1) {
    const round = this.displayedId();
    const closedAt = this.displayed()?.closedAt;
    if (!round || !closedAt) return;
    const db=this.database(), room=this.roomId();
    await this.run(async () => {
      if (!validScore(score,max,step)) throw new Error('請填寫 0 至 ' + max + ' 分，評分精度為「' + precisionLabel(step) + '」。');
      const previous = this.grades()[questionId]?.[uid];
      if (previous?.receivedAt === receivedAt && previous.score === score) return;
      await set(ref(db,gradePath(room,round)+'/'+questionId+'/'+uid),{score,receivedAt,source:'teacher'});
      await refreshPublishedScores(db,room,round,questionId,closedAt);
      this.message.set('已儲存評分並通知本人。');
    },this.dialogError);
  }
  readonly submissionCount = computed(() => Object.keys(this.replies()).length);
  readonly feedbackCapabilities = feedbackCapabilities;
  readonly canShowcase = canShowcase;
  private readonly activeShowcase = signal<AnswerShowcase | null>(null);
  readonly showcase = computed(()=>{
    const display = this.activeShowcase(), review = this.replay()?.info;
    if (!display || this.phase()!=='active' || display.closedAt !== this.published()[display.activityId]?.closedAt) return null;
    if (display.during) return display.during === this.currentId() ? display : null;
    if (display.replay) return review?.round===display.activityId && review.question===display.questionId ? display : null;
    return display.activityId===this.currentId() ? display : null;
  });

  private answerLines(round:PublishedActivity, item:ReturnType<typeof activityQuestions>[number],
    replies:ReturnType<typeof repliesToQuestion>, grades:TeacherGrades, reviews:Record<string,Record<string,ScoreReview>> = {}) {
    const names = new Map(this.members().map(member => [member.uid, member]));
    const source = this.sourceFor(item.id, item.question);
    return Object.entries(replies).map(([id, reply]) => ({
      id, receivedAt: reply.receivedAt, raw: reply.value,
      gradeLabel: grades[item.id]?.[id]?.receivedAt === reply.receivedAt ? gradeLabel(grades[item.id][id]) : undefined,
      review: reviews[item.id]?.[id]?.receivedAt === reply.receivedAt ? reviews[item.id][id] : undefined,
      drawing: item.question.kind === 'drawing' && answerText(item.question,reply.value) === '繪圖作品' ? decodeFields(reply.value) : undefined,
      details: replyDetails(item.question,reply),
      name: (names.get(id)?.label ?? '參與者') + (names.get(id)?.displayCode ? ' _' + names.get(id)!.displayCode : ''),
      displayName: showcaseName(names.get(id)?.label),
      value: item.question.spec ? answerText(item.question,reply.value) : item.question.kind === 'rating' ? (item.question.options?.[reply.value] ?? reply.value) + ' ' + ratingUnit(item.question)
        : item.question.kind === 'checkin' ? '已簽到' : optionLabel(item.question, reply.value),
      score: round.quizSettings?.mode === 'none' ? undefined : round.speedScoring && source?.correct
        ? speedQuizPoints(source.correct, reply, round.openedAt, round.question, round.closedAt, round.quizSettings)
        : source?.correct ? grade(item.question,reply.value,source.correct,source.points!)
        : grades[item.id]?.[id]?.receivedAt === reply.receivedAt ? grades[item.id][id].score : undefined
    }));
  }

  readonly loadShowcase = async ({room,round,question,closedAt}:ScoreTarget) => {
    const activity = this.published()[round];
    const item = activity && activityQuestions(activity,round).find(q=>q.id===question);
    if (!item || activity.closedAt !== closedAt) throw new Error('題目已變更。');
    const [answers,grades] = await Promise.all([get(ref(this.database(),repliesPath(room,round))),
      get(ref(this.database(),gradePath(room,round)))]);
    return this.answerLines(activity,item,repliesToQuestion(answers.val() ?? {},question,item.question),grades.val() ?? {});
  };

  present(id:string,question:string,showcase?:ShowcaseSelection) {
    const activity=this.published()[id], closedAt=activity?.closedAt;
    const source=this.drafts()[question]?.question;
    if (!closedAt || !source || this.phase()!=='active') return;
    const room=this.roomId(), scope=this.answerScope(id,question);
    const replay=scope ? replaySelection({room,round:id,question,closedAt},feedbackCapabilities(source)) : undefined;
    const edits=this.displayedId()===id && this.editedWords() ? this.wordEdits() : undefined;
    return this.run(async()=>{
      await presentActivityResult(this.database(),room,id,{
        presentation:{question,closedAt,showcase}, replay, edits, references:this.references.forRound(id,closedAt), revealAnswer:this.reveal(id,question)
      });
      this.answers.delete([id,closedAt,scope].join('/'));
      if (edits) this.editedWords.set(false);
      this.selectedQuestion[id]=activityQuestions(activity,id).findIndex(q=>q.id===question);
    });
  }

  updateShowcase(action: 'stop' | 'phones' | 'screen' | 'hideNames') {
    const id = this.showcase()?.id;
    if (id) return this.run(() => changeShowcase(this.database(), this.roomId(), id, action));
    return Promise.resolve();
  }
  readonly wordEdits = signal<WordEdits>({});
  readonly rawWords = signal(false);

  editWord(id: string, word: string, replacement: string) {
    this.editedWords.set(true);
    this.wordEdits.update(edits => ({...edits,[id]:new Map(edits[id]).set(word,replacement.trim())}));
    this.rawWords.set(false);
  }

  readonly displayedQuestions = computed(() => {
    const round = this.displayed();
    if (!round) return [];
    return activityQuestions(round, this.displayedId() ?? '').map(item => {
      const source = this.sourceFor(item.id, item.question);
      const replies = repliesToQuestion(this.replies(), item.id, item.question);
      const released = round.form ? round.formResult?.questions[item.id] : round.result;
      const result = item.question.kind === 'cloud'
        ? summarizeReplies(item.question,replies,false,this.submissionCount(),undefined,this.rawWords() ? undefined : this.wordEdits()[item.id])
        : released ?? summarizeReplies(item.question, replies, false, this.submissionCount());
      if (released?.reference && item.question.kind==='cloud') result.reference=released.reference;
      const scores = source?.manualPoints && round.closedAt
        ? scoreDistribution(source.manualPoints,round.closedAt,responseVersions(replies),this.grades()[item.id],source.scoreStep) : undefined;
      return {
        ...item,
        manualPoints:source?.manualPoints,
        source, directScore:source?.ai?.directScore,
        hasPersonalResult: !!source && feedbackCapabilities(source).individualFeedback,
        frequencies: privateFrequencies(item.question,Object.values(replies).map(r => r.value)),
        result:scores ? {...result,scoreDistribution:scores} : result,
        lines: this.answerLines(round,item,replies,this.grades(),this.reviews())
      };
    });
  });
  readonly hasQuiz = computed(() => this.displayedQuestions().some(item => !!this.drafts()[item.id]?.question.correct));
  formTitle = '課堂表單';
  formSeconds = 0;

  private readonly replayInfo = signal<Replay | null>(null);
  readonly replay = computed(() => {
    const info = this.replayInfo();
    return info && this.phase() === 'active' ? resolveReplay(info, this.published()[info.round]) : null;
  });
  readonly timedDuringReplay = computed(() => {
    const current = this.current();
    return current && !current.closedAt && !!(current.form?.seconds || current.question?.seconds);
  });
  stopReplay() {
    return this.run(()=>endReplay(this.database(),this.roomId()));
  }
  readonly feedback = signal<FeedbackProgress | null>(null);
  readonly ai = inject(SCORE_STORE).ai;
  // Keep the teacher's running task on its original round even after projection moves on.
  readonly taskRound = computed(() => {
    const target = this.ai.target();
    if (!target || target.room !== this.roomId() || this.phase() !== 'active' ||
        this.published()[target.round]?.closedAt !== target.closedAt) return null;
    const projection = this.feedback();
    if (!this.ai.busy() && projection?.activityId === target.round && this.ai.counts() &&
        projection.taskId !== this.ai.counts()?.taskId) return null;
    return target.round;
  });


  constructor() {
    effect(onCleanup => {
      this.activeShowcase.set(null);
      if (this.phase() === 'active') {
        onCleanup(watchShowcase(this.database(),this.roomId(),true,display=>this.activeShowcase.set(display)));
      }
    });
    effect(onCleanup => {
      const id = this.currentId(), current = this.current();
      if (!id || !current?.trackResponses || current.closedAt || this.phase() !== 'active' || !this.connected()) return;
      onCleanup(shareOnlineProgress(this.database(), this.roomId(), id, error => {
        if (this.currentId() === id && !this.current()?.closedAt) this.report(error);
      }));
    });
    // Only the room owner aggregates structured replies. Clients receive counts, never peers' answers.
    effect(onCleanup => {
      const id = this.currentId(), current = this.current();
      if (!id || !current || current.closedAt || current.speedScoring || this.phase() !== 'active' ||
          !this.connected() || !this.optionCountsEnabled()) return;
      const choices = activityQuestions(current,id).filter(q => choiceFormats.includes(q.question.kind));
      if (!choices.length) return;
      const db = this.database(), room = this.roomId();
      let pending: ReturnType<typeof setTimeout> | undefined;
      const stop = watchReplies(db,room,id,replies => {
        clearTimeout(pending);
        pending = setTimeout(() => {
          const totals = Object.fromEntries(choices.map(({id:key,question}) => {
            const values = Object.values(repliesToQuestion(replies,key,question)).map(r => r.value);
            const summary = summarizeFormat(question,values);
            return [key,{total:values.length,counts:summary?.rows.map(row => row.count) ?? question.spec!.items!.map(() => 0)}];
          }));
          void set(ref(db,roomPath(room)+'/formatCounts/'+id),totals).catch(error => {
            if (this.currentId() === id && !this.current()?.closedAt && this.optionCountsEnabled()) this.report(error);
          });
        },150);
      },this.report);
      onCleanup(() => { stop(); clearTimeout(pending); });
    });
    effect(onCleanup => {
      this.feedback.set(null);
      const id = this.currentId();
      const closedAt = this.current()?.closedAt;
      if (this.phase() !== 'active' || !id || !closedAt) return;
      onCleanup(watchFeedbackProgress(this.database(), this.roomId(), id, closedAt, progress => this.feedback.set(progress)));
    });
    effect(onCleanup => {
      const db = this.database();
      const roomId = this.roomId();
      this.replayInfo.set(null);
      this.answers.clear();
      this.expandedRows.set({});
      this.hideClosed.set(false);
      this.answerDisplay.set(null);
      this.answerHistory.set([]);
      onCleanup(watchAnswer(db,roomId,answer=>this.answerDisplay.set(answer)));
      onCleanup(onValue(ref(db,answerHistoryPath(roomId)),snap=>this.answerHistory.set(Object.values(snap.val() ?? {})),this.report));
      this.floor.set(null);
      this.followUps.set({});
      onCleanup(watchFloor(db,roomId,value=>this.floor.set(value)));
      onCleanup(onValue(ref(db,questionsPath(roomId)),snap=>this.followUps.set(snap.val() ?? {}),this.report));
      onCleanup(onValue(ref(db,roomPath(roomId)+'/feedbackReplay'),snap=>this.replayInfo.set(snap.val()),()=>this.replayInfo.set(null)));
      this.drafts.set({});
      this.groups.set({});
      this.published.set({});
      this.currentId.set(null);
      this.leaderboard.set(null);
      this.serverOffset.set(null);
      this.pausedFor.set(undefined);
      this.roomDisplay.set(defaultDisplay);
      this.optionCountsEnabled.set(undefined);
      this.viewId.set(null);
      this.detail.set(null);
      this.error.set('');
      const stop = [
        watchRoomDrafts(db, roomId, data => this.drafts.set(data), this.report),
        watchQuizGroups(db, roomId, groups => this.groups.set(groups), this.report),
        watchPublishedActivities(db, roomId, data => this.published.set(data), this.report),
        watchCurrentActivityId(db, roomId, id => this.currentId.set(id), this.report),
        watchResultVisibility(db, roomId, display => this.roomDisplay.set(display)),
        watchOptionVisibility(db, roomId, visible => this.optionCountsEnabled.set(visible), this.report),
        watchSpeedLeaderboard(db, roomId, board => this.leaderboard.set(board), this.report),
        onValue(ref(db, roomPath(roomId) + '/speedAdvancePausedFor'), snap => this.pausedFor.set(snap.val()), this.report),
        watchServerOffset(db, offset => this.serverOffset.set(offset))
      ];
      onCleanup(() => stop.forEach(unsubscribe => unsubscribe()));
    });
    effect(onCleanup => {
      this.wordEdits.set({});
      this.editedWords.set(false);
      this.rawWords.set(false);
      this.grades.set({});
      this.reviews.set({});
      if (this.displayedId()) onCleanup(onValue(ref(this.database(),gradePath(this.roomId(),this.displayedId()!)),
        snap => this.grades.set(snap.val() ?? {}), () => this.grades.set({})));
      this.replies.set({});
      const id = this.displayedId();
      if (id) onCleanup(onValue(ref(this.database(),roomPath(this.roomId())+'/wordEdits/'+id), snap => {
        if (!snap.exists()) return;
        try {
          this.wordEdits.set(parseWordEdits(snap.val()));
        } catch { this.dialogError.set('無法載入文字雲整理紀錄。'); }
      }, () => this.wordEdits.set({})));
      if (id) onCleanup(onValue(ref(this.database(), reviewPath(this.roomId(),id)),
        snap => this.reviews.set(snap.val() ?? {}), () => this.reviews.set({})));
      if (id) onCleanup(watchReplies(this.database(), this.roomId(), id, value => this.replies.set(value), this.report));
    });
    effect(() => {
      const room = this.roomId(), phase = this.phase(), id = this.currentId();
      const round = phase === 'ended' ? lastQuiz(this.published()) : this.current();
      if (!this.connected() || !round?.speedScoring || (phase !== 'ended' && (phase !== 'active' || !id || !round.closedAt))) return;
      void publishSpeedLeaderboard(this.database(), room, phase === 'ended' ? null : id, true).catch(reason => {
        if (room === this.roomId() && phase === this.phase() && id === this.currentId()) this.report(reason);
      });
    });
    effect(onCleanup => {
      const id = this.currentId(), round = this.current(), config = round?.quizSettings;
      if (!id || !config?.autoAdvance || !round?.closedAt || this.pausedFor() === undefined || this.pausedFor() === id ||
        this.phase() !== 'active' || this.locked() || round.hiddenResultForClose === round.closedAt) return;
      const db = this.database(), roomId = this.roomId();
      const failed = (e: unknown) => { if (roomId === this.roomId() && this.currentId() === id && this.pausedFor() !== id) this.report(e); };
      if (!round.result) {
        void publishActivityResult(db, roomId, id, true).catch(failed);
        return;
      }
      const group = round.quizGroup ? this.groups()[round.quizGroup.id] : null;
      const next = round.quizGroup ? group && quizGroupProgress(group, this.published()).next :
        this.queue().find(q => q.order > this.drafts()[id]?.order);
      const offset = this.serverOffset();
      const start = roomPath(roomId) + '/published/' + id + '/result/advanceStartedAt';
      if (!next || !isQuizQuestion(next.question)) {
        if (round.result.advanceStartedAt) void set(ref(db, start), null).catch(failed);
        return;
      }
      if (offset === null) return;
      if (!round.result.advanceStartedAt) {
        void set(ref(db, start), serverTimestamp()).catch(failed);
        return;
      }
      const deadline = round.result.advanceStartedAt + quizAdvanceSeconds(config) * 1000;
      const timer = setTimeout(() => {
        const publish = group && round.quizGroup ? publishQuizGroupItem(db, roomId, round.quizGroup.id, group, next.id, id) :
          publishActivity(db, roomId, next.id, {...config, seconds: next.question.seconds || config.seconds}, id);
        void publish.catch(failed);
      }, Math.max(0, deadline - Date.now() - offset));
      onCleanup(() => clearTimeout(timer));
    });
    effect(onCleanup => {
      const id = this.currentId();
      const round = this.current();
      const offset = this.serverOffset();
      if (!id || !round?.speedScoring || round.closedAt || this.phase() !== 'active' || !this.connected() || offset === null) return;
      const db = this.database();
      const roomId = this.roomId();
      const deadline = round.openedAt + round.question.seconds * 1000;
      const timer = setTimeout(() => {
        void closeActivity(db, roomId, id, deadline).catch(reason => {
          if (this.roomId() === roomId && this.currentId() === id && this.phase() === 'active') this.report(reason);
        });
      }, Math.max(0, deadline - Date.now() - offset) + 350);
      onCleanup(() => clearTimeout(timer));
    });
  }

  async toggleAutoAdvance(): Promise<void> {
    const id = this.currentId();
    if (!id) return;
    const change: Record<string, string | null> = {speedAdvancePausedFor: this.pausedFor() === id ? null : id};
    if (this.leaderboardShared() && this.pausedFor() === id) change['speedLeaderboard'] = null;
    if (this.current()?.result?.advanceStartedAt) change['published/' + id + '/result/advanceStartedAt'] = null;
    await this.run(() => update(ref(this.database(), roomPath(this.roomId())), change));
  }

  async addFromSet(picked: PickedQuestion[], dialog: HTMLDialogElement): Promise<void> {
    await this.run(async () => {
      await bringQuestionsIntoRoom(this.database(), this.roomId(), picked.map(q => ({
        ...q,notes:{...q.notes,courseInstructions:this.courseInstructions()}
      })));
      this.message.set('已把 ' + picked.length + ' 題加入待發布清單。');
      dialog.close();
    }, this.dialogError);
  }

  openDetails(dialog: HTMLDialogElement, view: DetailView, id: string | null = null): void {
    const draft = view === 'edit';
    this.detail.set(view);
    this.draftId.set(draft ? id : null);
    this.viewId.set(draft ? null : id);
    this.message.set('');
    this.dialogError.set('');
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  closeDetails(): void {
    this.detail.set(null);
    this.draftId.set(null);
    this.viewId.set(null);
  }

  async save(question: Question, dialog: HTMLDialogElement): Promise<void> {
    if (this.detail() !== 'edit' || !this.canEditDraft()) return;
    await this.run(async () => {
      const id = this.draftId() ?? undefined;
      const order = (id ? this.drafts()[id]?.order : undefined) ?? ((this.list().at(-1)?.order ?? -1) + 1);
      const savedId = id ?? newActivityId();
      if (!id && this.courseInstructions()) question.notes = {...question.notes,courseInstructions:this.courseInstructions()};
      await saveRoomDraft(this.database(), this.roomId(), {order, question}, savedId);
      dialog.close();
    });
  }

  async removeQuiz(id: string, saveId: string): Promise<void> {
    this.confirmingRemoval.set(null);
    const group = this.groupRows().find(g => g.id === id);
    if (!group || group.issued || group.saveId !== saveId || this.phase() === 'ended') return;
    await this.run(() => deleteQuizGroup(this.database(), this.roomId(), id, saveId));
  }

  async remove(id: string, dialog?: HTMLDialogElement, groupId?: string): Promise<void> {
    if (this.phase() === 'ended') return;
    await this.run(async () => {
      this.confirmingRemoval.set(null);
      if (groupId) {
        const group = this.groupRows().find(g => g.id === groupId);
        if (!group || group.issued || group.total <= 1 || !group.items[id]) return;
        const remaining = orderedQuizItems(group).filter(item => item.id !== id);
        const updated = makeQuizGroup(group.title, group.settings, remaining, group.revision + 1);
        await saveQuizGroup(this.database(), this.roomId(), groupId, updated);
        return;
      }
      if (!this.queue().some(item => item.id === id)) return;
      await deleteRoomDraft(this.database(), this.roomId(), id);
      dialog?.close();
    });
  }

  async move(id: string, offset: number): Promise<void> {
    await this.run(async () => {
      const list = [...this.queue()];
      const index = list.findIndex(item => item.id === id);
      const target = index + offset;
      if (index < 0 || target < 0 || target >= list.length) return;
      [list[index], list[target]] = [list[target], list[index]];
      const lastPublishedOrder = this.list().filter(item => this.used().has(item.id)).at(-1)?.order ?? -1;
      await reorderRoomDrafts(this.database(), this.roomId(), list, lastPublishedOrder + 1);
    });
  }

  async answerQuestion(round:string,question:string,selection:string|SavedAnswer) {
    const closedAt=this.published()[round]?.closedAt;
    if (this.locked() || this.phase()!=='active' || !closedAt) return;
    const room=this.roomId();
    if (typeof selection==='string') {
      const original=this.currentId();
      let changed=false;
      const stop=watchDisplayChanges(this.database(),room,()=>{changed=true;});
      try {
        await this.ai.start({answer:{
          target:{room,round,question,closedAt},prompt:selection,
          canPresent:()=>!changed && this.roomId()===room && this.currentId()===original
        }});
      } finally { stop(); }
      return;
    }
    if (selection.round!==round || selection.question!==question || selection.closedAt!==closedAt) return;
    return this.run(()=>replaceRoomDisplay(this.database(),room,selection));
  }

  endAnswer(id:string) {
    return this.run(async()=>{await changeSharedAnswer(this.database(),this.roomId(),id,null);});
  }

  publishQuestion(prompt:string) {
    if (this.phase()!=='active' || !this.canPublish()) return;
    return this.run(async()=>{
      await publishAudienceQuestion(this.database(),this.roomId(),prompt,(this.list().at(-1)?.order ?? -1)+1,this.courseInstructions());
    });
  }

  async publish(id: string): Promise<void> {
    if (!this.canPublish() || !this.queue().some(item => item.id === id)) return;
    await this.run(() => publishActivity(this.database(), this.roomId(), id));
  }

  openQuiz(dialog: HTMLDialogElement, id = '', groupId = ''): void {
    this.editGroupId.set(groupId);
    this.quizSetup.set(id);
    dialog.showModal();
  }

  async nextInGroup(id: string): Promise<void> {
    const group = this.groupRows().find(row => row.id === id);
    if (!this.canPublish() || !group?.next) return;
    const nextId = group.next.id;
    await this.run(() => publishQuizGroupItem(this.database(), this.roomId(), id, group, nextId));
  }

  editForm(dialog: HTMLDialogElement): void {
    this.formSelection.set(this.queue().map(item => item.id));
    this.formTitle = '課堂表單';
    this.formSeconds = 0;
    this.dialogError.set('');
    dialog.showModal();
  }

  toggleForForm(id: string): void {
    this.formSelection.update(list => list.includes(id) ? list.filter(item => item !== id) : [...list, id]);
  }

  async publishForm(dialog: HTMLDialogElement): Promise<void> {
    if (!this.canPublish() || this.formSelection().length < 2) return;
    await this.run(async () => {
      await publishActivityForm(this.database(), this.roomId(), this.formSelection(), this.formTitle, this.formSeconds);
      this.viewId.set(null);
      dialog.close();
    }, this.dialogError);
  }

  async resume(id: string): Promise<void> {
    if (!this.canPublish()) return;
    await this.run(async () => {
      await reopenActivity(this.database(), this.roomId(), id);
      this.viewId.set(null);
      this.message.set('已重新開放，原回覆已保留。');
    });
  }

  async repeat(id: string, questionId?: string): Promise<void> {
    if (!this.canPublish()) return;
    await this.run(async () => {
      await republishActivity(this.database(), this.roomId(), id, questionId);
      this.viewId.set(null);
      this.message.set('已發布新輪次，所有人都能重新作答。');
    });
  }

  async close(): Promise<void> {
    const id = this.currentId();
    if (id) await this.run(() => closeActivity(this.database(), this.roomId(), id));
  }

  async hideLeaderboard(): Promise<void> {
    const board = this.leaderboard();
    if (board && this.leaderboardShared()) await this.run(() => hideSpeedLeaderboard(this.database(), this.roomId(), board));
  }

  async shareLeaderboard(): Promise<void> {
    const id = this.currentId();
    if (!id || !this.canShareLeaderboard()) return;
    await this.run(() => publishSpeedLeaderboard(this.database(), this.roomId(), id));
  }

  async endDisplay(id = this.displayedId()): Promise<void> {
    const round = this.published()[id ?? ''];
    if (!id || id !== this.currentId() || !round?.closedAt || this.phase() !== 'active') return;
    const {closedAt} = round;
    await this.run(() => endResultDisplay(this.database(), this.roomId(), id, closedAt));
  }

  private readonly report = (reason: unknown) => this.error.set(errorText(reason));

  private async run(action: () => Promise<void>, feedback = this.detail() ? this.dialogError : this.error): Promise<void> {
    if (this.locked()) return;
    const roomId = this.roomId();
    this.error.set('');
    this.dialogError.set('');
    this.message.set('');
    this.pending.set(true);
    try {
      await action();
    } catch (reason) {
      if (this.roomId() === roomId) feedback.set(errorText(reason));
    } finally {
      this.pending.set(false);
    }
  }
}
