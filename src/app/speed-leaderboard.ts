import {get, onValue, ref, runTransaction, update, type Database} from 'firebase/database';
import {repliesToQuestion, resultDisplayEnded, type PublishedActivities, type PublishedActivity} from './activity-session';
import {quizReports, type QuizReport} from './quiz-report';
import {speedStandings, type SpeedRank} from './room-report';
import {aiAnswerPath, clearAnalysisChanges, clearShowcaseChanges, memberLabelMaxLength, readRoomSnapshot, roomPath} from './rooms';
import {defaultQuizSettings, speedQuizPoints} from './speed-quiz';

export interface SpeedLeaderboard {
  activityId?: string;
  cutoff: number;
  rounds: number;
  entries?: SpeedRank[];
  inline?: true;
  ceremony?: true;
  groupId?: string;
  groupTitle?: string;
  groupFinal?: true;
}

export function projectedRanking(entries: readonly SpeedRank[], ceremony = false) {
  const podium = ceremony ? [2, 1, 3].map(rank => {
    const tied = entries.filter(entry => entry.rank === rank);
    const streak = tied[0]?.streak;
    const streakLabel = streak && streak > 1 && tied.every(entry => entry.streak === streak)
      ? '連對 ' + streak + ' 題'
      : tied.filter(entry => (entry.streak ?? 0) > 1).map(entry => entry.label + '連對 ' + entry.streak + ' 題').join('、');
    return {rank, label: tied.map(entry => entry.label).join('、'), score: tied[0]?.score, streakLabel};
  }) : [];
  return {podium, rows: ceremony ? entries.filter(entry => entry.rank > 3) : entries};
}

const leaderboardPath = (roomId: string) => roomPath(roomId) + '/speedLeaderboard';

function lastQuizEntry(rounds: PublishedActivities, groupId?: string) {
  return Object.entries(rounds).filter(([, q]) => q.speedScoring && (!groupId || q.quizGroup?.id === groupId))
    .sort(([aId, a], [bId, b]) => a.openedAt - b.openedAt || aId.localeCompare(bId)).at(-1);
}

export function lastQuiz(rounds: PublishedActivities, groupId?: string) {
  return lastQuizEntry(rounds, groupId)?.[1];
}

export function watchSpeedLeaderboard(
  db: Database, roomId: string, receive: (value: SpeedLeaderboard | null) => void, error: (reason: Error) => void
) {
  return onValue(ref(db, leaderboardPath(roomId)), snap => receive(snap.val()), error);
}

export function leaderboardIsCurrent(
  board: SpeedLeaderboard, activityId?: string | null, activity?: PublishedActivity | null, endedAt?: number
): boolean {
  if (endedAt !== undefined) return !board.activityId && board.cutoff === endedAt;
  return !board.inline && !!activity?.speedScoring && board.activityId === activityId && board.cutoff === activity.closedAt;
}

function publicNames(source: Awaited<ReturnType<typeof readRoomSnapshot>>, anonymous: boolean) {
  return new Map([...source.members].sort((a, b) => a.joinedAt - b.joinedAt || a.uid.localeCompare(b.uid)).map((member, i) => {
    const alias = '學員 ' + (i + 1);
    const email = member.email?.slice(0, memberLabelMaxLength).toLowerCase();
    return [member.uid, anonymous || member.label.includes('@') || member.label.toLowerCase() === email ? alias : member.label + (member.displayCode ? '（' + alias + '）' : '')];
  }));
}

// The timer writes the exact deadline. A teacher's stop uses the server's current timestamp.
function closedByTimer(activity: PublishedActivity) {
  return !!activity.speedScoring && activity.closedAt === activity.openedAt + activity.question.seconds * 1000;
}

// Freeze cumulative scores at this round, even when an earlier result is shown again.
export async function resultLeaders(db: Database, roomId: string, id: string, activity: PublishedActivity) {
  const config = activity.quizSettings ?? defaultQuizSettings;
  if (!activity.speedScoring || config.mode === 'none' || config.frequency === 'off') return [];
  const final = activity.quizGroup && activity.quizGroup.number === activity.quizGroup.total;
  // Automatic finals use the dedicated board only.
  if (final && config.autoAdvance) return [];
  if (!final && config.frequency === 'final') return [];
  const source = await readRoomSnapshot(db, roomId);
  const published = Object.fromEntries(Object.entries(source.published).filter(([key, round]) =>
    round.openedAt < activity.openedAt || (round.openedAt === activity.openedAt && key.localeCompare(id) <= 0)));
  const {rounds, entries} = speedStandings({...source, published}, activity.quizGroup?.id ?? null);
  if (!final && config.frequency === 'three' && rounds % 3) return [];
  const names = publicNames(source, config.anonymous);
  return entries.slice(0, Math.min(10, config.limit || 10)).map(({uid, rank, score}) => ({rank, score, label: names.get(uid)!}));
}

export async function publishSpeedLeaderboard(db: Database, roomId: string, expectedActivity: string | null, automatic = false, finalGroupId?: string): Promise<void> {
  const source = await readRoomSnapshot(db, roomId);
  const id = expectedActivity ?? lastQuizEntry(source.published, finalGroupId)?.[0];
  if (!id) return;
  const activity = source.published[id];
  const group = activity?.quizGroup;
  const standings = speedStandings(source, group?.id ?? null);
  const reports: Record<string, QuizReport> = {};
  if (group && group.number === group.total) {
    for (const [uid, report] of quizReports(source, id, standings.entries)) {
      if (source.quizReports[uid]?.[group.id]?.closedAt !== report.closedAt) {
        reports[roomPath(roomId) + '/quizReports/' + uid + '/' + group.id] = report;
      }
    }
  }
  // Private delivery is independent of public ranking, even when the teacher moves on.
  await Promise.all([
    Object.keys(reports).length ? update(ref(db), reports) : undefined,
    publishBoard(db, roomId, expectedActivity, automatic, source, activity, standings)
  ]);
}

async function publishBoard(
  db: Database, roomId: string, expectedActivity: string | null, automatic: boolean,
  source: Awaited<ReturnType<typeof readRoomSnapshot>>, activity: PublishedActivity,
  {rounds, entries}: ReturnType<typeof speedStandings>
): Promise<void> {
  const cutoff = expectedActivity
    ? source.state.phase === 'active' && source.currentActivityId === expectedActivity && activity?.speedScoring && activity.closedAt
    : source.state.phase === 'ended' && source.state.endedAt;
  if (typeof cutoff !== 'number') throw new Error('請在競答收題後或結束房間後公布排名。');
  if (!activity) return;
  const group = activity.quizGroup;
  const groupFinal = !!group && (group.number === group.total || !expectedActivity);
  const config = activity?.quizSettings ?? defaultQuizSettings;
  const path = roomPath(roomId);
  const changes: Record<string, unknown> = {};
  // Only single-choice scores have an RTDB-verifiable cache. Multi-select scores are
  // derived from the locked answer, private key and server receipt time on every read.
  for (const [id, q] of Object.entries(source.published)) {
    if (!q.speedScoring || q.question.kind !== 'quiz' || q.quizSettings?.mode === 'none' || (!q.closedAt && source.state.phase !== 'ended')) continue;
    const correct = source.drafts[id]?.question.correct;
    if (!correct) continue;
    for (const [uid, reply] of Object.entries(repliesToQuestion(source.replies[id] ?? {}, id))) {
      if (source.speedGrades?.[id]?.[uid] === undefined) {
        changes[path + '/speedGrades/' + id + '/' + uid] = speedQuizPoints(correct, reply, q.openedAt, q.question, q.closedAt ?? source.state.endedAt, q.quizSettings);
      }
    }
  }
  const marker = expectedActivity ?? 'end-' + cutoff;
  // Only a timed finish in automatic mode takes over the projector for the final ranking.
  const autoPublish = groupFinal
    ? !!expectedActivity && config.autoAdvance && closedByTimer(activity)
    : config.frequency !== 'manual' && !(expectedActivity && config.frequency === 'three' && rounds % 3 !== 0);
  const skipAutomatic = automatic && (!autoPublish || source.speedAutoFor === marker || resultDisplayEnded(activity));
  if (!rounds || config.frequency === 'off' || skipAutomatic ||
      (expectedActivity && !groupFinal && (config.frequency === 'final' || config.mode === 'none'))) {
    if (Object.keys(changes).length) await update(ref(db), changes);
    return;
  }
  const names = publicNames(source, config.anonymous);
  const publicEntries = entries.slice(0, config.limit || entries.length).map(({uid, rank, score, change, streak}) =>
    ({rank, label: names.get(uid)!, score, ...(activity?.quizSettings ? {streak, ...(change === undefined ? {} : {change})} : {})}));
  // A full ranking replaces any earlier question still shown over the current round.
  if (expectedActivity && (!automatic || groupFinal)) Object.assign(changes, await clearShowcaseChanges(db, roomId));
  else Object.assign(changes, await clearAnalysisChanges(db, roomId));
  changes[aiAnswerPath(roomId)]=null;
  changes[leaderboardPath(roomId)] = {cutoff, rounds, ...(automatic && expectedActivity && !groupFinal && config.autoAdvance ? {inline: true} : {}), ...(expectedActivity ? {activityId: expectedActivity} : {}),
    ...(group ? {groupId: group.id, groupTitle: group.title} : {}), ...(groupFinal ? {groupFinal: true} : {}),
    ...((!expectedActivity || groupFinal) && activity.quizSettings && config.ceremony !== false ? {ceremony: true} : {}), ...(publicEntries.length ? {entries: publicEntries} : {})};
  if (automatic) changes[path + '/speedAutoFor'] = marker;
  if (!automatic && expectedActivity && config.autoAdvance && !groupFinal) {
    changes[path + '/speedAdvancePausedFor'] = expectedActivity;
    if (activity.result?.advanceStartedAt) changes[path + '/published/' + expectedActivity + '/result/advanceStartedAt'] = null;
  }
  await update(ref(db), changes);
}

export async function hideSpeedLeaderboard(db: Database, roomId: string, expected: SpeedLeaderboard): Promise<void> {
  const matches = (board: SpeedLeaderboard) => board.activityId === expected.activityId &&
    board.groupId === expected.groupId && board.cutoff === expected.cutoff;
  if (expected.groupFinal && expected.activityId) {
    const [snapshot, phase] = await Promise.all([
      get(ref(db, leaderboardPath(roomId))), get(ref(db, roomPath(roomId) + '/state/phase'))
    ]);
    const board: SpeedLeaderboard | null = snapshot.val();
    if (!board?.groupFinal || !matches(board)) return;
    if (phase.val() === 'active') {
      await update(ref(db), {
        [leaderboardPath(roomId)]: null,
        [roomPath(roomId) + '/published/' + expected.activityId + '/hiddenResultForClose']: expected.cutoff
      });
      return;
    }
  }
  await runTransaction(ref(db, leaderboardPath(roomId)), (board: SpeedLeaderboard | null) =>
    !board || matches(board) ? null : undefined,
    {applyLocally: false});
}
