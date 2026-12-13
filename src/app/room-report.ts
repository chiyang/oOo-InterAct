import {summarizeScores} from './report-scores';
import {answerText,grade} from './question-formats';
import {replyDetails, activityQuestions, activityStartedAt, publishedInOrder, repliesToQuestion, summarizeReplies, type PublishedActivity} from './activity-session';
import {activityLabels, questionType, questionTypeLabels, type ActivityKind} from './activity-content';
import type {readRoomRecords} from './rooms';
import {quizCredit, quizMaximum, speedQuizPoints} from './speed-quiz';

export type ActivityRecords = Pick<Awaited<ReturnType<typeof readRoomRecords>>, 'state' | 'members' | 'published' | 'drafts' | 'replies' | 'speedGrades' | 'teacherGrades'>;

export interface SpeedRank {
  rank: number;
  label: string;
  score: number;
  change?: number;
  streak?: number;
}

export function speedStandings(source: ActivityRecords, groupId?: string | null) {
  const totals = new Map<string, {score: number; answered: number; correct: number; streak: number; lastRound: number}>();
  const finished = Object.entries(source.published).flatMap(([id, activity]) => {
    const correct = source.drafts[id]?.question.correct;
    return activity.speedScoring && (groupId === undefined || (activity.quizGroup?.id ?? null) === groupId) &&
      correct && activity.quizSettings?.mode !== 'none' && (activity.closedAt || source.state.phase === 'ended')
      ? [{id, activity, correct}] : [];
  }).sort((a, b) => a.activity.openedAt - b.activity.openedAt || a.id.localeCompare(b.id));
  const previousRanks = new Map<string, number>();
  let rounds = 0;
  for (const {id, activity, correct} of finished) {
    if (rounds + 1 === finished.length) {
      let rank = 0, previous = -1;
      [...totals].sort((a, b) => b[1].score - a[1].score).forEach(([uid, row], index) => {
        if (row.score !== previous) rank = index + 1;
        previous = row.score;
        previousRanks.set(uid, rank);
      });
    }
    rounds++;
    for (const [uid, reply] of Object.entries(repliesToQuestion(source.replies[id] ?? {}, id, activity.question))) {
      const score = source.speedGrades?.[id]?.[uid] ?? speedQuizPoints(correct, reply, activity.openedAt, activity.question, activity.closedAt ?? source.state.endedAt, activity.quizSettings);
      const total = totals.get(uid) ?? {score: 0, answered: 0, correct: 0, streak: 0, lastRound: 0};
      total.score += score;
      total.answered++;
      const full = quizCredit(activity.question,reply.value,correct) === 1;
      if (full) total.correct++;
      total.streak = full ? 1 + (total.lastRound === rounds - 1 ? total.streak : 0) : 0;
      total.lastRound = rounds;
      totals.set(uid, total);
    }
  }

  const participants = source.members.flatMap(member => {
    const total = totals.get(member.uid);
    if (!total) return [];
    const label = member.label + (member.displayCode ? ' _' + member.displayCode : '');
    return [{uid: member.uid, label, ...total}];
  }).sort((a, b) => b.score - a.score || a.label.localeCompare(b.label) || a.uid.localeCompare(b.uid));
  let rank = 0;
  const entries = participants.map((participant, index) => {
    if (participant.score !== participants[index - 1]?.score) rank = index + 1;
    return {...participant, rank, streak: participant.lastRound === rounds ? participant.streak : 0,
      ...(previousRanks.has(participant.uid) ? {change: previousRanks.get(participant.uid)! - rank} : {})};
  });
  return {rounds, entries};
}

function questionCutoff(activity: PublishedActivity, endedAt?: number): number {
  const seconds = activity.form?.seconds ?? activity.question?.seconds ?? 0;
  const deadline = seconds ? activityStartedAt(activity) + seconds * 1000 : Infinity;
  return Math.min(deadline, activity.closedAt ?? Infinity, endedAt ?? Infinity);
}

export type CellStatus = 'correct' | 'partial' | 'wrong' | 'answered' | 'missing' | 'ineligible';
export const statusLabels: Record<CellStatus, string> = {
  correct: '答對', partial: '部分正確', wrong: '答錯', answered: '已回覆', missing: '未答', ineligible: '截止後加入'
};
export const filterLabels = {
  all: '全部活動', live: 'Live Quiz 限時競答', form: '多題問卷／表單', ...questionTypeLabels
};
export type ActivityFilter = keyof typeof filterLabels;
export interface AnswerCell {
  status: CellStatus;
  answer: string | null;
  value: string | null;
  seconds: number | null;
  receivedAt: number | null;
  score: number | null;
  credit?: number;
}

function ratio(count: number, total: number): number | null {
  return total ? count / total : null;
}
function average(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
function median(values: number[]): number | null {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return (ordered[middle] + ordered[Math.floor((ordered.length - 1) / 2)]) / 2;
}

function responseTimes(cells: AnswerCell[]) {
  const timed = cells.filter((c): c is AnswerCell & {seconds: number} => c.seconds !== null);
  const times = timed.map(c => c.seconds);
  const bands = [2, 5, 10, 20, 60, Infinity].map((upper, i, bounds) => {
    const lower = i ? bounds[i - 1] : 0;
    const bin = timed.filter(c => c.seconds >= lower && c.seconds < upper);
    return {label: upper === Infinity ? '60 秒以上' : lower + '–<' + upper + ' 秒', total: bin.length,
      correct: bin.filter(c => c.status === 'correct').length, wrong: bin.filter(c => c.status === 'wrong').length,
      partial: bin.filter(c => c.status === 'partial').length, answered: bin.filter(c => c.status === 'answered').length};
  });
  return {count: timed.length, mean: average(times), median: median(times), bands,
    correctMean: average(timed.filter(c => c.status === 'correct').map(c => c.seconds)),
    wrongMean: average(timed.filter(c => c.status === 'wrong').map(c => c.seconds))};
}

export function reportQuestions(source: ActivityRecords) {
  return publishedInOrder(source.published)
    .flatMap(([roundId, round]) => activityQuestions(round, roundId).map(({id, question}) => {
      const publishedResult = round.form ? round.formResult?.questions[id] : round.result;
      const settings = source.drafts[id]?.question ?? publishedResult;
      const correctKey = settings?.correct;
      const replies = repliesToQuestion(source.replies[roundId] ?? {}, id, question);
      const cutoff = questionCutoff(round, source.state.endedAt);
      const cells = new Map<string, AnswerCell>();
      for (const member of source.members) {
        const reply = replies[member.uid];
        const eligible = member.joinedAt <= cutoff || !!reply;
        const manual = source.teacherGrades?.[roundId]?.[id]?.[member.uid];
        const credit = round.speedScoring && reply && correctKey ? quizCredit(question,reply.value,correctKey) : undefined;
        const awarded = credit ?? (reply && correctKey ? grade(question,reply.value,correctKey,settings!.points!) : 0);
        const status: CellStatus = !eligible ? 'ineligible' : !reply ? 'missing' : !correctKey ? 'answered' :
          awarded === (round.speedScoring ? 1 : settings?.points) ? 'correct' : awarded > 0 ? 'partial' : 'wrong';
        // Legacy reopened rounds retain only the latest opening; an older reply may belong to an unknown window.
        const opening = reply?.windowOpenedAt ?? (round.resumedAt && reply && reply.receivedAt < round.resumedAt ? null : activityStartedAt(round));
        const seconds = round.form ? (typeof reply?.engagedMs === 'number' ? reply.engagedMs / 1000 : null) : reply && opening !== null && reply.receivedAt >= opening ? (reply.receivedAt - opening) / 1000 : null;
        const score = manual && manual.receivedAt === reply?.receivedAt ? manual.score : !correctKey || !eligible || !reply || round.quizSettings?.mode === 'none' ? null :
          round.speedScoring ? source.speedGrades?.[roundId]?.[member.uid] ?? speedQuizPoints(correctKey, reply, round.openedAt, question, round.closedAt ?? source.state.endedAt, round.quizSettings)
          : awarded;
        cells.set(member.uid, {status, seconds, score, ...(credit !== undefined ? {credit} : {}), value: question.kind === 'drawing' ? null : reply?.value ?? null, receivedAt: reply?.receivedAt ?? null,
          answer: reply ? answerText(question,reply.value) + replyDetails(question,reply) : null});
      }
      const maximum = round.speedScoring ? (round.quizSettings?.mode === 'none' ? undefined : quizMaximum(round.quizSettings))
        : source.drafts[id]?.question.manualPoints ?? (correctKey ? settings?.points : undefined);
      const scores = maximum ? summarizeScores([{maximum,cells}]) : null;
      const rows = [...cells.values()];
      const eligible = rows.filter(c => c.status !== 'ineligible').length;
      const result = summarizeReplies({...question, correct: correctKey, points: settings?.points}, replies, true, eligible,
        round.speedScoring ? quizMaximum(round.quizSettings) : settings?.points);
      if (publishedResult?.reference) result.reference = publishedResult.reference;
      const correct = correctKey ? rows.filter(row => row.status === 'correct').length : null;
      const partial = rows.filter(row => row.status === 'partial').length;
      const timing = responseTimes(rows);
      const options = Object.entries(question.options ?? {}).map(([key, label]) => ({key, label, count: result.counts?.[key] ?? 0}));
      const distractors = correctKey ? options.filter(o => o.key !== correctKey && o.count > 0).sort((a, b) => b.count - a.count) : [];
      const mostMissed = distractors.filter(o => o.count === distractors[0]?.count);
      return {key: roundId + '/' + id, roundId, id, question, formTitle: round.form?.title, speed: !!round.speedScoring,
        kindLabel: round.speedScoring ? '限時競答 · ' + (question.kind==='picture' ? '圖片多選題' : activityLabels[question.kind]) : activityLabels[question.kind], quizGroup: round.quizGroup, config: round.quizSettings, openedAt: round.openedAt,
        maximum, scores, timeLimit: round.form?.seconds ?? question.seconds, cells, result, graded: !!correctKey, correctKey, eligible, correct,
        unanswered: eligible - result.total, partial, wrong: correct === null ? null : result.total - correct - partial,
        accuracy: correct === null ? null : ratio(correct, result.total), completion: ratio(result.total, eligible),
        averageSeconds: timing.mean, timing, mostMissed};
    })).map((q, i) => ({...q, number: i + 1}));
}
export type ReportQuestion = ReturnType<typeof reportQuestions>[number];

export function roomReport(source: ActivityRecords, filter: ActivityFilter | ActivityKind = 'all', all = reportQuestions(source), groupId?: string) {
  const questions = all.filter(q => {
    if (groupId && q.quizGroup?.id !== groupId) return false;
    if (filter === 'all') return true;
    if (filter === 'form') return !!q.formTitle;
    if (filter === 'live') return q.speed;
    return !q.speed && (questionType(q.question.kind) === filter || q.question.kind === filter);
  });
  const graded = questions.filter(q => q.graded);
  const scoreGroups = [false,true].flatMap(speed => {
    const items = questions.filter(q=>q.speed===speed && q.maximum);
    return items.length ? [{speed, title:speed ? '競答分數' : '總體分數', ...summarizeScores(items)}] : [];
  });
  const participants = source.members.map(member => {
    const cells = questions.map(q => q.cells.get(member.uid)!);
    const answered = cells.filter(c => c.receivedAt !== null).length;
    const eligible = cells.filter(c => c.status !== 'ineligible').length;
    const correct = cells.filter(c => c.status === 'correct').length;
    const gradedAnswered = correct + cells.filter(c => c.status === 'wrong' || c.status === 'partial').length;
    return {uid: member.uid, label: member.label + (member.displayCode ? ' _' + member.displayCode : ''),
      answered, eligible, correct, gradedAnswered, gradedEligible: graded.filter(q => q.cells.get(member.uid)?.status !== 'ineligible').length,
      completion: ratio(answered, eligible), accuracy: ratio(correct, gradedAnswered),
      averageSeconds: average(cells.flatMap(c => c.seconds === null ? [] : [c.seconds]))};
  }).sort((a, b) => b.correct - a.correct || b.answered - a.answered || a.label.localeCompare(b.label, 'zh-Hant') || a.uid.localeCompare(b.uid));
  const replies = questions.reduce((n, q) => n + q.result.total, 0);
  const eligible = questions.reduce((n, q) => n + q.eligible, 0);
  const gradedAnswered = graded.reduce((n, q) => n + q.result.total, 0);
  const correct = graded.reduce((n, q) => n + (q.correct ?? 0), 0);
  const timed = questions.reduce((n, q) => n + q.timing.count, 0);
  const distribution = Array.from({length: graded.length + 1}, (_, correct) => ({correct, count: 0}));
  for (const person of participants) if (person.gradedEligible) distribution[person.correct].count++;
  const complete = participants.filter(p => graded.length > 1 && p.gradedAnswered === graded.length);
  const discrimination = new Map(graded.map(q => {
    // Corrected point-biserial: correlate binary item scores with the number correct on the other items.
    const x = complete.map(p => Number(q.cells.get(p.uid)?.status === 'correct'));
    const y = complete.map((p, i) => p.correct - x[i]);
    const mx = average(x) ?? 0, my = average(y) ?? 0;
    let covariance = 0, vx = 0, vy = 0;
    for (let i = 0; i < x.length; i++) {
      covariance += (x[i] - mx) * (y[i] - my);
      vx += (x[i] - mx) ** 2;
      vy += (y[i] - my) ** 2;
    }
    return [q.key, {n: complete.length, r: complete.length >= 3 && vx && vy ? covariance / Math.sqrt(vx * vy) : null}] as const;
  }));
  return {filter, scoreGroups, members: source.members.length, participating: participants.filter(p => p.answered > 0).length, replies, eligible, correct,
    gradedAnswered, gradedCount: graded.length, accuracy: ratio(correct, gradedAnswered), completion: ratio(replies, eligible), timed,
    averageSeconds: ratio(questions.reduce((n, q) => n + (q.averageSeconds ?? 0) * q.timing.count, 0), timed),
    distribution, participants, questions, discrimination, speed: speedStandings(source, groupId)};
}
export type SessionReport = ReturnType<typeof roomReport>;
