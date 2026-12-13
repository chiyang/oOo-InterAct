import {optionLabel} from './activity-content';
import {questionResponse, repliesToQuestion, type ActivityResponse, type PublishedActivity} from './activity-session';
import {answerText, keyText} from './question-formats';
import type {ActivityRecords, speedStandings} from './room-report';
import {speedQuizPoints} from './speed-quiz';

export interface QuizReport {
  title: string;
  finalId: string;
  closedAt: number;
  rounds: Record<string, number>;
  rank?: number;
  score?: number;
  players: number;
}

// Use the full standings before applying the projector's limit or anonymous labels.
// The report only indexes rounds. Answers stay in the player's own replies and public results.
export function quizReports(source: ActivityRecords, finalId: string, entries: ReturnType<typeof speedStandings>['entries']) {
  const reports = new Map<string, QuizReport>();
  const final = source.published[finalId], group = final?.quizGroup;
  const closedAt = final?.closedAt ?? source.state.endedAt;
  if (!group || group.number !== group.total || !closedAt) return reports;
  const rounds: Record<string, number> = {};
  const participants = new Set<string>();
  for (const [id, round] of Object.entries(source.published)) {
    if (!round.speedScoring || round.quizGroup?.id !== group.id || !(round.closedAt ?? source.state.endedAt)) continue;
    rounds[id] = round.quizGroup.number;
    for (const uid of Object.keys(repliesToQuestion(source.replies[id] ?? {}, id, round.question))) participants.add(uid);
  }
  if (Object.keys(rounds).length !== group.total) return reports;
  const ranked = new Map(entries.map(entry => [entry.uid, entry]));
  for (const {uid} of source.members) {
    if (!participants.has(uid)) continue;
    const entry = ranked.get(uid);
    reports.set(uid, {
      title: group.title, finalId, closedAt, rounds, players: entries.length,
      ...(entry ? {rank: entry.rank, score: entry.score} : {})
    });
  }
  return reports;
}

export function quizReportRow(id: string, round: PublishedActivity, response: ActivityResponse | null) {
  if (!round.speedScoring) return null;
  const reply = response && questionResponse(response, id);
  const q = round.question, correct = round.result?.correct;
  const points = round.quizSettings?.mode === 'none' ? '不計分' :
    !reply ? '0' : !correct ? '—' :
    String(speedQuizPoints(correct, reply, round.openedAt, q, round.closedAt, round.quizSettings));
  return {
    prompt: q.prompt,
    answer: !reply ? '未作答' : q.kind === 'quiz' ? optionLabel(q, reply.value) : answerText(q, reply.value),
    correct: !correct ? '未公布' : q.kind === 'quiz' ? optionLabel(q, correct) : keyText(q, correct),
    seconds: reply ? ((reply.receivedAt - round.openedAt) / 1000).toFixed(2) : '—',
    points
  };
}
