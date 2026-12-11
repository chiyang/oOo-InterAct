import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {after, before, test} from 'node:test';
import {assertFails, assertSucceeds, initializeTestEnvironment} from '@firebase/rules-unit-testing';
import {get, goOffline, increment, onValue, ref, remove, serverTimestamp, set, update} from 'firebase/database';
import {bankPath, ratingOptions} from '../src/app/activity-content.ts';
import {
  closeActivity, endResultDisplay, publishActivity, publishActivityForm, publishActivityResult, reopenActivity, resultDisplayEnded,
  reviseActivityForm, submitActivityResponse
} from '../src/app/activity-session.ts';
import {saveBankQuestion, saveCategory, saveQuestionSet} from '../src/app/question-bank.ts';
import {createRoom, setOnlineVisibility, trackPresence} from '../src/app/rooms.ts';

const projectId = 'demo-classpulse-rules';
const [host, port] = (process.env.FIREBASE_DATABASE_EMULATOR_HOST ?? '127.0.0.1:9000').split(':');
let env;
let owner;
let visitor;
let student;
let publicDb;

const provider = name => ({firebase: {sign_in_provider: name}});
const google = email => ({...provider('google.com'), email, email_verified: true});
const ownerEmail = 'teacher@example.com';
const base = 'classPulse';

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    database: {host, port: Number(port), rules: await readFile(new URL('../database.rules.json', import.meta.url), 'utf8')}
  });
  await env.clearDatabase();
  await env.withSecurityRulesDisabled(context => set(ref(context.database(), base + '/ownerUid'), 'teacher'));
  owner = env.authenticatedContext('teacher', google(ownerEmail)).database();
  visitor = env.authenticatedContext('visitor', provider('anonymous')).database();
  student = env.authenticatedContext('student', google('student@example.com')).database();
  publicDb = env.unauthenticatedContext().database();
});

after(async () => {
  if (env) await env.cleanup();
});

function room(char, mode) {
  return {
    id: char.repeat(32),
    token: ({a: '1', b: '2', c: '3', d: '4', e: '5'})[char].repeat(32),
    title: 'Live room',
    mode
  };
}

const roomPath = room => base + '/rooms/' + room.id;
const invitePath = room => base + '/invites/' + room.token;
const seatPath = (room, uid) => roomPath(room) + '/members/' + uid;
const sheetArchivePath = room => roomPath(room) + '/sheetArchive';

function open(db, item) {
  const info = {title: item.title, mode: item.mode, createdAt: serverTimestamp(), ...(item.courseId ? {courseId: item.courseId} : {})};
  return update(ref(db), {
    [roomPath(item)]: {info, token: item.token, state: {phase: 'waiting'}},
    [base + '/roomIndex/' + item.id]: info,
    [invitePath(item)]: {roomId: item.id, title: item.title, mode: item.mode, expiresAt: Date.now() + 3600000}
  });
}

function join(db, room, uid, options = {}) {
  return update(ref(db), {
    [seatPath(room, uid)]: {label: 'Participant', invite: room.token, joinedAt: serverTimestamp(), progressCounted: true, ...options},
    [roomPath(room) + '/memberCount']: increment(1)
  });
}

function bindPresenceKey(db, item, uid, key) {
  return update(ref(db, roomPath(item)), {['presenceKeys/' + uid]: key, ['presenceOwners/' + key]: uid});
}

function waitForSeats(db, path, people, connections) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { stop(); reject(new Error('Timed out waiting for ' + people + ' online / ' + connections + ' connections')); }, 8000);
    const stop = onValue(ref(db, path), snap => {
      const seats = Object.values(snap.val() ?? {});
      if (seats.length !== people || seats.reduce((sum, seat) => sum + Object.keys(seat).length, 0) !== connections) return;
      clearTimeout(timer);
      resolve(snap);
      queueMicrotask(() => stop());
    }, reason => { clearTimeout(timer); reject(reason); });
  });
}

test('room creation, private ownership, invitation, own seat, presence and lifecycle', async () => {
  const item = room('a', 'visitor');
  const key = 'a'.repeat(32);
  const connection = roomPath(item) + '/onlineSeats/' + key + '/' + 'x'.repeat(20);
  await assertFails(open(student, item));
  await assertFails(set(ref(student, base + '/ownerUid'), 'student'));
  await assertSucceeds(open(owner, item));
  assert.equal((await assertSucceeds(get(ref(publicDb, invitePath(item))))).child('roomId').val(), item.id);
  await assertFails(get(ref(publicDb, base + '/invites')));
  await assertFails(get(ref(student, roomPath(item))));
  await assertFails(get(ref(visitor, roomPath(item) + '/state')));
  await assertFails(join(visitor, item, 'other'));
  await assertFails(join(visitor, item, 'visitor', {invite: '0'.repeat(32)}));
  await assertFails(join(visitor, item, 'visitor', {email: 'spoof@example.com'}));
  await assertSucceeds(join(visitor, item, 'visitor', {label: '第二組 🧪'}));
  const seat = await get(ref(owner, seatPath(item, 'visitor')));
  assert.equal(seat.child('label').val(), '第二組 🧪');
  assert.equal(seat.child('email').exists(), false);
  await assertFails(join(visitor, item, 'visitor'));
  await assertSucceeds(bindPresenceKey(visitor, item, 'visitor', key));
  await assertSucceeds(set(ref(visitor, connection), true));
  await assertFails(get(ref(visitor, roomPath(item) + '/members')));
  await assertFails(get(ref(visitor, sheetArchivePath(item))));
  await assertFails(update(ref(visitor, roomPath(item) + '/state'), {phase: 'active', startedAt: serverTimestamp()}));
  await assertSucceeds(update(ref(owner, roomPath(item) + '/state'), {phase: 'active', startedAt: serverTimestamp()}));
  assert.equal((await get(ref(visitor, roomPath(item) + '/state/phase'))).val(), 'active');
  await assertSucceeds(update(ref(owner, roomPath(item) + '/state'), {phase: 'ended', endedAt: serverTimestamp()}));
  assert.equal((await get(ref(visitor, roomPath(item) + '/state/phase'))).val(), 'ended');
  await assertSucceeds(get(ref(visitor, invitePath(item))));
  await assertFails(get(ref(publicDb, invitePath(item))));
  await assertFails(set(ref(visitor, connection), true));
  await assertSucceeds(remove(ref(visitor, connection)));
  await assertFails(update(ref(owner, roomPath(item) + '/state'), {phase: 'active', startedAt: serverTimestamp()}));
});

test('a named room requires verified Google identity and records the real email', async () => {
  const item = room('b', 'google');
  await assertSucceeds(open(owner, item));
  await assertFails(join(visitor, item, 'visitor'));
  await assertFails(join(student, item, 'student', {email: 'other@example.com'}));
  await assertSucceeds(join(student, item, 'student', {email: 'student@example.com'}));
  assert.equal((await get(ref(student, seatPath(item, 'student')))).child('email').val(), 'student@example.com');
});

test('online count has independent displays and counts one named member until their last connection leaves', async t => {
  const item = {id: '63'.repeat(16), token: 'f3'.repeat(16), mode: 'google', title: 'Attendance'};
  const path = roomPath(item);
  const seats = path + '/onlineSeats';
  const firstAccount = 'student@example.com';
  const secondDevice = env.authenticatedContext('student', google(firstAccount)).database();
  const other = env.authenticatedContext('another-student', google('another@example.com')).database();
  await open(owner, item);
  await join(student, item, 'student', {email: firstAccount});
  await join(other, item, 'another-student', {email: 'another@example.com'});
  await assertFails(get(ref(student, seats)));
  await assertFails(setOnlineVisibility(student, item.id, 'waiting', true));
  await setOnlineVisibility(owner, item.id, 'projection', true);
  await assertFails(get(ref(student, seats)));
  await setOnlineVisibility(owner, item.id, 'waiting', true);
  await setOnlineVisibility(owner, item.id, 'projection', false);
  assert.deepEqual((await get(ref(student, path + '/onlineVisibility'))).val(), {waiting: true, projection: false});
  await assertFails(get(ref(publicDb, seats)));
  await assertFails(get(ref(visitor, seats)));
  const errors = [];
  const stopFirst = trackPresence(student, item.id, 'student', reason => errors.push(reason));
  const stopSecond = trackPresence(secondDevice, item.id, 'student', reason => errors.push(reason));
  const stopOther = trackPresence(other, item.id, 'another-student', reason => errors.push(reason));
  t.after(() => { stopFirst(); stopSecond(); stopOther(); });
  const present = await waitForSeats(student, seats, 2, 3);
  const otherKey = (await get(ref(other, path + '/presenceKeys/another-student'))).val();
  assert.ok(Object.keys(present.val()).every(key => /^[a-f0-9]{32}$/.test(key)));
  await assertFails(get(ref(student, path + '/members')));
  await assertFails(get(ref(student, path + '/presenceOwners/' + otherKey)));
  await assertFails(get(ref(student, path + '/presenceKeys/another-student')));
  await assertFails(bindPresenceKey(student, item, 'student', 'c'.repeat(32)));
  await assertFails(set(ref(student, seats + '/' + otherKey + '/' + 'x'.repeat(20)), true));
  goOffline(secondDevice);
  await waitForSeats(student, seats, 2, 2);
  stopFirst();
  await waitForSeats(other, seats, 1, 1);
  await setOnlineVisibility(owner, item.id, 'waiting', false);
  await assertFails(get(ref(other, seats)));
  await setOnlineVisibility(owner, item.id, 'waiting', true);
  stopOther();
  await waitForSeats(student, seats, 0, 0);
  await update(ref(owner, path + '/state'), {phase: 'active', startedAt: serverTimestamp()});
  await assertFails(get(ref(student, seats)));
  assert.deepEqual(errors, []);
});

test('Courses can group rooms, with private and stable Drive folder and Sheets references', async () => {
  const courseId = 'a'.repeat(64);
  const course = base + '/courses/' + courseId;
  const folder = base + '/driveFolders/' + courseId;
  const item = {...room('c', 'visitor'), courseId};
  const archive = {account: ownerEmail, lease: {id: 'a'.repeat(36), startedAt: serverTimestamp(), endedAt: 0}};
  await assertFails(open(owner, item));
  await assertFails(set(ref(student, course), {name: '資料科學'}));
  await assertSucceeds(set(ref(owner, course), {name: '資料科學'}));
  await assertFails(get(ref(visitor, course)));
  await assertFails(set(ref(student, folder), {fileId: 'course_folder', account: ownerEmail}));
  await assertSucceeds(set(ref(owner, folder), {fileId: 'course_folder', account: ownerEmail}));
  await assertFails(set(ref(owner, folder), {fileId: 'second_folder', account: ownerEmail}));
  await assertSucceeds(open(owner, item));
  assert.equal((await get(ref(owner, base + '/roomIndex/' + item.id + '/courseId'))).val(), courseId);
  await assertFails(set(ref(owner, sheetArchivePath(item)), archive));
  await assertSucceeds(update(ref(owner, roomPath(item) + '/state'), {phase: 'ended', endedAt: serverTimestamp()}));
  archive.lease.endedAt = (await get(ref(owner, roomPath(item) + '/state/endedAt'))).val();
  await assertFails(set(ref(student, sheetArchivePath(item)), archive));
  await assertSucceeds(set(ref(owner, sheetArchivePath(item)), archive));
  await assertSucceeds(set(ref(owner, sheetArchivePath(item) + '/fileId'), 'fixed_sheet_id'));
  await assertFails(set(ref(owner, sheetArchivePath(item) + '/fileId'), 'another_sheet'));
  await assertSucceeds(update(ref(owner, sheetArchivePath(item)), {savedAt: serverTimestamp(), savedEndedAt: archive.lease.endedAt, lease: null}));
  assert.equal((await get(ref(owner, sheetArchivePath(item)))).child('fileId').val(), 'fixed_sheet_id');
});

test('an expired invitation prevents a new subscription even when the room is still open', async () => {
  const item = room('d', 'visitor');
  await assertSucceeds(open(owner, item));
  await env.withSecurityRulesDisabled(context => set(ref(context.database(), invitePath(item) + '/expiresAt'), Date.now() - 10000));
  await assertFails(get(ref(publicDb, invitePath(item))));
  await assertFails(join(visitor, item, 'visitor'));
  assert.equal((await get(ref(owner, seatPath(item, 'visitor')))).exists(), false);
});

test('only the owner can delete a room and its whole record in one write', async () => {
  const item = room('e', 'visitor');
  const index = base + '/roomIndex/' + item.id;
  const deleted = base + '/deletedRooms/' + item.id;
  const key = 'e'.repeat(32);
  const connection = roomPath(item) + '/onlineSeats/' + key + '/' + 'x'.repeat(20);
  const paths = {[roomPath(item)]: null, [invitePath(item)]: null, [index]: null, [deleted]: true};
  await assertSucceeds(open(owner, item));
  await assertSucceeds(join(visitor, item, 'visitor'));
  await assertSucceeds(bindPresenceKey(visitor, item, 'visitor', key));
  await assertSucceeds(set(ref(visitor, connection), true));
  await assertFails(update(ref(student), paths));
  await assertFails(update(ref(visitor), paths));
  await assertFails(set(ref(owner, deleted), true));
  await assertFails(remove(ref(owner, invitePath(item))));
  await assertFails(update(ref(owner), {[roomPath(item)]: null, [index]: null, [deleted]: true}));
  await assertSucceeds(update(ref(owner), paths));
  for (const path of [roomPath(item), invitePath(item), index]) {
    assert.equal((await get(ref(owner, path))).exists(), false);
  }
  await assertFails(get(ref(publicDb, invitePath(item))));
  await assertFails(open(owner, item));
  assert.equal((await get(ref(owner, deleted))).val(), true);
});

test('activity bank copies private drafts and gates publication, replies, timing and results', async () => {
  const bank = base + '/activityBank';
  const category = 'c'.repeat(32);
  const quizId = '1'.repeat(32);
  const pollId = '2'.repeat(32);
  const setId = '3'.repeat(32);
  const item = {id: 'f'.repeat(32), token: '6'.repeat(32), title: 'Activities', mode: 'visitor'};
  const room = roomPath(item);
  const draft = id => room + '/drafts/' + id;
  const published = id => room + '/published/' + id;
  const reply = (id, uid = 'visitor') => room + '/replies/' + id + '/' + uid;
  const poll = {kind: 'poll', prompt: 'Timed poll', seconds: 1, options: {a: 'A', b: 'B'}};
  const question = {kind: 'quiz', prompt: 'Private answer', seconds: 0, options: {a: 'A', b: 'B'}};
  const quiz = {...question, correct: 'b', points: 5};
  const publish = (db, id, question) => update(ref(db), {
    [room + '/currentActivityId']: id,
    [published(id)]: {question, openedAt: serverTimestamp()}
  });
  const send = (db, id, value, uid) => set(ref(db, reply(id, uid)), {value, receivedAt: serverTimestamp()});

  await assertSucceeds(set(ref(owner, bank + '/categories/' + category), {name: 'Quiz and poll'}));
  await assertSucceeds(set(ref(owner, bank + '/questions/' + quizId), {...quiz, categoryId: category}));
  await assertSucceeds(set(ref(owner, bank + '/questions/' + pollId), {...poll, categoryId: category}));
  await assertSucceeds(set(ref(owner, bank + '/sets/' + setId), {name: 'Lesson plan', questionIds: [quizId, pollId]}));
  await assertFails(get(ref(student, bank)));
  await assertSucceeds(open(owner, item));
  await assertSucceeds(set(ref(owner, draft(quizId)), {order: 0, question: quiz}));
  await assertSucceeds(set(ref(owner, draft(pollId)), {order: 1, question: poll}));
  await assertSucceeds(join(visitor, item, 'visitor'));
  await assertFails(get(ref(visitor, draft(quizId))));
  await assertFails(set(ref(visitor, draft(quizId)), {order: 0, question: quiz}));
  assert.equal((await assertSucceeds(get(ref(visitor, published(quizId))))).exists(), false);
  await assertFails(publish(owner, quizId, question));

  await assertSucceeds(update(ref(owner, room + '/state'), {phase: 'active', startedAt: serverTimestamp()}));
  await assertFails(publish(owner, quizId, quiz));
  await assertSucceeds(publish(owner, quizId, question));
  const round = await assertSucceeds(get(ref(visitor, published(quizId))));
  assert.deepEqual(round.child('question').val(), question);
  await assertFails(get(ref(student, published(quizId))));
  await assertFails(set(ref(owner, draft(quizId) + '/question/points'), 10));
  await assertFails(publish(owner, pollId, poll));
  await assertFails(send(visitor, quizId, 'c'));
  await assertFails(send(visitor, quizId, 'a', 'other'));
  await assertSucceeds(send(visitor, quizId, 'a'));
  await assertSucceeds(send(visitor, quizId, 'b'));
  assert.equal((await assertSucceeds(get(ref(visitor, reply(quizId))))).child('value').val(), 'b');
  await assertFails(get(ref(visitor, room + '/replies/' + quizId)));
  const result = {total: 1, counts: {a: 0, b: 1}, correct: 'b', points: 5, basedOnClose: 0};
  await assertFails(set(ref(owner, published(quizId) + '/result'), result));
  await assertSucceeds(set(ref(owner, published(quizId) + '/closedAt'), serverTimestamp()));
  result.basedOnClose = (await get(ref(owner, published(quizId) + '/closedAt'))).val();
  await assertFails(send(visitor, quizId, 'a'));
  await assertFails(endResultDisplay(owner, item.id, quizId, result.basedOnClose));
  await assertSucceeds(set(ref(owner, published(quizId) + '/result'), result));
  assert.deepEqual((await assertSucceeds(get(ref(visitor, published(quizId) + '/result')))).val(), result);
  await assertFails(endResultDisplay(visitor, item.id, quizId, result.basedOnClose));
  await assertFails(endResultDisplay(owner, item.id, quizId, result.basedOnClose - 1));
  await assertSucceeds(endResultDisplay(owner, item.id, quizId, result.basedOnClose));
  const hidden = (await get(ref(visitor, published(quizId)))).val();
  assert.ok(resultDisplayEnded(hidden));
  assert.deepEqual(hidden.result, result);
  assert.equal((await get(ref(visitor, reply(quizId)))).child('value').val(), 'b');
  await assertSucceeds(publishActivityResult(owner, item.id, quizId, true, true));
  assert.equal(resultDisplayEnded((await get(ref(visitor, published(quizId)))).val()), false);
  await assertSucceeds(endResultDisplay(owner, item.id, quizId, result.basedOnClose));

  await assertSucceeds(publish(owner, pollId, poll));
  await assertFails(endResultDisplay(owner, item.id, quizId, result.basedOnClose));
  assert.equal(resultDisplayEnded((await get(ref(visitor, published(pollId)))).val()), false);
  const other = env.authenticatedContext('other', provider('anonymous')).database();
  await assertSucceeds(join(other, item, 'other'));
  await new Promise(resolve => setTimeout(resolve, 1150));
  await assertFails(send(other, pollId, 'a', 'other'));
  await assertSucceeds(update(ref(owner, room + '/state'), {phase: 'ended', endedAt: serverTimestamp()}));
});

test('numeric and star ratings keep their settings in the bank, single rounds and forms', async () => {
  const item = {id: '42'.repeat(16), token: '24'.repeat(16), mode: 'visitor', title: 'Rating scales'};
  const path = roomPath(item);
  const [single, first, second] = ['11', '22', '33'].map(pair => pair.repeat(16));
  const shortScale = {kind: 'rating', prompt: 'Rate the activity', seconds: 0, options: ratingOptions(5), ratingDisplay: 'numbers'};
  const longScale = {...shortScale, prompt: 'Rate the pace', options: ratingOptions(10), ratingDisplay: 'stars'};
  const categoryId = await saveCategory(owner, 'Feedback');
  const bankQuestion = {categoryId, ...shortScale};
  await assertFails(set(ref(owner, bankPath + '/questions/' + single), {...bankQuestion, options: {...shortScale.options, r06: '6'}}));
  await assertFails(set(ref(owner, bankPath + '/questions/' + single), {...bankQuestion, options: {...shortScale.options, r02: '3'}}));
  await assertFails(set(ref(owner, bankPath + '/questions/' + single), {...bankQuestion, ratingDisplay: 'other'}));
  await saveBankQuestion(owner, bankQuestion, single);
  await saveBankQuestion(owner, {...bankQuestion, ...longScale}, first);
  await saveBankQuestion(owner, bankQuestion, second);
  const questionSetId = await saveQuestionSet(owner, {name: 'Session feedback', questionIds: [single, first, second]});
  await createRoom(owner, {...item, identity: item, questionSetId});
  await join(visitor, item, 'visitor');
  await set(ref(owner, path + '/progressMemberBaseline'), 0);
  await update(ref(owner, path + '/state'), {phase: 'active', startedAt: serverTimestamp()});

  const roundPath = id => path + '/published/' + id;
  const ownReply = id => ref(visitor, path + '/replies/' + id + '/visitor');
  const round = id => get(ref(visitor, roundPath(id))).then(snapshot => snapshot.val());
  await assertFails(update(ref(owner), {
    [path + '/currentActivityId']: single,
    [roundPath(single)]: {question: {...shortScale, options: ratingOptions(10)}, openedAt: serverTimestamp()}
  }));
  await assertFails(update(ref(owner), {
    [path + '/currentActivityId']: single,
    [roundPath(single)]: {question: {...shortScale, ratingDisplay: 'stars'}, openedAt: serverTimestamp()}
  }));
  await publishActivity(owner, item.id, single);
  const published = await round(single);
  assert.deepEqual(published.question, shortScale);
  const submit = (value, previous) => submitActivityResponse(visitor, item.id, single, 'visitor', value, published, previous);
  await assertFails(submit('r10', null));
  await submit('r05', null);
  await submit('r02', (await get(ownReply(single))).val());
  assert.deepEqual((await get(ref(visitor, path + '/optionCounts/' + single + '/' + single))).val(), {r02: 1, r05: 0});
  await closeActivity(owner, item.id, single);
  await publishActivityResult(owner, item.id, single, false);
  assert.deepEqual((await round(single)).result.counts, {r01: 0, r02: 1, r03: 0, r04: 0, r05: 0});

  await publishActivityForm(owner, item.id, [first, second], 'Feedback form', 0);
  const formId = (await get(ref(visitor, path + '/currentActivityId'))).val();
  const form = await round(formId);
  assert.deepEqual(form.form.questions[first].question, longScale);
  await assertFails(submitActivityResponse(visitor, item.id, formId, 'visitor', {[second]: 'r06'}, form, null));
  await submitActivityResponse(visitor, item.id, formId, 'visitor', {[first]: 'r10', [second]: 'r01'}, form, null);
  await reviseActivityForm(visitor, item.id, formId, 'visitor', {[second]: 'r05'}, form, (await get(ownReply(formId))).val());
  await closeActivity(owner, item.id, formId);
  await publishActivityResult(owner, item.id, formId, false);
  const results = (await round(formId)).formResult.questions;
  assert.equal(results[first].counts.r10, 1);
  assert.equal(results[second].counts.r01, 0);
  assert.equal(results[second].counts.r05, 1);
});

test('form rounds allow editing until stopped, lock old answers on reopen, and give reprints new replies', async () => {
  const item = {id: '9'.repeat(32), token: '0'.repeat(32), title: 'Form rounds', mode: 'visitor'};
  const path = roomPath(item);
  const id = '8'.repeat(32);
  const fresh = '7'.repeat(32);
  const first = '1'.repeat(32);
  const second = '2'.repeat(32);
  const newFirst = '3'.repeat(32);
  const newSecond = '4'.repeat(32);
  const poll = {kind: 'poll', prompt: 'Poll', options: {a: 'A', b: 'B'}, seconds: 0};
  const quiz = {kind: 'quiz', prompt: 'Quiz', options: {a: 'A', b: 'B'}, seconds: 30};
  const privateQuiz = {...quiz, correct: 'b', points: 7};
  const roundPath = key => path + '/published/' + key;
  const replyPath = (round, uid) => path + '/replies/' + round + '/' + uid;
  const optionsPath = (round, question) => path + '/optionCounts/' + round + '/' + question;
  const answer = value => ({value, receivedAt: serverTimestamp()});
  const form = (a, b) => ({title: 'Together', seconds: 0, questions: {
    [a]: {order: 0, question: poll}, [b]: {order: 1, question: quiz}
  }});
  const publish = (round, a, b, additions = {}) => ({
    [path + '/currentActivityId']: round, [roundPath(round)]: {form: form(a, b), openedAt: serverTimestamp(), trackOptions: true},
    [path + '/formAssignments/' + a]: round, [path + '/formAssignments/' + b]: round, ...additions
  });
  const close = round => set(ref(owner, roundPath(round) + '/closedAt'), serverTimestamp());
  const reopen = round => update(ref(owner), {
    [path + '/currentActivityId']: round, [roundPath(round) + '/resumedAt']: serverTimestamp(),
    [roundPath(round) + '/closedAt']: null, [roundPath(round) + '/result']: null,
    [roundPath(round) + '/formResult']: null
  });
  const send = (db, round, uid, values) => update(ref(db), {
    [replyPath(round, uid)]: {receivedAt: serverTimestamp(), answers: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, answer(value)]))},
    ...Object.fromEntries(Object.entries(values).map(([key, value]) => [optionsPath(round, key) + '/' + value, increment(1)]))
  });
  const revise = (question, value, previous) => update(ref(visitor), {
    [replyPath(id, 'visitor') + '/answers/' + question]: answer(value),
    [optionsPath(id, question) + '/' + value]: increment(1),
    ...(previous ? {[optionsPath(id, question) + '/' + previous]: increment(-1)} : {})
  });
  const late = env.authenticatedContext('late', provider('anonymous')).database();
  await assertSucceeds(open(owner, item));
  await assertSucceeds(join(visitor, item, 'visitor'));
  await assertSucceeds(join(late, item, 'late'));
  await assertSucceeds(update(ref(owner), {
    [path + '/drafts/' + first]: {order: 0, question: poll}, [path + '/drafts/' + second]: {order: 1, question: privateQuiz}
  }));
  await assertSucceeds(update(ref(owner, path + '/state'), {phase: 'active', startedAt: serverTimestamp()}));
  await assertFails(update(ref(owner), {[path + '/currentActivityId']: id, [roundPath(id)]: {form: form(first, second), openedAt: serverTimestamp()}}));
  await assertSucceeds(update(ref(owner), publish(id, first, second)));
  const visible = await assertSucceeds(get(ref(visitor, roundPath(id))));
  assert.equal(visible.child('form/questions/' + second + '/question/correct').exists(), false);
  await assertFails(get(ref(visitor, path + '/formAssignments/' + second)));
  await assertFails(set(ref(owner, path + '/drafts/' + second + '/question/points'), 10));
  await assertFails(send(visitor, id, 'visitor', {[newFirst]: 'a'}));
  await assertFails(send(visitor, id, 'visitor', {[first]: 'bad'}));
  await assertSucceeds(send(visitor, id, 'visitor', {[first]: 'b'}));
  await assertFails(set(ref(visitor, replyPath(id, 'visitor') + '/answers/' + first), answer('a')));
  await assertSucceeds(revise(first, 'a', 'b'));
  assert.deepEqual((await get(ref(owner, optionsPath(id, first)))).val(), {a: 1, b: 0});
  await assertSucceeds(close(id));
  await assertFails(revise(second, 'b'));
  const summary = {total: 1, basedOnClose: (await get(ref(owner, roundPath(id) + '/closedAt'))).val(), questions: {
    [first]: {total: 1, audience: 1, counts: {a: 1, b: 0}},
    [second]: {total: 0, audience: 1, counts: {a: 0, b: 0}, correct: 'b', points: 7}
  }};
  await assertSucceeds(set(ref(owner, roundPath(id) + '/formResult'), summary));
  await assertSucceeds(endResultDisplay(owner, item.id, id, summary.basedOnClose));
  const hiddenForm = (await get(ref(visitor, roundPath(id)))).val();
  assert.ok(resultDisplayEnded(hiddenForm));
  assert.deepEqual(hiddenForm.formResult, summary);
  await assertFails(send(late, id, 'late', {[first]: 'b'}));
  await assertSucceeds(reopenActivity(owner, item.id, id));
  assert.equal(resultDisplayEnded((await get(ref(visitor, roundPath(id)))).val()), false);
  assert.equal((await get(ref(visitor, roundPath(id) + '/formResult'))).exists(), false);
  await assertFails(revise(first, 'b', 'a'));
  await assertSucceeds(revise(second, 'a'));
  await assertSucceeds(revise(second, 'b', 'a'));
  assert.equal((await get(ref(visitor, replyPath(id, 'visitor') + '/answers/' + first + '/value'))).val(), 'a');
  await assertSucceeds(send(late, id, 'late', {[first]: 'b', [second]: 'a'}));
  assert.deepEqual((await get(ref(owner, optionsPath(id, second)))).val(), {a: 1, b: 1});
  await assertFails(get(ref(visitor, replyPath(id, 'late'))));
  await assertSucceeds(close(id));
  await assertFails(set(ref(owner, roundPath(id) + '/formResult'), summary));

  await assertSucceeds(update(ref(owner), publish(fresh, newFirst, newSecond, {
    [path + '/drafts/' + newFirst]: {order: 2, question: poll}, [path + '/drafts/' + newSecond]: {order: 3, question: privateQuiz}
  })));
  assert.equal((await get(ref(visitor, replyPath(fresh, 'visitor')))).exists(), false);
  await assertSucceeds(send(visitor, fresh, 'visitor', {[newFirst]: 'b', [newSecond]: 'b'}));
  await assertFails(reopen(id));
  await assertSucceeds(close(fresh));
  await assertSucceeds(reopen(id));
  assert.equal((await get(ref(visitor, replyPath(id, 'visitor') + '/answers/' + second + '/value'))).val(), 'b');
});

test('live progress counts submissions and option edits atomically without exposing private answers', async () => {
  const item = {id: '0'.repeat(32), token: '8'.repeat(32), title: 'Live progress', mode: 'visitor'};
  const room = roomPath(item);
  const first = 'a'.repeat(32);
  const replacement = 'b'.repeat(32);
  const question = {kind: 'poll', prompt: 'Tracked poll', seconds: 0, options: {a: 'A', b: 'B'}};
  const baseline = room + '/progressMemberBaseline';
  const members = room + '/memberCount';
  const round = id => room + '/published/' + id;
  const count = id => room + '/responseCounts/' + id;
  const options = id => room + '/optionCounts/' + id + '/' + id;
  const response = (id, uid) => room + '/replies/' + id + '/' + uid;
  const answer = value => ({value, receivedAt: serverTimestamp()});
  const submit = (db, id, uid, value, change = 1) => update(ref(db), {
    [response(id, uid)]: answer(value),
    [count(id)]: increment(change),
    [options(id) + '/' + value]: increment(1)
  });
  const secondGuest = env.authenticatedContext('progress-two', provider('anonymous')).database();
  const thirdGuest = env.authenticatedContext('progress-three', provider('anonymous')).database();
  const lateGuest = env.authenticatedContext('progress-late', provider('anonymous')).database();

  await assertSucceeds(open(owner, item));
  await env.withSecurityRulesDisabled(context => set(ref(context.database(), seatPath(item, 'before-progress')), {
    label: 'Joined before counters', invite: item.token, joinedAt: Date.now()
  }));
  await assertFails(set(ref(visitor, members), increment(1)));
  await assertSucceeds(Promise.all([join(visitor, item, 'visitor'), join(secondGuest, item, 'progress-two')]));
  await assertSucceeds(join(thirdGuest, item, 'progress-three'));
  await assertFails(join(visitor, item, 'visitor'));
  assert.equal((await get(ref(owner, members))).val(), 3);
  await assertFails(get(ref(visitor, members)));
  await assertSucceeds(set(ref(owner, room + '/drafts/' + first), {order: 0, question}));
  await assertSucceeds(update(ref(owner, room + '/state'), {phase: 'active', startedAt: serverTimestamp()}));
  await assertSucceeds(update(ref(owner), {
    [room + '/currentActivityId']: first,
    [round(first)]: {question, openedAt: serverTimestamp(), trackResponses: true, trackOptions: true}
  }));
  await assertFails(set(ref(visitor, baseline), 4));
  await assertFails(set(ref(owner, baseline), -1));
  await assertFails(get(ref(visitor, count(first))));
  await assertFails(set(ref(visitor, count(first)), increment(1)));
  await assertFails(set(ref(visitor, options(first) + '/a'), increment(1)));
  await assertFails(set(ref(visitor, response(first, 'visitor')), answer('a')));
  await assertFails(update(ref(visitor), {[response(first, 'visitor')]: answer('a'), [count(first)]: increment(1)}));
  await assertFails(submit(visitor, first, 'visitor', 'a', 2));
  await assertSucceeds(Promise.all([
    submit(visitor, first, 'visitor', 'a'),
    submit(secondGuest, first, 'progress-two', 'b')
  ]));
  assert.equal((await get(ref(owner, count(first)))).val(), 2);
  await assertFails(get(ref(visitor, count(first))));
  await assertFails(get(ref(visitor, options(first))));
  await assertSucceeds(set(ref(owner, baseline), 1));
  assert.equal((await get(ref(visitor, baseline))).val(), 1);
  assert.equal((await get(ref(visitor, members))).val(), 3);
  await assertSucceeds(join(lateGuest, item, 'progress-late'));
  assert.equal((await get(ref(visitor, members))).val(), 4);
  assert.equal((await get(ref(visitor, count(first)))).val(), 2);
  assert.deepEqual((await get(ref(visitor, options(first)))).val(), {a: 1, b: 1});
  await assertFails(get(ref(visitor, response(first, 'progress-two'))));
  await assertFails(update(ref(visitor), {[response(first, 'visitor')]: answer('b'), [options(first) + '/b']: increment(1)}));
  await assertSucceeds(update(ref(visitor), {
    [response(first, 'visitor')]: answer('b'), [options(first) + '/a']: increment(-1), [options(first) + '/b']: increment(1)
  }));
  assert.deepEqual((await get(ref(visitor, options(first)))).val(), {a: 0, b: 2});
  await assertFails(submit(visitor, first, 'visitor', 'b'));
  assert.equal((await get(ref(visitor, count(first)))).val(), 2);

  await assertSucceeds(set(ref(owner, round(first) + '/closedAt'), serverTimestamp()));
  await assertFails(get(ref(visitor, count(first))));
  await assertFails(get(ref(visitor, options(first))));
  await assertSucceeds(update(ref(owner), {
    [room + '/currentActivityId']: first, [round(first) + '/resumedAt']: serverTimestamp(),
    [round(first) + '/closedAt']: null, [round(first) + '/result']: null, [round(first) + '/formResult']: null
  }));
  assert.equal((await get(ref(visitor, count(first)))).val(), 2);
  await assertSucceeds(submit(thirdGuest, first, 'progress-three', 'a'));
  assert.equal((await get(ref(visitor, count(first)))).val(), 3);

  await assertSucceeds(set(ref(owner, round(first) + '/closedAt'), serverTimestamp()));
  await assertSucceeds(update(ref(owner), {
    [room + '/drafts/' + replacement]: {order: 1, question},
    [room + '/currentActivityId']: replacement,
    [round(replacement)]: {question, openedAt: serverTimestamp(), trackResponses: true, trackOptions: true, reissuedFrom: first}
  }));
  assert.equal((await get(ref(visitor, round(replacement) + '/reissuedFrom'))).val(), first);
  assert.equal((await get(ref(visitor, count(replacement)))).exists(), false);
  await assertSucceeds(submit(visitor, replacement, 'visitor', 'a'));
  assert.equal((await get(ref(visitor, count(replacement)))).val(), 1);
  await assertSucceeds(remove(ref(owner, baseline)));
  await assertFails(get(ref(visitor, members)));
  await assertFails(get(ref(visitor, count(replacement))));
  await assertFails(get(ref(visitor, options(replacement))));
});

test('a sealed room can reopen with its original invitation and update only its original spreadsheet', async () => {
  const item = {id: '8'.repeat(32), token: '9'.repeat(32), title: 'Continuation', mode: 'visitor'};
  const path = roomPath(item);
  const location = ref(owner, path + '/state');
  const archive = ref(owner, sheetArchivePath(item));
  const activity = 'e'.repeat(32);
  const published = path + '/published/' + activity;
  const question = {kind: 'poll', prompt: 'First question', options: {a: 'A', b: 'B'}, seconds: 0};
  const late = env.authenticatedContext('continuation-late', provider('anonymous')).database();
  const roomReopen = (db, old, closeRound = true) => update(ref(db), {
    [path + '/state']: {phase: 'active', startedAt: old.startedAt, resumedAt: serverTimestamp()},
    [invitePath(item) + '/expiresAt']: Date.now() + 86400000,
    ...(closeRound ? {[published + '/closedAt']: old.endedAt} : {})
  });
  const newLease = endedAt => ({id: crypto.randomUUID(), startedAt: serverTimestamp(), endedAt});
  await assertSucceeds(open(owner, item));
  await assertSucceeds(join(visitor, item, 'visitor'));
  const originalSeat = (await get(ref(owner, seatPath(item, 'visitor')))).val();
  await assertSucceeds(update(location, {phase: 'active', startedAt: serverTimestamp()}));
  await assertSucceeds(update(ref(owner), {
    [path + '/drafts/' + activity]: {order: 0, question},
    [path + '/currentActivityId']: activity,
    [published]: {question, openedAt: serverTimestamp(), trackResponses: true}
  }));
  const firstReply = path + '/replies/' + activity + '/visitor';
  await assertSucceeds(update(ref(visitor), {
    [firstReply]: {value: 'a', receivedAt: serverTimestamp()},
    [path + '/responseCounts/' + activity]: increment(1)
  }));

  await assertSucceeds(update(location, {phase: 'ended', endedAt: serverTimestamp()}));
  const firstEnd = (await get(location)).val();
  await assertFails(get(ref(publicDb, invitePath(item))));
  await assertSucceeds(set(archive, {account: ownerEmail, fileId: 'original_sheet', lease: newLease(firstEnd.endedAt)}));
  await assertFails(roomReopen(owner, firstEnd));
  await assertSucceeds(update(archive, {savedAt: serverTimestamp(), savedEndedAt: firstEnd.endedAt, lease: null}));
  await env.withSecurityRulesDisabled(context => set(ref(context.database(), invitePath(item) + '/expiresAt'), Date.now() - 10_000));
  await assertFails(roomReopen(visitor, firstEnd));
  await assertFails(roomReopen(owner, firstEnd, false));
  await assertFails(set(ref(owner, invitePath(item) + '/expiresAt'), Date.now() + 86400000));

  await assertSucceeds(roomReopen(owner, firstEnd));
  const reopened = (await get(location)).val();
  assert.equal(reopened.startedAt, firstEnd.startedAt);
  assert.ok(reopened.resumedAt > firstEnd.endedAt);
  assert.equal(reopened.phase, 'active');
  assert.equal(reopened.endedAt, undefined);
  assert.equal((await get(ref(owner, published + '/closedAt'))).val(), firstEnd.endedAt);
  assert.deepEqual((await get(ref(visitor, seatPath(item, 'visitor')))).val(), originalSeat);
  assert.equal((await get(ref(visitor, firstReply))).child('value').val(), 'a');
  assert.ok((await get(ref(publicDb, invitePath(item)))).child('expiresAt').val() > Date.now());
  await assertSucceeds(join(late, item, 'continuation-late'));
  await assertFails(set(ref(late, path + '/replies/' + activity + '/continuation-late'), {value: 'b', receivedAt: serverTimestamp()}));
  const stored = (await get(archive)).val();
  await assertFails(update(archive, {lease: newLease(firstEnd.endedAt)}));

  await assertSucceeds(update(ref(owner), {
    [path + '/currentActivityId']: activity,
    [published + '/resumedAt']: serverTimestamp(), [published + '/closedAt']: null,
    [published + '/result']: null, [published + '/formResult']: null
  }));
  await assertFails(set(ref(visitor, firstReply), {value: 'b', receivedAt: serverTimestamp()}));
  await assertSucceeds(update(ref(late), {
    [path + '/replies/' + activity + '/continuation-late']: {value: 'b', receivedAt: serverTimestamp()},
    [path + '/responseCounts/' + activity]: increment(1)
  }));
  await assertSucceeds(update(location, {phase: 'ended', endedAt: serverTimestamp()}));
  const secondEnd = (await get(location)).val();
  await assertFails(set(archive, {...stored, lease: newLease(firstEnd.endedAt)}));
  await assertSucceeds(set(archive, {...stored, lease: newLease(secondEnd.endedAt)}));
  await assertFails(set(ref(owner, sheetArchivePath(item) + '/fileId'), 'replacement_sheet'));
  await assertSucceeds(update(archive, {savedAt: serverTimestamp(), savedEndedAt: secondEnd.endedAt, lease: null}));
  assert.equal((await get(archive)).child('fileId').val(), 'original_sheet');
  assert.equal((await get(archive)).child('savedEndedAt').val(), secondEnd.endedAt);
});
