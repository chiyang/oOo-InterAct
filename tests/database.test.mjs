import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {after, before, test} from 'node:test';
import {assertFails, assertSucceeds, initializeTestEnvironment} from '@firebase/rules-unit-testing';
import {get, ref, remove, serverTimestamp, set, update} from 'firebase/database';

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
  return set(ref(db, seatPath(room, uid)), {label: 'Participant', invite: room.token, joinedAt: serverTimestamp(), ...options});
}

test('room creation, private ownership, invitation, own seat, presence and lifecycle', async () => {
  const item = room('a', 'visitor');
  const connection = roomPath(item) + '/presence/visitor/' + 'x'.repeat(20);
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

test('Courses can group rooms, with private and stable Drive folder and Sheets references', async () => {
  const courseId = 'a'.repeat(64);
  const course = base + '/courses/' + courseId;
  const folder = base + '/driveFolders/' + courseId;
  const item = {...room('c', 'visitor'), courseId};
  const archive = {account: ownerEmail, lease: {id: 'a'.repeat(36), startedAt: serverTimestamp()}};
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
  await assertFails(set(ref(student, sheetArchivePath(item)), archive));
  await assertSucceeds(set(ref(owner, sheetArchivePath(item)), archive));
  await assertSucceeds(set(ref(owner, sheetArchivePath(item) + '/fileId'), 'fixed_sheet_id'));
  await assertFails(set(ref(owner, sheetArchivePath(item) + '/fileId'), 'another_sheet'));
  await assertSucceeds(update(ref(owner, sheetArchivePath(item)), {savedAt: serverTimestamp(), lease: null}));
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
  const connection = roomPath(item) + '/presence/visitor/' + 'x'.repeat(20);
  const paths = {[roomPath(item)]: null, [invitePath(item)]: null, [index]: null, [deleted]: true};
  await assertSucceeds(open(owner, item));
  await assertSucceeds(join(visitor, item, 'visitor'));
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
