import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {after, before, test} from 'node:test';
import {assertFails, assertSucceeds, initializeTestEnvironment} from '@firebase/rules-unit-testing';
import {get, goOffline, increment, onValue, ref, remove, serverTimestamp, set, update} from 'firebase/database';
import {changeSharedAnswer, runAnswer} from '../src/app/ai-answer.ts';
import {AnalysisLink} from '../src/app/analysis-link.ts';
import {shareOnlineProgress} from '../src/app/online-progress.ts';
import {ask, floorPath, responsePath, setFloor} from '../src/app/question-floor.ts';
import {bankPath, ratingOptions} from '../src/app/activity-content.ts';
import {
  addSharedOption, answerPreference, replaceRoomDisplay, publishAudienceQuestion, presentActivityResult, setResultAnswers, setResultReference,
  closeActivity, deleteQuizGroup, deleteRoomDraft, endReplay, endResultDisplay, readRoomDisplay, refreshPublishedScores, publishActivity, publishActivityForm, publishActivityResult, replayActivityResult, reopenActivity, resultDisplayEnded,
  publishQuizGroupItem, replyDenialMessage, reviseActivityForm, saveQuizGroup, saveRoomDraft, setProgressVisibility, submitActivityResponse
} from '../src/app/activity-session.ts';
import {deleteBankQuestion, moveBankQuestion, collectQuestions, addRoomQuestionToBank, bankCategories, saveBankQuestion, saveCategory, saveQuestionSet} from '../src/app/question-bank.ts';
import {deleteRoom, projectionScrollPath, projectRoster, changePhase, checkOwner, createRoom, reopenRoom, setOnlineVisibility, setProjectedQr, trackPresence} from '../src/app/rooms.ts';
import {changeShowcase, readShowcaseComments, showAnswers} from '../src/app/answer-showcase.ts';
import {defaultDisplay, displayOptionsFor, replaySelection} from '../src/app/result-display.ts';
import {planAssessment, planFeedback, runFeedback, reviewFeedback, feedbackAddress, feedbackPath, editResponses, adoptSuggestion} from '../src/app/feedback-tasks.ts';
import {planScoring, runScoring, reviewPath} from '../src/app/ai-score-run.ts';
import {teacherGeminiIdentity} from '../src/app/gemini-access.ts';
import {GeminiRateLimited, GeminiUnavailable} from '../src/app/gemini-connection.ts';
import {TeacherGoogle} from '../src/app/teacher-google.ts';
import {hideSpeedLeaderboard, publishSpeedLeaderboard} from '../src/app/speed-leaderboard.ts';
import {defaultQuizSettings, speedQuizPoints} from '../src/app/speed-quiz.ts';
import {activityTables, saveRoomSpreadsheet} from '../src/app/sheets-archive.ts';
import {ImageFolderRulesError, prepareCourseFolder, prepareImageFolder} from '../src/app/drive-folders.ts';
import {backupTeachingData} from '../src/app/teaching-backup.ts';
import {DriveError, DriveSession} from '../src/app/drive.ts';
import {proposalQuestion} from '../src/app/proposal.ts';
import {specimens} from './formats.ts';
import {progressPath, saveFeedbackProgress} from '../src/app/feedback-progress.ts';
import {isQuizQuestion, makeQuizGroup, quizGroupProgress} from '../src/app/quiz-group.ts';
import {roomReport} from '../src/app/room-report.ts';
import {readRoomSnapshot} from '../src/app/rooms.ts';
import {checkWorkspaceRules, versionPath} from '../src/app/rules-version.ts';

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
const base = 'oOoInterAct';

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

test('only the configured Google account can confirm ownership under oOoInterAct', async () => {
  assert.equal(await checkOwner(owner, 'teacher'), true);
  assert.equal(await checkOwner(student, 'student'), false);
  await assertFails(get(ref(student, base + '/ownerUid')));
  await assertFails(get(ref(visitor, base + '/ownerUid')));
  await assertFails(get(ref(publicDb, base + '/ownerUid')));
});

async function waitUntil(check) {
  const until = Date.now() + 5000;
  while (!await check()) {
    if (Date.now() > until) throw new Error('Timed out waiting for ' + check);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('projection scroll is scoped to the owner and room, with separate main and roster positions', async () => {
  const item={id:'ce78'.repeat(8),token:'de78'.repeat(8),title:'Scroll',mode:'visitor'};
  const path=projectionScrollPath(item.id);
  const projector=env.authenticatedContext('teacher',google(ownerEmail)).database();
  const value={view:'q1',ratio:0.6};
  await assertFails(set(ref(owner,path+'/main'),value));
  await open(owner,item);
  await join(visitor,item,'visitor');
  await assertSucceeds(set(ref(owner,path+'/main'),value));
  await assertSucceeds(set(ref(projector,path+'/roster'),{view:'roster',ratio:1}));
  assert.deepEqual((await get(ref(projector,path+'/main'))).val(),value);
  assert.equal((await get(ref(owner,path+'/roster/ratio'))).val(),1);
  for (const db of [visitor,student,publicDb]) {
    await assertFails(get(ref(db,path+'/main')));
    await assertFails(set(ref(db,path+'/roster'),value));
  }
  for (const invalid of [{ratio:0},{...value,ratio:-1},{...value,ratio:1.1},{...value,view:''},{...value,extra:true}]) {
    await assertFails(set(ref(owner,path+'/main'),invalid));
  }
  await assertFails(set(ref(owner,path+'/extra'),value));
  await assertFails(set(ref(owner,path),1));
  await deleteRoom(owner,item.id);
  assert.equal((await get(ref(projector,path))).exists(),false);
  await assertFails(set(ref(projector,path+'/main'),value));
});

test('analytics sync between separate teacher connections, stop, reconnect and reject delayed frames', async t => {
  const item = {id:'ce64'.repeat(8),token:'de64'.repeat(8),title:'Analytics',mode:'visitor'};
  await open(owner,item);
  await join(visitor,item,'visitor');
  const path = roomPath(item) + '/analysisProjection';
  const desk = new AnalysisLink(), screen = new AnalysisLink();
  const projector = env.authenticatedContext('teacher',google(ownerEmail)).database();
  const frame = {view:'overview',slide:{title:'分析',scope:'全部',metrics:[],panels:[]}};
  const state = ref(owner,path);
  desk.connect(owner,item.id);
  screen.connect(projector,item.id);
  t.after(() => {desk.close(); screen.close();});
  await waitUntil(() => desk.available() && screen.available());
  await desk.present(frame);
  await waitUntil(() => screen.active());
  assert.deepEqual(screen.frame(),frame);
  const first = (await get(state)).child('run').val();
  await assertFails(get(ref(visitor,path)));
  await assertFails(get(ref(publicDb,path+'/'+first)));
  await assertFails(remove(ref(visitor,path+'/'+first)));
  await assertFails(set(ref(student,path+'/'+first+'/frame'),JSON.stringify(frame)));
  desk.show({...frame,view:'people'});
  await waitUntil(() => screen.frame()?.view === 'people');
  screen.connect(projector,item.id);
  await waitUntil(() => screen.frame()?.view === 'people');
  screen.stop();
  await waitUntil(() => desk.waiting() && !desk.active());
  desk.show(frame);
  await assertFails(set(ref(owner,path+'/'+first+'/frame'),JSON.stringify(frame)));
  screen.connect(projector,item.id);
  await waitUntil(() => screen.waiting());
  await desk.present(frame);
  await waitUntil(() => screen.active());
  await remove(ref(owner,path+'/'+first));
  assert.ok(screen.active());
  await replaceRoomDisplay(owner,item.id);
  await waitUntil(() => !screen.waiting() && !screen.active());
  assert.equal((await get(state)).exists(),false);
  await screen.present(frame);
  await waitUntil(() => desk.active());
  goOffline(projector);
  await waitUntil(() => !desk.active() && desk.waiting());
});

test('live progress counts online members with replies once and never shares the seat map', async t => {
  const item = {id:'ce65'.repeat(8),token:'de65'.repeat(8),title:'Progress',mode:'visitor'};
  const id = 'ab'.repeat(16), room = roomPath(item);
  const peer = env.authenticatedContext('peer2',provider('anonymous')).database();
  await open(owner,item);
  await join(visitor,item,'visitor');
  await join(peer,item,'peer2');
  const errors = [];
  const seat = '45'.repeat(16), other = '46'.repeat(16);
  await bindPresenceKey(visitor,item,'visitor',seat);
  await bindPresenceKey(peer,item,'peer2',other);
  const connection = (db, key, c) => ref(db,room+'/onlineSeats/'+key+'/'+c.repeat(20));
  await set(connection(visitor,seat,'a'),true);
  await set(connection(visitor,seat,'b'),true);
  await set(connection(peer,other,'c'),true);
  await saveRoomDraft(owner,item.id,{order:0,question:{kind:'poll',prompt:'Ready?',options:{a:'A',b:'B'},seconds:0}},id);
  await update(ref(owner,room+'/state'),{phase:'active',startedAt:serverTimestamp()});
  await publishActivity(owner,item.id,id);
  const round = (await get(ref(owner,room+'/published/'+id))).val();
  await setProgressVisibility(owner,item.id,{submissions:true,optionCounts:false});
  const stop = shareOnlineProgress(owner,item.id,id,e => errors.push(e));
  t.after(stop);
  const path = room+'/onlineProgress/'+id;
  const expect = async (count,total) => {
    await waitUntil(async () => {
      const value = (await get(ref(visitor,path))).val();
      return value?.count === count && value?.total === total;
    });
    assert.deepEqual((await get(ref(visitor,path))).val(),{count,total});
  };
  await expect(0,2);
  await assertFails(set(ref(visitor,path),{count:1,total:2}));
  await assertFails(set(ref(owner,path),{count:3,total:2}));
  await assertFails(get(ref(visitor,room+'/onlineSeats')));
  await assertFails(get(ref(visitor,room+'/optionCounts/'+id)));
  await submitActivityResponse(visitor,item.id,id,'visitor','b',round,null);
  await expect(1,2);
  await remove(connection(visitor,seat,'a'));
  await expect(1,2);
  await remove(connection(visitor,seat,'b'));
  await expect(0,1);
  await set(connection(visitor,seat,'d'),true);
  await expect(1,2);
  await setProgressVisibility(owner,item.id,{submissions:false,optionCounts:true});
  await assertFails(get(ref(visitor,path)));
  assert.equal((await get(ref(visitor,room+'/optionCounts/'+id+'/'+id+'/b'))).val(),1);
  assert.deepEqual(errors,[]);
});

test('only the owner can project the current invite until it expires or a new question starts', async () => {
  const item={id:'ce'.repeat(16),token:'cf'.repeat(16),mode:'visitor',title:'Projector'};
  await open(owner,item);
  await join(visitor,item,'visitor');
  const key=roomPath(item)+'/projectedQrUntil';
  const read=async()=> (await get(ref(owner,key))).val();
  const expires=async()=> (await get(ref(owner,invitePath(item)+'/expiresAt'))).val();
  const until=await expires();
  assert.equal(await read(),null);
  await assertFails(setProjectedQr(visitor,item.id,until));
  await assertFails(setProjectedQr(student,item.id,until));
  await assertFails(setProjectedQr(owner,item.id,until+1));
  await setProjectedQr(owner,item.id,until);
  assert.equal(await read(),until);
  await assertFails(get(ref(visitor,key)));
  await assertFails(setProjectedQr(visitor,item.id,null));
  await setProjectedQr(owner,item.id,null);
  assert.equal(await read(),null);
  await changePhase(owner,item.id,'active');
  await setProjectedQr(owner,item.id,until);
  const question=specimens.find(s=>s.question.kind==='essay');
  await saveRoomDraft(owner,item.id,{order:0,question:question.question},question.id);
  await publishActivity(owner,item.id,question.id);
  assert.equal(await read(),null);
  await setProjectedQr(owner,item.id,until);
  await changePhase(owner,item.id,'ended');
  assert.equal(await read(),null);
  await assertFails(setProjectedQr(owner,item.id,until));
  await reopenRoom(owner,item.id);
  assert.equal(await read(),null);
  await assertFails(setProjectedQr(owner,item.id,until));
  await setProjectedQr(owner,item.id,await expires());
  const past=Date.now()-1000;
  await env.withSecurityRulesDisabled(context=>set(ref(context.database(),invitePath(item)+'/expiresAt'),past));
  await assertFails(setProjectedQr(owner,item.id,past));
  await changePhase(owner,item.id,'ended');
});

test('the current rules marker is read-only, empty and private to the owner', async () => {
  assert.deepEqual(await checkWorkspaceRules(owner, 'teacher'), {status: 'current', assessment: true});
  assert.equal((await get(ref(owner, versionPath))).exists(), false);
  await assertFails(set(ref(owner, versionPath), true));
  await assertFails(get(ref(owner, base + '/rulesVersions/future')));
  for (const db of [student, visitor, publicDb]) await assertFails(get(ref(db, versionPath)));
  assert.deepEqual(await checkWorkspaceRules(student, 'student'), {status: 'notOwner', assessment: false});
});

test('the workbench detects an earlier release with working AI and recognizes a rules-only update', async () => {
  const projectId = 'demo-classpulse-rules-update';
  const source = await readFile(new URL('../database.rules.json', import.meta.url), 'utf8');
  const previous = JSON.parse(source);
  delete previous.rules.oOoInterAct.rulesVersions[versionPath.split('/').at(-1)];
  const configure = rules => initializeTestEnvironment({projectId, database: {host, port: Number(port), rules}});
  const initial = await configure(JSON.stringify(previous));
  let updated;
  try {
    await initial.clearDatabase();
    await initial.withSecurityRulesDisabled(context => set(ref(context.database(), base + '/ownerUid'), 'teacher'));
    const db = initial.authenticatedContext('teacher', google(ownerEmail)).database();
    assert.deepEqual(await checkWorkspaceRules(db, 'teacher'), {status: 'outdated', assessment: true});
    updated = await configure(source);
    assert.deepEqual(await checkWorkspaceRules(db, 'teacher'), {status: 'current', assessment: true});
  } finally {
    await updated?.cleanup();
    await initial.cleanup();
  }
});

test('the Gemini check follows Firebase owner changes and excludes other signed-in accounts', async () => {
  function grant(db, uid) {
    const user = {
      uid, providerData: [{providerId: 'google.com', uid: 'google-' + uid}],
      getIdTokenResult: async () => ({
        signInProvider: 'google.com',
        claims: {sub: uid, aud: projectId, iss: 'https://securetoken.google.com/' + projectId}
      })
    };
    return teacherGeminiIdentity({db, auth: {app: db.app, currentUser: user}}, user, () => true);
  }
  const teacher = grant(owner, 'teacher');
  const other = grant(student, 'student');
  const assignOwner = uid => env.withSecurityRulesDisabled(context => set(ref(context.database(), base + '/ownerUid'), uid));
  assert.equal(await teacher.verifyOwner(), true);
  assert.equal(await other.verifyOwner(), false);
  try {
    await assignOwner('student');
    assert.equal(await teacher.verifyOwner(), false);
    assert.equal(await other.verifyOwner(), true);
  } finally {
    await assignOwner('teacher');
  }
});

function classroomLogin(t) {
  const user = {
    uid:'teacher', email:ownerEmail, providerData:[{providerId:'google.com', uid:'google-teacher'}],
    getIdTokenResult:async () => ({
      signInProvider:'google.com',
      claims:{sub:'teacher', aud:projectId, iss:'https://securetoken.google.com/' + projectId}
    })
  };
  const session = {db:owner, auth:{app:owner.app, currentUser:user}};
  const state = {
    session, subject:'google-teacher', permissions:['serviceusage.services.use'],
    driveStatus:200, googleStatus:200, calls:[]
  };
  const drive = new DriveSession(() => googleAuth.expired());
  const googleAuth = new TeacherGoogle(() => state.session, drive, account => state.account = account);
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return original(input, init);
    state.calls.push([url.hostname, new Headers(init.headers).get('Authorization')]);
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/about') {
      return Response.json({user:{emailAddress:ownerEmail}}, {status:state.driveStatus});
    }
    if (url.hostname === 'openidconnect.googleapis.com') return Response.json({sub:state.subject}, {status:state.googleStatus});
    if (url.hostname === 'cloudresourcemanager.googleapis.com') return Response.json({permissions:state.permissions});
    throw new Error('Unexpected request during authorization');
  });
  return {state, drive, googleAuth, session, login:token => googleAuth.accept(session, user, token)};
}

test('one classroom grant survives owner setup and is reused until logout or project change', async t => {
  const {state, googleAuth, session, login} = classroomLogin(t);
  state.session = undefined;
  await login('combined');
  assert.equal(state.account, ownerEmail);
  assert.equal(googleAuth.ready(), false);
  state.session = session;
  await Promise.all([googleAuth.prepare(), googleAuth.prepare()]);
  assert.equal(googleAuth.ready(), true);
  assert.deepEqual(state.calls, ['www.googleapis.com', 'openidconnect.googleapis.com', 'cloudresourcemanager.googleapis.com']
    .map(host => [host, 'Bearer combined']));
  const access = googleAuth.access(() => true);
  assert.equal(await access.authorize(), 'combined');
  assert.equal(await googleAuth.access(() => true).authorize(), 'combined');
  state.session = {...session};
  await assert.rejects(access.authorize(), /專案已變更/);
  state.session = session;
  session.auth.currentUser = null;
  await assert.rejects(access.authorize(), /帳號/);
  googleAuth.clear();
  assert.equal(state.account, undefined);
  assert.equal(googleAuth.ready(), false);
  assert.throws(() => googleAuth.access(() => true), /授權/);
});

test('partial Google authorization preserves the available service and replacing it invalidates old access', async t => {
  const {state, googleAuth, login} = classroomLogin(t);
  state.driveStatus = 403;
  await login('ai-only');
  assert.equal(googleAuth.ready(), true);
  assert.equal(state.account, undefined);
  assert.match(googleAuth.driveIssue(), /拒絕/);
  const access = googleAuth.access(() => true);
  state.driveStatus = 200;
  state.permissions = [];
  await login('drive-only');
  assert.equal(state.account, ownerEmail);
  assert.equal(googleAuth.ready(), false);
  assert.match(googleAuth.issue(), /無權使用/);
  await assert.rejects(access.authorize());
});

test('expired grants on either service or a different Google subject clear the shared credentials', async t => {
  const {state, drive, googleAuth, login} = classroomLogin(t);
  await login('first');
  const old = googleAuth.access(() => true);
  state.googleStatus = 401;
  await assert.rejects(drive.imageAccount(), /失效/);
  assert.equal(googleAuth.ready(), false);
  assert.equal(state.account, undefined);
  await assert.rejects(old.authorize());
  await login('expired');
  assert.match(googleAuth.issue(), /失效/);
  assert.equal(drive.account, undefined);
  state.googleStatus = 200;
  state.subject = 'google-someone-else';
  await login('wrong-account');
  assert.match(googleAuth.issue(), /帳號與房主不符/);
  assert.equal(drive.account, undefined);
  assert.equal(googleAuth.ready(), false);
});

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
  const folder = base + '/driveDirectories/' + courseId;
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
  const entry = ref(owner, sheetArchivePath(item));
  await assertSucceeds(update(entry, {lease: {...archive.lease, id: crypto.randomUUID(), startedAt: serverTimestamp()}}));
  await assertSucceeds(update(entry, {savedAt: serverTimestamp(), savedEndedAt: archive.lease.endedAt, analyticsVersion: 1, lease: null}));
  assert.equal((await get(entry)).child('analyticsVersion').val(), 1);
  await assertFails(remove(ref(owner, sheetArchivePath(item) + '/analyticsVersion')));
  await assertFails(update(entry, {lease: {...archive.lease, id: crypto.randomUUID(), startedAt: serverTimestamp()}}));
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

test('a room question can be saved independently of publication and only unissued drafts stay editable', async () => {
  const item = {id:'af01'.repeat(8),token:'af02'.repeat(8),mode:'visitor',title:'Reuse'};
  const issued = 'af03'.repeat(8), pending = 'af04'.repeat(8), removable = 'af05'.repeat(8);
  const original = {
    kind:'quiz', prompt:'選擇一項', material:'共用資料', seconds:20, options:{a:'甲',b:'乙'}, correct:'b', points:6,
    image:'https://drive.google.com/file/d/sampleImage/view', optionColors:{a:'#217754'}, ai:{classFeedback:true},
    notes:{courseInstructions:'course',categoryInstructions:'category',instructions:'review',explanation:'why'}
  };
  const path = roomPath(item) + '/drafts/';
  await open(owner,item);
  await saveRoomDraft(owner,item.id,{order:0,question:original},issued);
  await saveRoomDraft(owner,item.id,{order:1,question:original},pending);
  await saveRoomDraft(owner,item.id,{order:2,question:original},removable);
  await assertFails(deleteRoomDraft(visitor,item.id,removable));
  await assertSucceeds(deleteRoomDraft(owner,item.id,removable));
  await changePhase(owner,item.id,'active');
  await publishActivity(owner,item.id,issued);
  const draft = (await get(ref(owner,path + issued))).val();
  await assertFails(saveRoomDraft(owner,item.id,draft,issued));
  await assertFails(deleteRoomDraft(owner,item.id,issued));
  await saveRoomDraft(owner,item.id,{order:2,question:original},removable);
  await assertSucceeds(deleteRoomDraft(owner,item.id,removable));
  assert.equal((await get(ref(owner,path+removable))).exists(),false);
  assert.deepEqual((await get(ref(owner,path+pending))).val(),{order:1,question:original});
  assert.equal(await addRoomQuestionToBank(owner,draft.question,{name:'測試收藏'}),true);
  const category = (await bankCategories(owner)).find(c => c.name === '測試收藏');
  const stored = async () => Object.values((await get(ref(owner,bankPath+'/questions'))).val()).filter(q => q.categoryId === category.id);
  assert.deepEqual(await stored(),[{...original,categoryId:category.id,notes:{instructions:'review',explanation:'why'}}]);
  assert.equal(await addRoomQuestionToBank(owner,draft.question,category),false);
  assert.equal(await addRoomQuestionToBank(owner,{...draft.question,points:7},{id:category.id}),true);
  assert.deepEqual((await stored()).map(q=>q.points).sort(),[6,7]);
  assert.deepEqual((await get(ref(owner,path+issued))).val(),draft);
  await assertFails(addRoomQuestionToBank(visitor,original,{name:'denied'}));
  await assertFails(addRoomQuestionToBank(owner,original,{id:'fe01'.repeat(8)}));
  await changePhase(owner,item.id,'ended');
  const edit = {order:1,question:{...original,prompt:'修訂'}};
  await assertSucceeds(saveRoomDraft(owner,item.id,edit,pending));
  await assertFails(saveRoomDraft(visitor,item.id,edit,pending));
  await assertFails(saveRoomDraft(owner,item.id,{...edit,order:0},issued));
  await assertFails(saveRoomDraft(owner,item.id,{...edit,order:2},pending));
  await assertFails(saveRoomDraft(owner,item.id,edit));
  await assertFails(deleteRoomDraft(owner,item.id,pending));
});

test('saving room formats to a category keeps option media, keys, rubrics and scoring settings', async () => {
  const id = await saveCategory(owner,'題型測試');
  for (const {question} of specimens) {
    const source = {...question,notes:{...question.notes,rubric:'配分說明',courseInstructions:'當期課程'}};
    assert.equal(await addRoomQuestionToBank(owner,source,{id}),true,question.kind);
    assert.equal(await addRoomQuestionToBank(owner,source,{id}),false,question.kind);
  }
  const stored = (await get(ref(owner,bankPath+'/questions'))).val();
  const copies = Object.values(stored).filter(q => q.categoryId === id);
  assert.equal(copies.length,specimens.length);
  for (const {question} of specimens) {
    assert.deepEqual(copies.find(q=>q.kind===question.kind),
      {...question,notes:{...question.notes,rubric:'配分說明'},categoryId:id});
  }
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

test('speed quiz locks the first reply and scopes ranking publication to a closed round or room', async () => {
  const item = {id: '17'.repeat(16), token: '71'.repeat(16), mode: 'visitor', title: 'Speed quiz'};
  const path = roomPath(item);
  const first = '18'.repeat(16);
  const second = '81'.repeat(16);
  const roundPath = id => path + '/published/' + id;
  const round = async id => (await get(ref(visitor, roundPath(id)))).val();
  const leaderboard = ref(owner, path + '/speedLeaderboard');
  const participantBoard = ref(visitor, path + '/speedLeaderboard');
  const ownReplyPath = path + '/replies/' + first + '/visitor';
  const ownReply = ref(visitor, ownReplyPath);
  const quiz = {kind: 'quiz', prompt: 'Pick B', seconds: 0, options: {a: 'A', b: 'B'}, correct: 'b', points: 3};
  await open(owner, item);
  await join(visitor, item, 'visitor', {label: 'Player'});
  await set(ref(owner, path + '/drafts/' + first), {order: 0, question: quiz});
  await set(ref(owner, path + '/drafts/' + second), {order: 1, question: {...quiz, seconds: 1}});
  await update(ref(owner, path + '/state'), {phase: 'active', startedAt: serverTimestamp()});
  await assertSucceeds(publishActivity(owner, item.id, first, true));
  const opened = await round(first);
  assert.equal(opened.question.seconds, 20);
  assert.equal(opened.question.correct, undefined);
  assert.equal(opened.trackOptions, undefined);
  await assertFails(set(ref(owner, roundPath(first) + '/closedAt'), opened.openedAt + 20000));
  await assertFails(set(leaderboard, {activityId: first, cutoff: opened.openedAt, rounds: 1}));
  await assertFails(update(ref(visitor), {
    [ownReplyPath]: {value: 'b', receivedAt: opened.openedAt - 1},
    [path + '/responseCounts/' + first]: increment(1)
  }));
  await assertSucceeds(submitActivityResponse(visitor, item.id, first, 'visitor', 'b', opened, null));
  await assertFails(set(ownReply, {value: 'a', receivedAt: serverTimestamp()}));
  await assertFails(set(ownReply, {value: 'b', receivedAt: serverTimestamp()}));
  await assertFails(remove(ownReply));
  await assertSucceeds(closeActivity(owner, item.id, first));
  await assertFails(update(ref(owner), {
    [path + '/currentActivityId']: first,
    [roundPath(first) + '/closedAt']: null,
    [roundPath(first) + '/resumedAt']: serverTimestamp()
  }));
  await assertSucceeds(publishActivityResult(owner, item.id, first, true));
  assert.equal((await round(first)).result.points, 1000);
  await assertSucceeds(publishSpeedLeaderboard(owner, item.id, first, true));
  assert.equal((await get(leaderboard)).exists(), false);
  assert.ok((await get(ref(owner, path + '/speedGrades/' + first + '/visitor'))).val() > 0);
  await assertSucceeds(publishSpeedLeaderboard(owner, item.id, first));
  await assertFails(get(participantBoard));
  const board = (await get(leaderboard)).val();
  assert.equal(board.activityId, first);
  assert.deepEqual(Object.keys(board.entries[0]).sort(), ['label', 'rank', 'score']);
  assert.equal(board.entries[0].label, 'Player');
  assert.ok(board.entries[0].score > 0);
  await assertFails(set(participantBoard, board));
  await assertFails(get(ref(student, path + '/speedLeaderboard')));
  await assertFails(get(ref(publicDb, path + '/speedLeaderboard')));

  await assertSucceeds(publishActivity(owner, item.id, second, true));
  const next = await round(second);
  assert.equal(next.question.seconds, 1);
  await assertFails(set(leaderboard, board));
  await new Promise(resolve => setTimeout(resolve, 1100));
  await assertFails(submitActivityResponse(visitor, item.id, second, 'visitor', 'b', next, null));
  await assertSucceeds(closeActivity(owner, item.id, second, next.openedAt + 1000));
  assert.equal((await round(second)).closedAt, next.openedAt + 1000);
  await assertSucceeds(publishSpeedLeaderboard(owner, item.id, second));
  await hideSpeedLeaderboard(owner, item.id, board);
  assert.equal((await get(leaderboard)).child('activityId').val(), second);
  assert.equal((await get(leaderboard)).child('rounds').val(), 2);
  await update(ref(owner, path + '/state'), {phase: 'ended', endedAt: serverTimestamp()});
  await assertSucceeds(publishSpeedLeaderboard(owner, item.id, null));
  const final = (await get(leaderboard)).val();
  assert.equal(final.activityId, undefined);
  assert.deepEqual(final.entries, board.entries);
  await assertSucceeds(remove(leaderboard));
  assert.equal((await get(leaderboard)).exists(), false);
});

test('configured speed scoring is immutable, validated by the database and only shares the chosen ranking', async () => {
  const item = {id: '62'.repeat(16), token: '26'.repeat(16), title: 'Challenge', mode: 'visitor'};
  const path = roomPath(item);
  const id = '63'.repeat(16);
  const quiz = {kind: 'quiz', prompt: 'Choose', seconds: 0, options: {a: 'A', b: 'B'}, correct: 'a', points: 1};
  const peer = env.authenticatedContext('peer', provider('anonymous')).database();
  const config = {...defaultQuizSettings, mode: 'challenge', maxPoints: 2000, weight: 0.9, frequency: 'each', anonymous: true, limit: 3, autoAdvance: true};
  await open(owner, item);
  await join(visitor, item, 'visitor');
  await join(peer, item, 'peer');
  const defaults = ref(owner, path + '/liveQuizDefaults');
  await assertSucceeds(set(defaults, config));
  await assertFails(get(ref(visitor, path + '/liveQuizDefaults')));
  await assertFails(set(defaults, {...config, maxPoints: 3000}));
  for (const advanceSeconds of [0,1.5,3601]) await assertFails(set(defaults,{...config,advanceSeconds}));
  await set(ref(owner, path + '/drafts/' + id), {order: 0, question: quiz});
  await update(ref(owner, path + '/state'), {phase: 'active', startedAt: serverTimestamp()});
  await assertSucceeds(publishActivity(owner, item.id, id, config));
  const published = ref(owner, path + '/published/' + id);
  const opened = (await get(published)).val();
  assert.deepEqual(opened.quizSettings, config);
  await assertFails(update(published, {'quizSettings/weight': 0.2}));
  const reply = ref(visitor, path + '/replies/' + id + '/visitor');
  await assertFails(set(reply, {value: 'a', receivedAt: serverTimestamp(), windowOpenedAt: opened.openedAt - 1}));
  await new Promise(resolve => setTimeout(resolve, 520));
  await assertSucceeds(submitActivityResponse(visitor, item.id, id, 'visitor', 'a', opened, null));
  const saved = (await get(reply)).val();
  assert.equal(saved.windowOpenedAt, opened.openedAt);
  await closeActivity(owner, item.id, id);
  await assertSucceeds(publishSpeedLeaderboard(owner, item.id, id, true));
  const gradePath = path + '/speedGrades/' + id + '/visitor';
  const score = speedQuizPoints('a', saved, opened.openedAt, config.seconds, Infinity, config);
  assert.ok(score > 1000 && score < 2000);
  assert.equal((await get(ref(owner, gradePath))).val(), score);
  await assertFails(set(ref(owner, gradePath), score + 1));
  await assertFails(set(ref(visitor, gradePath), score));
  await assertFails(get(ref(peer, gradePath)));
  const personalPath = path + '/speedPersonal/visitor';
  await assertFails(get(ref(visitor, personalPath)));
  await assertFails(get(ref(peer, personalPath)));
  await assertFails(get(ref(peer, path + '/speedLeaderboard')));
  const board = (await get(ref(owner, path + '/speedLeaderboard'))).val();
  assert.equal(board.entries[0].label, '學員 1');
  await publishActivityResult(owner,item.id,id,true);
  const tick = path + '/published/' + id + '/result/advanceStartedAt';
  await assertFails(set(ref(visitor,tick),serverTimestamp()));
  await set(ref(owner,tick),serverTimestamp());
  assert.ok((await get(ref(visitor,tick))).val() >= saved.receivedAt);
  assert.equal((await get(ref(visitor,path+'/published/'+id+'/result/correct'))).val(),'a');
  assert.equal((await get(ref(owner,path+'/quizLeaders/'+id+'/0/label'))).val(),'學員 1');
  await assertFails(get(ref(visitor,path+'/quizLeaders/'+id)));
  await replaceRoomDisplay(owner,item.id);
  await publishActivityResult(owner,item.id,id,true,true);
  assert.equal((await get(ref(visitor,tick))).exists(),false);
  assert.equal((await get(ref(owner,gradePath))).val(),score);
  await publishSpeedLeaderboard(owner, item.id, id, true);
  assert.equal((await get(ref(owner, path + '/speedLeaderboard'))).exists(), false);
  const nextId = '64'.repeat(16), paused = ref(owner, path + '/speedAdvancePausedFor');
  await set(ref(owner, path + '/drafts/' + nextId), {order: 1, question: quiz});
  await publishSpeedLeaderboard(owner, item.id, id);
  assert.equal((await get(paused)).val(), id);
  await assertFails(publishActivity(owner, item.id, nextId, config, id));
  await assertSucceeds(remove(paused));
  await assertFails(publishActivity(owner, item.id, nextId, config, nextId));
  await assertSucceeds(publishActivity(owner, item.id, nextId, config, id));
  await closeActivity(owner, item.id, nextId);
  await update(ref(owner, path + '/state'), {phase: 'ended', endedAt: serverTimestamp()});
  await publishSpeedLeaderboard(owner, item.id, null);
  assert.equal((await get(ref(owner, path + '/speedLeaderboard/ceremony'))).val(), true);
  let writes = 0;
  const drive = {
    account: ownerEmail,
    generateId: async () => crypto.randomUUID(),
    ensureFolder: async (id, name, project, key, parent) => {
      assert.equal(!!parent, key !== 'home');
    },
    findRoomSheet: async (project, room, parent) => {
      assert.ok(parent);
      return 'classroom_sheet';
    },
    writeRoomSheet: async (fileId, roomId, overview, members, tables, archive) => {
      assert.equal(fileId, 'classroom_sheet');
      assert.equal(roomId, item.id);
      await archive.verifyLease();
      assert.equal(members.length, 3);
      assert.ok(overview.length > 1);
      const rows = Object.fromEntries(tables.map(t => [t.title, t.rows]));
      assert.equal(rows['競答排名'][1][2], score);
      assert.equal(rows['作答熱圖'].length, 3);
      assert.ok(rows['活動分析'].some(r => r[0] === '整體答對率 (%)' && r[1] === 100));
      writes++;
    }
  };
  assert.equal(await saveRoomSpreadsheet(owner, drive, projectId, item.id), 'classroom_sheet');
  assert.equal(await saveRoomSpreadsheet(owner, drive, projectId, item.id), 'classroom_sheet');
  assert.equal(writes, 1);
  assert.equal((await get(ref(owner, path + '/sheetArchive/analyticsVersion'))).val(), 1);
});

test('new clients publish and accept anonymous answers with rules that predate reply timing', async () => {
  const rules = JSON.parse(await readFile(new URL('../database.rules.json', import.meta.url), 'utf8'));
  const schema = rules.rules.oOoInterAct.rooms.$room;
  delete rules.rules.oOoInterAct.rulesVersions;
  delete rules.rules.oOoInterAct.capabilities;
  delete schema.showOptionCounts;
  delete schema.answerShowcase;
  delete schema.projectedQrUntil;
  schema.optionCounts.$activity['.read'] = schema.optionCounts.$activity['.read'].replace("child('showOptionCounts').val() === true", "child('progressMemberBaseline').isNumber()");
  delete schema.published.$activity.trackReplyTiming;
  delete schema.replies.$activity.$uid.windowOpenedAt;
  delete schema.replies.$activity.$uid.answers.$draft.engagedMs;
  const legacy = await initializeTestEnvironment({projectId: 'demo-classpulse-legacy-replies', database: {host, port: Number(port), rules: JSON.stringify(rules)}});
  try {
    await legacy.clearDatabase();
    await legacy.withSecurityRulesDisabled(context => set(ref(context.database(), base + '/ownerUid'), 'teacher'));
    const teacher = legacy.authenticatedContext('teacher', google(ownerEmail)).database();
    assert.deepEqual(await checkWorkspaceRules(teacher, 'teacher'), {status: 'outdated', assessment: false});
    const guest = legacy.authenticatedContext('guest', provider('anonymous')).database();
    const item = room('a', 'visitor'), path = roomPath(item);
    const [single, first, second] = ['a0', 'a1', 'a2'].map(id => id.repeat(16));
    const question = {kind: 'poll', prompt: '投票', options: {a: '甲', b: '乙'}, seconds: 0};
    await open(teacher, item);
    await join(guest, item, 'guest');
    await assert.rejects(setProgressVisibility(teacher, item.id, {submissions: true, optionCounts: false}), /最新版資料庫規則/);
    assert.equal((await get(ref(teacher, path + '/progressMemberBaseline'))).exists(), false);
    await update(ref(teacher, path + '/drafts'), Object.fromEntries([single, first, second].map((id, order) => [id, {order, question}])));
    await update(ref(teacher, path + '/state'), {phase: 'active', startedAt: serverTimestamp()});
    await publishActivity(teacher, item.id, single);
    const published = async id => (await get(ref(guest, path + '/published/' + id))).val();
    const reply = async id => (await get(ref(guest, path + '/replies/' + id + '/guest'))).val();
    const poll = await published(single);
    assert.equal(poll.trackReplyTiming, undefined);
    await submitActivityResponse(guest, item.id, single, 'guest', 'b', poll, null);
    assert.equal((await reply(single)).windowOpenedAt, undefined);
    await closeActivity(teacher, item.id, single);
    await assertFails(submitActivityResponse(guest, item.id, single, 'guest', 'a', poll, await reply(single)));
    assert.match(await replyDenialMessage(guest, item.id, single, 'guest', 0), /已截止/);
    await publishActivityForm(teacher, item.id, [first, second], '表單', 0);
    const formId = (await get(ref(guest, path + '/currentActivityId'))).val(), form = await published(formId);
    await submitActivityResponse(guest, item.id, formId, 'guest', {[first]: 'a'}, form, null, {[first]: 1});
    await reviseActivityForm(guest, item.id, formId, 'guest', {[first]: 'b', [second]: 'a'}, form, await reply(formId), {[first]: 2, [second]: 1});
    const saved = await reply(formId);
    assert.deepEqual([saved.answers[first].value, saved.answers[second].value, saved.answers[first].engagedMs], ['b', 'a', undefined]);
    assert.equal((await get(ref(teacher, path + '/responseCounts/' + formId))).val(), 1);
    assert.deepEqual((await get(ref(teacher, path + '/optionCounts/' + formId + '/' + first))).val(), {a: 0, b: 1});
  } finally { await legacy.cleanup(); }
});

test('timed text and image multi-select rounds lock submissions and rank fractional credit using receipt time', async () => {
  const item = {id:'ca7f'.repeat(8), token:'da7f'.repeat(8), title:'Multi quiz', mode:'visitor'};
  const path = roomPath(item);
  const [id, first, second, last] = ['a7','b7','c7','d7'].map(k=>k.repeat(16));
  const multi = {kind:'multi', prompt:'Pick four', seconds:20, correct:'1,2,3,4', points:10,
    spec:{version:1,items:['A','B','C','D','E','F'],multiScoring:'proportional'}};
  const picture = {...multi,kind:'picture',spec:{...multi.spec,multiple:true,
    media:multi.spec.items.map(v=>'https://drive.google.com/file/d/testThumb'+v+'/view')}};
  const single = {kind:'quiz',prompt:'Pick B',seconds:20,options:{a:'A',b:'B'},correct:'b',points:1};
  const group = makeQuizGroup('混合競答',defaultQuizSettings,[
    {id:first,question:multi}, {id:second,question:picture,scoring:{mode:'accuracy',weight:0,maxPoints:500}},
    {id:last,question:single}
  ],1);
  await open(owner,item);
  await join(visitor,item,'visitor');
  await saveQuizGroup(owner,item.id,id,group);
  await assertFails(get(ref(visitor,path+'/quizGroups/'+id)));
  await update(ref(owner,path+'/state'),{phase:'active',startedAt:serverTimestamp()});
  const read = async key => (await get(ref(visitor,path+'/'+key))).val();
  const send = async (key,value,rank) => {
    await publishQuizGroupItem(owner,item.id,id,group,key);
    const round = await read('published/'+key);
    assert.equal(round.question.correct,undefined);
    assert.equal(round.question.notes,undefined);
    if (round.question.spec) {
      assert.equal(round.question.spec.multiScoring,'proportional');
      await assertFails(update(ref(visitor),{
        [path+'/replies/'+key+'/visitor']:{value:'["invalid"]',receivedAt:serverTimestamp()},
        [path+'/responseCounts/'+key]:increment(1)
      }));
    }
    if (key === first) await new Promise(resolve=>setTimeout(resolve,620));
    await submitActivityResponse(visitor,item.id,key,'visitor',value,round,null);
    const reply = await read('replies/'+key+'/visitor');
    await assertFails(set(ref(visitor,path+'/replies/'+key+'/visitor'),{value,receivedAt:serverTimestamp()}));
    await closeActivity(owner,item.id,key);
    if (round.question.spec) await assertFails(set(ref(owner,path+'/speedGrades/'+key+'/visitor'),0));
    await publishActivityResult(owner,item.id,key,true);
    const result = await read('published/'+key+'/result');
    assert.equal(result.correct,group.items[key].question.correct);
    const points = speedQuizPoints(result.correct,reply,round.openedAt,round.question,Infinity,round.quizSettings);
    await publishSpeedLeaderboard(owner,item.id,key);
    const entry = (await get(ref(owner,path+'/speedLeaderboard/entries/0'))).val();
    const rankings = ref(owner,path+'/quizLeaders/'+key);
    await assertFails(read('quizLeaders/'+key));
    await assertFails(read('speedLeaderboard'));
    assert.equal(result.leaders,undefined);
    assert.equal(entry.score,rank+points);
    assert.deepEqual((await get(rankings)).val(),[{rank:1, label:'Participant', score:entry.score}]);
    await setResultAnswers(owner,item.id,key,await read('published/'+key+'/closedAt'),false);
    assert.equal((await get(rankings)).exists(),false);
    await setResultAnswers(owner,item.id,key,await read('published/'+key+'/closedAt'),true);
    assert.equal((await get(rankings)).child('0/score').val(),entry.score);
    await assertFails(read('speedPersonal/visitor'));
    return {entry,points};
  };
  const a = await send(first,'["1,2,3,5"]',0);
  assert.equal(await read('quizReports/visitor'),null);
  assert.ok(a.points>0 && a.points<250);
  assert.equal(a.entry.streak,0);
  const b = await send(second,'["1,2,3,4"]',a.entry.score);
  assert.deepEqual([b.points,b.entry.streak],[500,1]);
  const c = await send(last,'b',b.entry.score);
  assert.equal(c.entry.streak,2);
  const report = await read('quizReports/visitor/'+id);
  assert.equal(report.score,c.entry.score);
  assert.deepEqual(report.rounds,{[first]:1,[second]:2,[last]:3});
  assert.equal(report.finalId,last);
  assert.equal(report.title,group.title);
});

test('only an automatic quiz reaching its deadline projects the final ranking without a teacher click',async()=>{
  const item={id:'cc41'.repeat(8),token:'dd41'.repeat(8),title:'Final rankings',mode:'visitor'};
  const path=roomPath(item);
  const question={kind:'quiz',prompt:'A or B?',options:{a:'A',b:'B'},correct:'a',points:1,seconds:0};
  const rank=ref(owner,path+'/speedLeaderboard');
  await open(owner,item);
  await join(visitor,item,'visitor');
  const peer=env.authenticatedContext('peer',provider('anonymous')).database();
  await join(peer,item,'peer');
  await update(ref(owner,path+'/state'),{phase:'active',startedAt:serverTimestamp()});
  const cases=[
    {settings:{autoAdvance:false},timed:false},
    {settings:{autoAdvance:true,frequency:'final'},timed:false},
    {settings:{autoAdvance:false,frequency:'each'},timed:true},
    {settings:{autoAdvance:true},timed:true},
    {settings:{autoAdvance:true,frequency:'three',ceremony:false},timed:true},
    {settings:{autoAdvance:true,frequency:'off'},timed:true},
    {settings:{autoAdvance:true,mode:'none',weight:0},timed:true}
  ];
  for(const [index,{settings,timed}] of cases.entries()){
    const id=('a'+index).repeat(16), key=('b'+index).repeat(16);
    const quiz=makeQuizGroup('競答 '+index,{...defaultQuizSettings,seconds:timed ? 1 : 30,...settings},[{id:key,question}],1);
    await saveQuizGroup(owner,item.id,id,quiz);
    await publishQuizGroupItem(owner,item.id,id,quiz,key);
    const round=ref(owner,path+'/published/'+key);
    const opened=(await get(round)).val();
    await submitActivityResponse(visitor,item.id,key,'visitor','a',opened,null);
    await submitActivityResponse(peer,item.id,key,'peer','b',opened,null);
    const own=ref(visitor,path+'/quizReports/visitor/'+id);
    const personal=ref(owner,path+'/quizReports/visitor/'+id);
    await assertFails(set(personal,{title:quiz.title,finalId:key,closedAt:1,rounds:{[key]:1},players:0}));
    if(timed) await new Promise(resolve=>setTimeout(resolve,1050));
    await closeActivity(owner,item.id,key,timed ? opened.openedAt+1000 : undefined);
    await publishSpeedLeaderboard(owner,item.id,key,true);
    const report=(await get(own)).val();
    assert.equal(report.finalId,key);
    assert.equal(report.players,settings.mode==='none' ? 0 : 2);
    assert.equal(report.rank,settings.mode==='none' ? undefined : 1);
    const other=(await get(ref(peer,path+'/quizReports/peer/'+id))).val();
    assert.equal(other.rank,settings.mode==='none' ? undefined : 2);
    assert.equal(other.score,settings.mode==='none' ? undefined : 0);
    await assertFails(get(ref(peer,path+'/quizReports/visitor/'+id)));
    await assertFails(get(ref(visitor,path+'/quizReports')));
    await assertFails(set(own,report));
    await assertFails(update(personal,{correct:'a'}));
    if(settings.frequency==='off' || settings.mode==='none'){
      assert.equal((await get(rank)).exists(),false);
      continue;
    }
    if(!timed || !settings.autoAdvance){
      assert.equal((await get(rank)).exists(),false);
      if(settings.autoAdvance){
        await publishActivityResult(owner,item.id,key,true);
        assert.equal((await get(ref(owner,path+'/quizLeaders/'+key))).exists(),false);
      }
      await publishSpeedLeaderboard(owner,item.id,key);
    }
    const board=(await get(rank)).val();
    assert.equal(board?.groupFinal,true);
    assert.equal(board.activityId,key);
    assert.equal(board.inline,undefined);
    assert.equal(board.ceremony,settings.ceremony===false ? undefined : true);
    assert.equal(board.entries[0].rank,1);
    await assertFails(get(ref(visitor,path+'/speedLeaderboard')));
    await hideSpeedLeaderboard(owner,item.id,{...board,cutoff:board.cutoff-1});
    assert.deepEqual((await get(rank)).val(),board);
    await hideSpeedLeaderboard(owner,item.id,board);
    await publishSpeedLeaderboard(owner,item.id,key,true);
    assert.equal((await get(rank)).exists(),false);
    assert.equal(resultDisplayEnded((await get(round)).val()),true);
    assert.deepEqual((await get(own)).val(),report);
    await publishActivityResult(owner,item.id,key,true,true);
    assert.equal(resultDisplayEnded((await get(round)).val()),false);
    assert.equal((await get(round)).child('result/correct').val(),'a');
    await publishSpeedLeaderboard(owner,item.id,key);
    await hideSpeedLeaderboard(owner,item.id,(await get(rank)).val());
    assert.equal(resultDisplayEnded((await get(round)).val()),true);
  }
});

test('only the owner can remove an unchanged, unstarted quiz before the room ends', async () => {
  const item = {id: 'ca91'.repeat(8), token: 'da91'.repeat(8), title: 'Remove quiz', mode: 'visitor'};
  const path = roomPath(item);
  const id = 'a'.repeat(32), other = 'b'.repeat(32), first = 'c'.repeat(32), second = 'd'.repeat(32);
  const question = {kind: 'quiz', prompt: 'Review', options: {a: 'Yes', b: 'No'}, correct: 'a', points: 1, seconds: 0};
  const picks = [first, second].map(key => ({id: key, question}));
  const group = makeQuizGroup('暖身', defaultQuizSettings, picks, 1);
  const target = path + '/quizGroups/' + id;
  await open(owner, item);
  await join(visitor, item, 'visitor');
  await saveQuizGroup(owner, item.id, id, group);
  await assertFails(remove(ref(visitor, target)));
  await assertFails(remove(ref(student, target)));
  const revised = makeQuizGroup('暖身二', defaultQuizSettings, picks, 2);
  await saveQuizGroup(owner, item.id, id, revised);
  await assert.rejects(deleteQuizGroup(owner, item.id, id, group.saveId), /競答已更新/);
  assert.equal((await get(ref(owner, target))).val().saveId, revised.saveId);
  await deleteQuizGroup(owner, item.id, id, revised.saveId);
  assert.equal((await get(ref(owner, target))).exists(), false);
  await update(ref(owner, path + '/state'), {phase: 'active', startedAt: serverTimestamp()});
  await assertFails(publishQuizGroupItem(owner, item.id, id, revised, first));
  await saveQuizGroup(owner, item.id, id, group);
  const single = makeQuizGroup('單題', defaultQuizSettings, [{id: 'e'.repeat(32), question}], 1);
  await saveQuizGroup(owner, item.id, other, single);
  await publishQuizGroupItem(owner, item.id, id, group, first);
  await assertFails(deleteQuizGroup(owner, item.id, id, group.saveId));
  await deleteQuizGroup(owner, item.id, other, single.saveId);
  assert.deepEqual(Object.keys((await get(ref(owner, path + '/quizGroups'))).val()), [id]);
  assert.equal((await get(ref(owner, path + '/currentActivityId'))).val(), first);
  await closeActivity(owner, item.id, first);
  await assertFails(remove(ref(owner, target)));
  await saveQuizGroup(owner, item.id, other, single);
  await update(ref(owner, path + '/state'), {phase: 'ended', endedAt: serverTimestamp()});
  await assertFails(remove(ref(owner, path + '/quizGroups/' + other)));
});

test('two saved Live Quiz groups reuse a source with private ordered questions and independent results', async () => {
  const item = {id: 'c1'.repeat(16), token: 'd1'.repeat(16), title: 'Two quizzes', mode: 'visitor'};
  const path = roomPath(item);
  const a = 'a1'.repeat(16), b = 'a2'.repeat(16), first = 'b1'.repeat(16), second = 'b2'.repeat(16), other = 'b3'.repeat(16);
  const question = {kind: 'quiz', prompt: 'Review', options: {a: 'Yes', b: 'No'}, correct: 'a', points: 1, seconds: 0};
  const picks = [first, second].map(id => ({id, question, source: 'bank/' + id}));
  const config = {...defaultQuizSettings, mode: 'accuracy', weight: 0, frequency: 'final', autoAdvance: true, seconds: 1};
  const warmup = makeQuizGroup('暖身', config, picks, 1);
  const recap = makeQuizGroup('回顧', {...config, maxPoints: 500}, [{...picks[0], id: other}], 1);
  assert.equal(isQuizQuestion({...question, correct: 'z'}), false);
  assert.throws(() => makeQuizGroup('Poll', config, [{id: first, question: {...question, kind: 'poll'}}], 1));
  await open(owner, item);
  await join(visitor, item, 'visitor');
  await saveQuizGroup(owner, item.id, a, warmup);
  await saveQuizGroup(owner, item.id, b, recap);
  assert.equal((await get(ref(owner, path + '/currentActivityId'))).exists(), false);
  await assertFails(get(ref(visitor, path + '/quizGroups/' + a)));
  const revised = makeQuizGroup('課前暖身', {...config,advanceSeconds:4}, [
    {...picks[1], scoring: {mode: 'accuracy', weight: 0, maxPoints: 2000}},
    {...picks[0], scoring: {mode: 'none', weight: 0, maxPoints: 1000}}
  ], 2);
  await assertFails(saveQuizGroup(owner, item.id, a, {...revised,settings:{...config,advanceSeconds:0}}));
  await saveQuizGroup(owner, item.id, a, revised);
  assert.equal((await get(ref(owner,path+'/quizGroups/'+a+'/settings/advanceSeconds'))).val(),4);
  await assertFails(saveQuizGroup(owner, item.id, a, makeQuizGroup('stale', config, picks, 2)));
  await assertFails(publishQuizGroupItem(owner, item.id, b, recap, other));
  await update(ref(owner, path + '/state'), {phase: 'active', startedAt: serverTimestamp()});
  await assertFails(publishQuizGroupItem(owner, item.id, a, revised, first));
  const staleScoring = {...revised, items: {...revised.items, [second]: {...revised.items[second], scoring: undefined}}};
  await assertFails(publishQuizGroupItem(owner, item.id, a, staleScoring, second));
  await assertFails(publishQuizGroupItem(owner, item.id, a, {...revised,settings:config}, second));
  await publishQuizGroupItem(owner, item.id, a, revised, second);
  const advance = path+'/published/'+second+'/quizSettings/advanceSeconds';
  assert.equal((await get(ref(visitor,advance))).val(),4);
  await assertFails(set(ref(owner,advance),5));
  await assertFails(publishQuizGroupItem(owner, item.id, b, recap, other));
  await assertFails(saveQuizGroup(owner, item.id, a, makeQuizGroup('edited after start', config, picks, 3)));
  const answerAndClose = async (id, value) => {
    const round = (await get(ref(visitor, path + '/published/' + id))).val();
    assert.equal(round.question.correct, undefined);
    await submitActivityResponse(visitor, item.id, id, 'visitor', value, round, null);
    await new Promise(resolve => setTimeout(resolve, 1050));
    await closeActivity(owner, item.id, id, round.openedAt + 1000);
  };
  await answerAndClose(second, 'a');
  await publishSpeedLeaderboard(owner, item.id, second, true);
  assert.equal((await get(ref(owner, path + '/speedLeaderboard'))).exists(), false);
  await assertFails(publishQuizGroupItem(owner, item.id, b, recap, other, second));
  await publishQuizGroupItem(owner, item.id, a, revised, first, second);
  await answerAndClose(first, 'a');
  await publishSpeedLeaderboard(owner, item.id, first, true);
  const board = async () => (await get(ref(owner, path + '/speedLeaderboard'))).val();
  assert.deepEqual([(await board()).groupTitle, (await board()).groupFinal, (await board()).entries[0].score], ['課前暖身', true, 2000]);
  assert.equal((await board()).inline, undefined);
  await publishQuizGroupItem(owner, item.id, b, recap, other);
  await answerAndClose(other, 'a');
  await publishSpeedLeaderboard(owner, item.id, other, true);
  assert.deepEqual([(await board()).groupId, (await board()).rounds, (await board()).entries[0].score], [b, 1, 500]);
  await update(ref(owner, path + '/state'), {phase: 'ended', endedAt: serverTimestamp()});
  const snapshot = await readRoomSnapshot(owner, item.id);
  assert.equal(quizGroupProgress(revised, snapshot.published).next, undefined);
  assert.equal(roomReport(snapshot).speed.entries[0].score, 2500);
  assert.equal(roomReport(snapshot, 'live', undefined, a).questions.length, 2);
  assert.equal(roomReport(snapshot, 'live', undefined, a).speed.rounds, 1);
  assert.equal(roomReport(snapshot, 'live', undefined, a).questions[1].accuracy, 1);
  assert.equal(roomReport(snapshot, 'live', undefined, b).speed.entries[0].score, 500);
  await hideSpeedLeaderboard(owner, item.id, await board());
  await publishSpeedLeaderboard(owner, item.id, null, true);
  assert.equal(await board(), null);
  await publishSpeedLeaderboard(owner, item.id, null, false, a);
  assert.equal((await board()).entries[0].score, 2000);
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
  await setProgressVisibility(owner, item.id, {submissions: false, optionCounts: true});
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
    [path + '/currentActivityId']: round, [roundPath(round)]: {form: form(a, b), openedAt: serverTimestamp(), trackOptions: true, trackReplyTiming: true},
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
  const timed = ms => submitActivityResponse(visitor, item.id, id, 'visitor', {[first]: 'b'}, visible.val(), null, {[first]: ms});
  await assertFails(timed(1000000000));
  await assertSucceeds(timed(1));
  assert.equal((await get(ref(visitor, replyPath(id, 'visitor') + '/answers/' + first + '/engagedMs'))).val(), 1);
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

test('new rooms show submission progress only and preserve an opt-out across retries and reopening', async () => {
  const item = {id: 'a9b1'.repeat(8), token: 'a9b2'.repeat(8), title: 'Progress defaults', mode: 'visitor'};
  const request = {...item, identity: item};
  await createRoom(owner, request);
  const display = await readRoomDisplay(owner, item.id);
  assert.equal(display.submissions, true);
  assert.equal(display.optionCounts, false);
  await join(visitor, item, 'visitor');
  const members = ref(visitor, roomPath(item) + '/memberCount');
  assert.equal((await get(members)).val(), 1);
  await setProgressVisibility(owner, item.id, {submissions: false});
  await assertFails(get(members));
  await createRoom(owner, request);
  assert.equal((await readRoomDisplay(owner, item.id)).submissions, false);
  await changePhase(owner, item.id, 'active');
  await changePhase(owner, item.id, 'ended');
  await reopenRoom(owner, item.id);
  assert.deepEqual(await readRoomDisplay(owner, item.id), {...display, submissions: false});
});

test('live submission progress and option distribution are shared independently while counts update atomically', async () => {
  const item = {id: '0'.repeat(32), token: '8'.repeat(32), title: 'Live progress', mode: 'visitor'};
  const room = roomPath(item);
  const first = 'a'.repeat(32);
  const replacement = 'b'.repeat(32);
  const question = {kind: 'poll', prompt: 'Tracked poll', seconds: 0, options: {a: 'A', b: 'B'}};
  const baseline = room + '/progressMemberBaseline';
  const visibility = room + '/showOptionCounts';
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
  await assertFails(set(ref(visitor, visibility), true));
  await assertFails(set(ref(owner, visibility), 'true'));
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
  assert.equal((await get(ref(visitor, visibility))).exists(), false);
  await assertFails(get(ref(visitor, options(first))));
  assert.equal((await get(ref(visitor, members))).val(), 3);
  await assertSucceeds(join(lateGuest, item, 'progress-late'));
  assert.equal((await get(ref(visitor, members))).val(), 4);
  assert.equal((await get(ref(visitor, count(first)))).val(), 2);

  await setProgressVisibility(owner, item.id, {submissions: false, optionCounts: true});
  await assertFails(get(ref(visitor, members)));
  await assertFails(get(ref(visitor, count(first))));
  assert.deepEqual((await get(ref(visitor, options(first)))).val(), {a: 1, b: 1});
  await assertFails(get(ref(publicDb, options(first))));
  await assertFails(get(ref(student, options(first))));

  await setProgressVisibility(owner, item.id, {submissions: true, optionCounts: true});
  assert.equal((await get(ref(visitor, baseline))).val(), 1);
  assert.equal((await get(ref(visitor, count(first)))).val(), 2);
  assert.deepEqual((await get(ref(visitor, options(first)))).val(), {a: 1, b: 1});
  await assertFails(get(ref(visitor, response(first, 'progress-two'))));
  await assertFails(update(ref(visitor), {[response(first, 'visitor')]: answer('b'), [options(first) + '/b']: increment(1)}));
  await assertSucceeds(update(ref(visitor), {
    [response(first, 'visitor')]: answer('b'), [options(first) + '/a']: increment(-1), [options(first) + '/b']: increment(1)
  }));
  assert.deepEqual((await get(ref(visitor, options(first)))).val(), {a: 0, b: 2});
  await setProgressVisibility(owner, item.id, {submissions: true, optionCounts: false});
  await assertFails(get(ref(visitor, options(first))));
  await assertFails(submit(visitor, first, 'visitor', 'b'));
  assert.equal((await get(ref(visitor, count(first)))).val(), 2);

  await setProgressVisibility(owner, item.id, {submissions: true, optionCounts: true});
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
  await setProgressVisibility(owner, item.id, {submissions: false, optionCounts: false});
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

test('extended types in one form keep teacher data hidden and share only the current feedback counters', async () => {
  const item = {id:'d1'.repeat(16),token:'d2'.repeat(16),mode:'visitor',title:'Format suite'};
  const path = roomPath(item);
  const categoryId = await saveCategory(owner,'題型測試');
  const ids = specimens.map(s => s.id);
  for (const {id,question} of specimens) await saveBankQuestion(owner,{...question,categoryId},id);
  const questionSetId = await saveQuestionSet(owner,{name:'20 kinds',questionIds:ids});
  await createRoom(owner,{...item,identity:item,questionSetId});
  await join(visitor,item,'visitor');
  await update(ref(owner,path+'/state'),{phase:'active',startedAt:serverTimestamp()});
  await publishActivityForm(owner,item.id,ids,'Question formats',0);
  const roundId = (await get(ref(visitor,path+'/currentActivityId'))).val();
  const round = async () => (await get(ref(visitor,path+'/published/'+roundId))).val();
  const form = await round();
  assert.ok(!JSON.stringify(form).includes('教學機密'));
  await assertFails(get(ref(visitor,path+'/drafts')));
  const values = Object.fromEntries(specimens.map(s => [s.id,s.value]));
  await submitActivityResponse(visitor,item.id,roundId,'visitor',values,form,null);
  await closeActivity(owner,item.id,roundId);
  const task = {taskId:'4'.repeat(32),activityId:roundId,closedAt:(await round()).closedAt,mode:'individual',done:1,total:2,state:'working'};
  await saveFeedbackProgress(owner,item.id,{...task,details:'never shared'});
  const progress = ref(visitor,progressPath(item.id,roundId,task.closedAt));
  await assertFails(get(progress));
  await assertFails(set(progress,task));
  await assertFails(update(ref(owner,progressPath(item.id,roundId,task.closedAt)),{details:'not allowed'}));
  await assertFails(get(ref(visitor,path+'/feedbackProgress')));
  await publishActivityResult(owner,item.id,roundId,false);
  assert.deepEqual((await get(progress)).val(),task);
  const essay = specimens.find(s => s.question.kind === 'essay').id;
  const gradePath = path+'/teacherGrades/'+roundId+'/'+essay+'/visitor';
  const receivedAt = (await get(ref(visitor,path+'/replies/'+roundId+'/visitor/answers/'+essay+'/receivedAt'))).val();
  await set(ref(owner,gradePath),{receivedAt,score:4});
  await assertFails(set(ref(visitor,gradePath),{receivedAt,score:5}));
  await assertFails(get(ref(student,gradePath)));
  await assertFails(set(ref(owner,gradePath),{receivedAt,score:6}));
  assert.equal((await get(ref(visitor,gradePath))).val().score,4);
  await publishActivityResult(owner,item.id,roundId,false);
  assert.equal((await round()).formResult.questions[ids[0]].correct,undefined);
  const cloud = specimens.find(s => s.question.kind === 'cloud');
  const edits = {[cloud.id]: new Map([['代謝', ''], ['細胞', '合併']])};
  await publishActivityResult(owner,item.id,roundId,true,false,edits);
  const summary = JSON.parse((await round()).formResult.questions[cloud.id].summary);
  assert.deepEqual(summary.rows, [{label: '合併', count: 1}]);
  await assertFails(get(ref(visitor, path + '/wordEdits/' + roundId)));
  await publishActivityResult(owner, item.id, roundId, false);
  assert.deepEqual(JSON.parse((await round()).formResult.questions[cloud.id].summary), summary);
  await publishActivityResult(owner, item.id, roundId, true);
  const original = await get(ref(visitor, path + '/replies/' + roundId + '/visitor/answers/' + cloud.id));
  assert.equal(original.val().value, cloud.value);
  assert.equal((await round()).formResult.questions[ids[0]].correct,'1,3');
  const released=await round();
  await setResultAnswers(owner,item.id,roundId,released.closedAt,false,ids[0]);
  const changed=(await round()).formResult.questions;
  assert.equal(changed[ids[0]].correct,undefined);
  for (const id of ids.slice(1)) assert.deepEqual(changed[id],released.formResult.questions[id]);
  await setResultAnswers(owner,item.id,roundId,released.closedAt,false);
  assert.equal(answerPreference(await round()),false);
  await setResultAnswers(owner,item.id,roundId,released.closedAt,true);
  assert.deepEqual((await round()).formResult,released.formResult);
  const report = roomReport(await readRoomSnapshot(owner,item.id));
  assert.equal(report.correct,specimens.filter(s => s.question.correct).length);
  assert.equal(report.questions.find(q => q.id === essay).cells.get('visitor').score,4);
  await reopenActivity(owner,item.id,roundId);
  await assertFails(get(progress));
  const late = env.authenticatedContext('new-member', provider('anonymous')).database();
  await join(late, item, 'new-member');
  await submitActivityResponse(late, item.id, roundId, 'new-member', {[essay]: values[essay]}, await round(), null);
  const reply = ref(late, path + '/replies/' + roundId + '/new-member');
  await reviseActivityForm(late, item.id, roundId, 'new-member', {[cloud.id]: cloud.value}, await round(), (await get(reply)).val());
  assert.equal(Object.keys((await get(reply)).val().answers).length, 2);
  await assertFails(get(ref(late, path + '/replies/' + roundId + '/visitor')));
});

test('editing only reason and confidence preserves counts, grades and archive data and detects rejected edits', async () => {
  const item = {id: 'e1'.repeat(16), token: 'e2'.repeat(16), mode: 'visitor', title: 'Reason update'};
  const path = roomPath(item);
  await open(owner, item);
  await join(visitor, item, 'visitor');
  await update(ref(owner, path + '/state'), {phase: 'active', startedAt: serverTimestamp()});
  const {id, question, value} = specimens[0];
  await saveRoomDraft(owner, item.id, {
    order: 0, question: {...question, otherOption: '3', reason: 'required', confidence: 5, optionColors: {i0: '#123456'}}
  }, id);
  await publishActivity(owner, item.id, id);
  const round = (await get(ref(visitor, path + '/published/' + id))).val();
  assert.equal(round.question.optionColors.i0, '#123456');
  const reply = ref(visitor, path + '/replies/' + id + '/visitor');
  const send = async (reason, confidence) => submitActivityResponse(visitor, item.id, id, 'visitor', value,
    round, (await get(reply)).val(), {}, {[id]: {reason, confidence, other: '個別自填'}});
  await send('第一次', 2);
  await send('  更完整的理由  ', 5);
  assert.equal((await get(ref(owner, path + '/responseCounts/' + id))).val(), 1);
  await closeActivity(owner, item.id, id);
  await assert.rejects(send('截止後改答', 5));
  await assert.rejects(send('更完整的理由', 4));
  await publishActivityResult(owner, item.id, id, true);
  const published = (await get(ref(visitor, path + '/published/' + id))).val();
  assert.ok(!JSON.stringify(published).includes('個別自填'));
  assert.equal(JSON.parse(published.result.summary).rows[2].count, 1);
  const tables = activityTables(await readRoomSnapshot(owner, item.id));
  const rows = title => tables.find(t => t.title === title).rows;
  assert.equal(rows('活動題目')[1][4], '甲、丙');
  assert.deepEqual(rows('活動回覆')[1].slice(3, 5), ['甲、丙', 10]);
  assert.equal(rows('作答補充')[1][3], '其他：個別自填 · 理由：更完整的理由 · 信心：5/5');
});

test('showcases expose only selected answer values to members while mobile sync is enabled', async () => {
  const item = {id: 'da'.repeat(16), token: 'db'.repeat(16), mode: 'visitor', title: 'Gallery'};
  const path = roomPath(item);
  const location = path + '/answerShowcase';
  const view = db => get(ref(db, location));
  const drawing = specimens.find(s => s.question.kind === 'drawing');
  const essay = specimens.find(s => s.question.kind === 'essay');
  const extra = specimens.find(s => s.question.kind === 'code');
  const categoryId = await saveCategory(owner, 'AI 教學測試');
  const ai = {classFeedback: true, individualFeedback: true, scoring: true};
  const question = {...drawing.question, ai};
  await saveBankQuestion(owner, {...question, categoryId}, drawing.id);
  await open(owner, item);
  await join(visitor, item, 'visitor');
  await changePhase(owner, item.id, 'active');
  await saveRoomDraft(owner, item.id, {order: 0, question}, drawing.id);
  await saveRoomDraft(owner, item.id, {order: 1, question: essay.question}, essay.id);
  await saveRoomDraft(owner, item.id, {order: 2, question: extra.question}, extra.id);
  await assertFails(set(ref(owner, path + '/drafts/' + essay.id + '/question/ai'), {fake: true}));
  const stored = (await get(ref(owner, path + '/drafts/' + drawing.id + '/question'))).val();
  assert.deepEqual(stored.ai, ai);
  await publishActivityForm(owner, item.id, [drawing.id, essay.id], '混合表單', 0);
  const activityId = (await get(ref(owner, path + '/currentActivityId'))).val();
  const round = async () => (await get(ref(visitor, path + '/published/' + activityId))).val();
  assert.doesNotMatch(JSON.stringify(await round()), /scoring|individualFeedback|classFeedback|教學機密/);
  await submitActivityResponse(visitor, item.id, activityId, 'visitor', {
    [drawing.id]: drawing.value, [essay.id]: essay.value
  }, await round(), null);
  const present = (closedAt, phones) => showAnswers(owner, item.id, activityId, closedAt, drawing.id, question, {values:[drawing.value], phones});
  await assertFails(present(Date.now(), false));
  await closeActivity(owner, item.id, activityId);
  const closedAt = (await round()).closedAt;
  await assertFails(present(closedAt - 1, true));
  await present(closedAt, false);
  const initial = (await view(owner)).val();
  assert.deepEqual(initial.values, [drawing.value]);
  assert.equal(initial.names, undefined);
  await assertFails(set(ref(owner, location + '/names'), ['leak@example.com']));
  await assertFails(set(ref(owner, location + '/names'), ['甲','乙']));
  await assertFails(view(visitor));
  await assertFails(get(ref(visitor, location + '/values/0')));
  await assertFails(set(ref(visitor, location + '/phoneKey'), initial.id));
  await assertFails(update(ref(owner, location), {email: 'leak'}));
  await assertFails(update(ref(owner, location), {questionId: extra.id}));
  await changeShowcase(owner, item.id, initial.id, 'phones');
  assert.deepEqual((await view(visitor)).val(), {...initial, phoneKey: initial.id});
  await assertFails(view(student));
  await assertFails(view(publicDb));
  await assertFails(get(ref(visitor, path + '/drafts/' + drawing.id)));
  await changeShowcase(owner, item.id, initial.id, 'screen');
  await assertFails(view(visitor));
  await present(closedAt, true);
  await assert.rejects(changeShowcase(owner, item.id, initial.id, 'stop'), /變更/);
  await showAnswers(owner, item.id, activityId, closedAt, drawing.id, question, {values:[drawing.value], phones:false, names:['小樹']});
  const named = (await view(owner)).val();
  await assertFails(get(ref(visitor, location + '/names')));
  await changeShowcase(owner, item.id, named.id, 'phones');
  assert.deepEqual((await view(visitor)).val().names, ['小樹']);
  await changeShowcase(owner, item.id, named.id, 'hideNames');
  assert.equal((await view(visitor)).val().names, undefined);
  assert.deepEqual((await view(visitor)).val().values, [drawing.value]);
  await changeShowcase(owner, item.id, (await view(owner)).val().id, 'stop');
  assert.equal((await view(owner)).exists(), false);
  await assertFails(view(visitor));
  await present(closedAt, true);
  await reopenActivity(owner, item.id, activityId);
  assert.equal((await view(owner)).exists(), false);
  await assertFails(view(visitor));
  await closeActivity(owner, item.id, activityId);
  await present((await round()).closedAt, true);
  await publishActivity(owner, item.id, extra.id);
  assert.equal((await view(owner)).exists(), false);
  await assertFails(view(visitor));
  const single = async () => (await get(ref(visitor, path + '/published/' + extra.id))).val();
  await submitActivityResponse(visitor, item.id, extra.id, 'visitor', extra.value, await single(), null);
  await closeActivity(owner, item.id, extra.id);
  await showAnswers(owner, item.id, extra.id, (await single()).closedAt, extra.id, extra.question, {values:[extra.value], phones:true});
  assert.deepEqual((await view(visitor)).val().values, [extra.value]);
  await changePhase(owner, item.id, 'ended');
  assert.equal((await view(owner)).exists(), false);
  await assertFails(view(visitor));
});

test('images, teaching backups and course sheets share exactly one reserved app folder across concurrent operations', async () => {
  const projectId = 'demo-drive-layout';
  const rules = await readFile(new URL('../database.rules.json', import.meta.url), 'utf8');
  const layout = await initializeTestEnvironment({projectId, database: {host, port: Number(port), rules}});
  try {
    const courseId = 'b'.repeat(64);
    const courses = {[courseId]: {name: '資料科學', instructions: '課程指示'}};
    const activityBank = {
      categories: {one: {name: '課堂投票', instructions: '題庫指示'}},
      questions: {a: {prompt: '同意嗎？', notes: {instructions: '題目指示'}}, b: {prompt: '請說明'}},
      sets: {review: {name: '複習', questionIds: ['b', 'a']}}
    };
    await layout.withSecurityRulesDisabled(ctx => set(ref(ctx.database(), base), {
      ownerUid: 'teacher', courses, activityBank, rooms: {private: {replies: {secret: '學員作答'}}}
    }));
    const db = layout.authenticatedContext('teacher', google(ownerEmail)).database();
    const other = layout.authenticatedContext('student', google('student@example.com')).database();
    const folders = new Map(), backups = [];
    const drive = {
      account: ownerEmail,
      generateId: async () => crypto.randomUUID(),
      ensureFolder: async (id, name, project, key, parent) => {
        assert.equal(project, projectId);
        if (folders.has(key)) assert.deepEqual(folders.get(key), {id, name, parent});
        folders.set(key, {id, name, parent});
      },
      createTeachingBackup: async (parent, project, name, contents) => backups.push({parent, project, name, data: JSON.parse(contents)})
    };
    const [images, course, backupsId] = await Promise.all([
      prepareImageFolder(db, drive, ownerEmail, projectId, 'teacher'),
      prepareCourseFolder(db, drive, ownerEmail, projectId, courseId, '資料科學'),
      backupTeachingData(db, drive, projectId)
    ]);
    await prepareCourseFolder(db, drive, ownerEmail, projectId, undefined, '未分類');
    assert.equal(await backupTeachingData(db, drive, projectId), backupsId);
    assert.equal(folders.size, 6);
    const home = folders.get('home');
    assert.equal(home.name, 'oOo InterAct');
    assert.equal(home.parent, undefined);
    assert.deepEqual(folders.get('images'), {id: images, name: '題目圖片', parent: home.id});
    assert.deepEqual(folders.get('backups'), {id: backupsId, name: '教學資料備份', parent: home.id});
    const archives = folders.get('archives');
    assert.equal(archives.name, '活動互動紀錄');
    assert.equal(archives.parent, home.id);
    assert.deepEqual(folders.get(courseId), {id: course, name: '資料科學', parent: archives.id});
    assert.equal(folders.get('uncategorized').parent, archives.id);
    assert.equal(folders.get('uncategorized').name, '未分類');
    assert.equal(backups.length, 2);
    assert.equal(backups[0].parent, backupsId);
    assert.match(backups[0].name, /^教學資料 .*\.json$/);
    const {createdAt, ...saved} = backups[0].data;
    assert.ok(Date.parse(createdAt));
    assert.deepEqual(saved, {version: 1, projectId, courses, activityBank});
    await assertFails(get(ref(other, base + '/driveDirectories/home')));
    await assertFails(set(ref(db, base + '/driveDirectories/unknown'), {fileId: 'private', account: ownerEmail}));
    await assert.rejects(backupTeachingData(other, drive, projectId));
    assert.equal(backups.length, 2);
  } finally {
    await layout.cleanup();
  }
});

test('image upload distinguishes stale folder rules from owner and Drive denials and can retry after a rules update', async () => {
  const projectId = 'demo-classpulse-image-retry';
  const rules = await readFile(new URL('../database.rules.json', import.meta.url), 'utf8');
  const legacy = rules.replace("$folder === 'home' || ", '');
  assert.notEqual(legacy, rules);
  const configure = rules => initializeTestEnvironment({projectId, database: {host, port: Number(port), rules}});
  const initial = await configure(legacy);
  let updated;
  try {
    await initial.clearDatabase();
    await initial.withSecurityRulesDisabled(context => set(ref(context.database(), base + '/ownerUid'), 'teacher'));
    const db = initial.authenticatedContext('teacher', google(ownerEmail)).database();
    const other = initial.authenticatedContext('student', google('student@example.com')).database();
    const created = [];
    const drive = {
      account: ownerEmail,
      generateId: async () => 'test-folder-' + created.length,
      ensureFolder: async id => created.push(id)
    };
    const prepare = () => prepareImageFolder(db, drive, ownerEmail, projectId, 'teacher');
    await assert.rejects(prepare(), ImageFolderRulesError);
    assert.deepEqual(created, []);
    assert.equal((await get(ref(db, base + '/driveDirectories/images'))).exists(), false);
    updated = await configure(rules);
    await assert.rejects(prepareImageFolder(other, {...drive, account: 'student@example.com'}, 'student@example.com', projectId, 'student'), /無法確認房主權限/);
    const denied = new DriveError(403, 'Permission denied');
    const blocked = {...drive, generateId: async () => { throw denied; }};
    await assert.rejects(prepareImageFolder(db, blocked, ownerEmail, projectId, 'teacher'), error => error === denied);
    assert.equal(await prepare(), 'test-folder-1');
    assert.deepEqual(created, ['test-folder-0', 'test-folder-1']);
    await assertFails(get(ref(other, base + '/driveDirectories/images')));
  } finally {
    await updated?.cleanup();
    await initial.cleanup();
  }
});

test('only canonical Drive links can be stored and circulated as question media, drawing ink stays separate', async () => {
  const item = {id:'ec'.repeat(16),token:'ed'.repeat(16),mode:'visitor',title:'Drive images'};
  const path = roomPath(item);
  const folder = base + '/driveDirectories/images';
  await assertFails(set(ref(visitor,folder),{fileId:'bad-id',account:ownerEmail}));
  await set(ref(owner,folder),{fileId:'teacher-images',account:ownerEmail});
  await assertFails(get(ref(visitor,folder)));
  const url = 'https://drive.google.com/file/d/drive_link-1/view?resourcekey=0-KEY';
  const drawing = specimens.find(s => s.question.kind === 'drawing');
  const ink = JSON.parse(drawing.value)[0];
  const question = {...drawing.question, image:url};
  const categoryId = await saveCategory(owner,'Drive');
  const id = 'ef'.repeat(16);
  await saveBankQuestion(owner,{...question,categoryId},id);
  const picture = specimens.find(s => s.question.kind === 'picture');
  await saveBankQuestion(owner,{...picture.question,categoryId},picture.id);
  const choice = {kind:'poll',seconds:0,prompt:'圖',options:{a:'A',b:'B'},optionImages:{a:url}};
  await open(owner,item);
  await join(visitor,item,'visitor');
  await changePhase(owner,item.id,'active');
  await saveRoomDraft(owner,item.id,{order:0,question},id);
  await saveRoomDraft(owner,item.id,{order:1,question:choice},picture.id);
  for (const invalid of [ink, url + '&access_token=secret', 'https://example.com/tracker.png']) {
    await assertFails(set(ref(owner,bankPath + '/questions/' + id + '/image'),invalid));
    await assertFails(set(ref(owner,bankPath + '/questions/' + picture.id + '/spec/media/0'),invalid));
    await assertFails(set(ref(owner,path + '/drafts/' + picture.id + '/question/optionImages/a'),invalid));
  }
  await publishActivity(owner,item.id,id);
  const round = (await get(ref(visitor,path + '/published/' + id))).val();
  assert.equal(round.question.image,url);
  assert.doesNotMatch(JSON.stringify(round),/base64|access_token|teacher-images/);
  const value = JSON.stringify([ink,'4,9,300,120']);
  await submitActivityResponse(visitor,item.id,id,'visitor',value,round,null);
  await closeActivity(owner,item.id,id);
  const closed = (await get(ref(owner,path + '/published/' + id))).val();
  await showAnswers(owner,item.id,id,closed.closedAt,id,question,{values:[value],phones:true});
  assert.deepEqual((await get(ref(visitor,path + '/answerShowcase/values'))).val(),[value]);
});

test('direct AI scores are official, isolated by recipient, resumable, and cannot replace a teacher grade', async () => {
  const item = {id:'72'.repeat(16), token:'73'.repeat(16), mode:'visitor', title:'Score'};
  const path = roomPath(item);
  const essay = specimens.find(s => s.question.kind === 'essay');
  const question = {...essay.question, ai:{scoring:true, directScore:true}};
  const categoryId = await saveCategory(owner, '直接評分');
  await saveBankQuestion(owner, {...question, categoryId}, essay.id);
  await open(owner, item);
  const second = env.authenticatedContext('second-score', provider('anonymous')).database();
  await join(visitor, item, 'visitor');
  await join(second, item, 'second-score');
  await changePhase(owner,item.id,'active');
  await saveRoomDraft(owner,item.id,{order:0,question},essay.id);
  await assertFails(set(ref(owner,path+'/drafts/'+essay.id+'/question/ai'),{directScore:true}));
  await publishActivity(owner,item.id,essay.id);
  const publication = async () => (await get(ref(owner,path+'/published/'+essay.id))).val();
  assert.doesNotMatch(JSON.stringify(await publication()), /directScore|教學機密/);
  await submitActivityResponse(visitor,item.id,essay.id,'visitor',JSON.stringify(['甲']),await publication(),null);
  await submitActivityResponse(second,item.id,essay.id,'second-score',JSON.stringify(['乙的不同作答']),await publication(),null);
  await closeActivity(owner,item.id,essay.id);
  const target = {room:item.id,round:essay.id,question:essay.id,closedAt:(await publication()).closedAt};
  const prepare = () => planScoring(owner,target);
  const plan = await prepare();
  assert.equal(plan.entries.length,2);
  const grades = path+'/teacherGrades/'+essay.id+'/'+essay.id+'/';
  const log = reviewPath(item.id,essay.id)+'/'+essay.id+'/';
  const lock = ref(owner,base+'/aiLock');
  await assertFails(get(ref(visitor,base+'/aiLock')));
  await assertFails(set(ref(visitor,base+'/aiLock'),{id:'a'.repeat(32)}));
  const uid = 'visitor';
  const receivedAt = plan.entries.find(e=>e.uid === uid).receivedAt;
  await assertFails(set(ref(owner,grades+uid),{score:3,receivedAt,aiTask:'a'.repeat(32)}));
  let stop = false;
  const runner = {
    model:'fake', current:()=>true, cancelled:()=>stop, media:async()=>[], progress:()=>{},
    parallel:false, retryUnknown:false,
    score:async input => {
      assert.equal(input.answer,'甲');
      assert.doesNotMatch(JSON.stringify(input),/乙的不同作答|visitor|second-score/);
      await assert.rejects(prepare(),/執行中/);
      await assert.rejects(runScoring(owner,plan,{...runner,score:async()=>assert.fail()}),/執行中/);
      stop = true;
      return {score:0, basis:'教師可見的依據', needsReview:false};
    }
  };
  const first = await runScoring(owner,plan,runner);
  assert.equal(first.graded,1);
  assert.equal((await get(lock)).exists(),false);
  const official = (await get(ref(visitor,grades+uid))).val();
  assert.equal(official.score,0);
  assert.ok(official.aiTask);
  assert.doesNotMatch(JSON.stringify(official),/教師可見/);
  await assertFails(get(ref(second,grades+uid)));
  await assertFails(get(ref(visitor,log+uid)));
  assert.equal((await get(ref(owner,log+uid))).val().basis,'教師可見的依據');
  const retry = await prepare();
  assert.equal(retry.entries.length,1);
  assert.equal(retry.entries[0].uid,'second-score');
  stop = false;
  await assert.rejects(runScoring(owner,retry,{...runner,score:async()=>{throw Error('network');}}),/network/);
  const interrupted = await prepare();
  assert.ok(interrupted.entries[0].uncertain);
  await assert.rejects(runScoring(owner,retry,{...runner,score:async()=>assert.fail()}),/新的評分紀錄/);
  await assert.rejects(runScoring(owner,interrupted,runner),/沒有待送出/);
  await runScoring(owner,interrupted,{...runner,retryUnknown:true,score:async input=>{
    assert.equal(input.answer,'乙的不同作答');
    await set(ref(owner,grades+'second-score'),{score:2,receivedAt:retry.entries[0].receivedAt});
    return {score:5,basis:'較晚送達',needsReview:false};
  }});
  assert.equal((await get(ref(second,grades+'second-score'))).val().score,2);
  const records = await readRoomSnapshot(owner,item.id);
  assert.ok(activityTables(records).find(table=>table.title==='活動回覆').rows.slice(1).some(row=>row[4]===0));
  assert.equal(roomReport(records).questions[0].cells.get(uid).score,0);
  await set(ref(owner,grades+uid),{score:4,receivedAt});
  assert.deepEqual((await get(ref(visitor,grades+uid))).val(),{score:4,receivedAt});
  assert.equal((await prepare()).entries.length,0);
  await changePhase(owner,item.id,'ended');
});

test('AI grading binds a form subquestion and refuses stale, invalid or uncertain results', async () => {
  const item = {id:'76'.repeat(16),token:'77'.repeat(16),mode:'visitor',title:'AI form'};
  const path = roomPath(item);
  const essay = specimens.find(s=>s.question.kind==='essay');
  const extra = specimens.find(s=>s.question.kind==='code');
  const question = {...essay.question, ai:{scoring:true,directScore:true}};
  await open(owner,item);
  await join(visitor,item,'visitor');
  await changePhase(owner,item.id,'active');
  await saveRoomDraft(owner,item.id,{order:0,question},essay.id);
  await saveRoomDraft(owner,item.id,{order:1,question:extra.question},extra.id);
  await publishActivityForm(owner,item.id,[essay.id,extra.id],'表單',0);
  const round=(await get(ref(owner,path+'/currentActivityId'))).val();
  const activity = async () => (await get(ref(owner,path+'/published/'+round))).val();
  await submitActivityResponse(visitor,item.id,round,'visitor',{[essay.id]:essay.value,[extra.id]:extra.value},await activity(),null);
  await closeActivity(owner,item.id,round);
  const target={room:item.id,round,question:essay.id,closedAt:(await activity()).closedAt};
  await assert.rejects(planScoring(owner,{...target,question:extra.id}),/改變/);
  const plan = await planScoring(owner,target);
  const runner={model:'demo',current:()=>true,cancelled:()=>false,media:async()=>[],progress:()=>{},parallel:false,retryUnknown:false,
    score:async input => {
      assert.doesNotMatch(JSON.stringify(input),/x <- 3/);
      return {score:40,needsReview:false,basis:'超出範圍'};
    }
  };
  const counts=await runScoring(owner,plan,runner);
  assert.equal(counts.review,1);
  assert.equal((await get(ref(owner,path+'/teacherGrades'))).exists(),false);
  assert.equal((await planScoring(owner,target)).review,1);
  await reopenActivity(owner,item.id,round);
  await assert.rejects(runScoring(owner,plan,{...runner,score:async()=>assert.fail()}));
  await closeActivity(owner,item.id,round);
  await assert.rejects(planScoring(owner,target),/改變/);
  await changePhase(owner,item.id,'ended');
});

test('parallel scoring keeps two replies separate when results arrive out of order and the class moves on', async () => {
  const item = {id:'78'.repeat(16),token:'79'.repeat(16),mode:'visitor',title:'Parallel'};
  const path = roomPath(item);
  const essay = specimens.find(s=>s.question.kind==='essay');
  const next = specimens.find(s=>s.question.kind==='code');
  const question = {...essay.question, ai:{scoring:true,directScore:true}};
  const other = env.authenticatedContext('other-score',provider('anonymous')).database();
  await open(owner,item);
  await join(visitor,item,'visitor');
  await join(other,item,'other-score');
  await changePhase(owner,item.id,'active');
  await saveRoomDraft(owner,item.id,{order:0,question},essay.id);
  await saveRoomDraft(owner,item.id,{order:1,question:next.question},next.id);
  await publishActivity(owner,item.id,essay.id);
  const activity = async () => (await get(ref(owner,path+'/published/'+essay.id))).val();
  for (const [db,uid,value] of [[visitor,'visitor','甲'],[other,'other-score','乙'.repeat(100)]]) {
    await submitActivityResponse(db,item.id,essay.id,uid,JSON.stringify([value]),await activity(),null);
  }
  await closeActivity(owner,item.id,essay.id);
  const target={room:item.id,round:essay.id,question:essay.id,closedAt:(await activity()).closedAt};
  const plan=await planScoring(owner,target);
  const another={id:'7a'.repeat(16),token:'7b'.repeat(16),mode:'visitor',title:'Second room'};
  await open(owner,another);
  await join(visitor,another,'visitor');
  await changePhase(owner,another.id,'active');
  await saveRoomDraft(owner,another.id,{order:0,question},essay.id);
  await publishActivity(owner,another.id,essay.id);
  const otherRound=async()=> (await get(ref(owner,roomPath(another)+'/published/'+essay.id))).val();
  await submitActivityResponse(visitor,another.id,essay.id,'visitor',JSON.stringify(['別間教室']),await otherRound(),null);
  await closeActivity(owner,another.id,essay.id);
  const anotherTarget={...target,room:another.id,closedAt:(await otherRound()).closedAt};
  const anotherPlan=await planScoring(owner,anotherTarget);
  let entered=0;
  const updates=[];
  const result=await runScoring(owner,plan,{model:'demo',current:()=>true,cancelled:()=>false,media:async()=>[],
    progress:({done,total},taskId)=>updates.push({done,total,taskId}),
    parallel:true,retryUnknown:false,score:async input=>{
      entered++;
      for(let i=0;i<100 && entered<2;i++) await new Promise(resolve=>setTimeout(resolve,10));
      assert.equal(entered,2);
      if (input.answer==='甲') {
        await assert.rejects(planScoring(owner,anotherTarget),/執行中/);
        await assert.rejects(runScoring(owner,anotherPlan,{
          model:'demo',current:()=>true,cancelled:()=>false,media:async()=>[],progress:()=>{},
          parallel:false,retryUnknown:false,score:async()=>assert.fail()
        }),/執行中/);
        await publishActivity(owner,item.id,next.id);
        return {score:2,basis:'甲的依據',needsReview:false};
      }
      assert.equal(input.answer,'乙'.repeat(100));
      return {score:4,basis:'乙的依據',needsReview:false};
    }
  });
  assert.equal(result.graded,2);
  assert.equal((await planScoring(owner,anotherTarget)).entries.length,1);
  await changePhase(owner,another.id,'ended');
  assert.equal((await get(ref(owner,path+'/currentActivityId'))).val(),next.id);
  const feed=(await get(ref(owner,progressPath(target.room,target.round,target.closedAt)))).val();
  assert.equal(feed.activityId,essay.id);
  assert.ok(feed.taskId);
  assert.deepEqual(updates[0],{done:0,total:2,taskId:feed.taskId});
  assert.deepEqual(updates.at(-1),{done:2,total:2,taskId:feed.taskId});
  assert.ok(updates.every(update=>update.taskId===feed.taskId));
  await assertFails(get(ref(visitor,progressPath(target.room,target.round,target.closedAt))));
  const grades=path+'/teacherGrades/'+essay.id+'/'+essay.id+'/';
  assert.equal((await get(ref(visitor,grades+'visitor'))).val().score,2);
  assert.equal((await get(ref(other,grades+'other-score'))).val().score,4);
  await assertFails(get(ref(visitor,grades+'other-score')));
  await changePhase(owner,item.id,'ended');
});

async function feedbackRoom(id,token,directScore=false,comments=true,scoreStep,settings) {
  const item={id:id.repeat(16),token:token.repeat(16),mode:'visitor',title:'Feedback'};
  const path=roomPath(item);
  const essay=specimens.find(s=>s.question.kind==='essay');
  const question={...essay.question,scoreStep,ai:settings ?? {classFeedback:true,...(comments ? {individualFeedback:true} : {}),scoring:true,...(directScore?{directScore:true}:{})}};
  const other=env.authenticatedContext('other-review',provider('anonymous')).database();
  await open(owner,item);
  await join(visitor,item,'visitor');
  await join(other,item,'other-review');
  await changePhase(owner,item.id,'active');
  await saveRoomDraft(owner,item.id,{order:0,question},essay.id);
  await publishActivity(owner,item.id,essay.id);
  const activity=async()=> (await get(ref(owner,path+'/published/'+essay.id))).val();
  for(const [db,uid,value] of [[visitor,'visitor','甲的理由'],[other,'other-review','乙'.repeat(90)]]) {
    await submitActivityResponse(db,item.id,essay.id,uid,JSON.stringify([value]),await activity(),null);
  }
  await closeActivity(owner,item.id,essay.id);
  const target={room:item.id,round:essay.id,question:essay.id,closedAt:(await activity()).closedAt};
  const runner={current:()=>true,cancelled:()=>false,media:async()=>[],progress:()=>{},parallel:false};
  const request=plan=>({model:'demo',extra:'教師補充',plan,parallel:false});
  const read=async (mode,key)=> (await get(ref(owner,feedbackAddress(target,mode,key)))).val();
  return {path,target,other,runner,request,read};
}

test('a selected question gets one public AI answer and a private copy without changing replies or grades',async()=>{
  const {target,path,runner}=await feedbackRoom('f7','f8');
  const {room,round,closedAt,question}=target;
  const read=async key=>(await get(ref(owner,path+'/'+key))).val();
  const floor={round,question,closedAt};
  const prompt='公轉需要幾天？';
  const publicPath=path+'/aiAnswer';
  await presentActivityResult(owner,room,round,{presentation:floor,revealAnswer:false});
  await setFloor(owner,room,floor,true);
  await ask(visitor,room,floor,'visitor',prompt);
  const before=await read('replies');
  await runAnswer(owner,{target,prompt},runner,async(text,source)=>{
    assert.equal(text,prompt);
    assert.equal(source.kind,'essay');
    assert.doesNotMatch(JSON.stringify(source),/甲的理由|乙乙乙|instructions|visitor/);
    const pending=(await get(ref(visitor,publicPath))).val();
    assert.deepEqual(pending,{id:pending.id,...floor,prompt});
    assert.equal(await read('questionFloor'),null);
    assert.equal(await read('published/'+round+'/hiddenResultForClose'),closedAt);
    await assertFails(set(ref(visitor,publicPath),{...pending,text:'自行回答'}));
    await assertFails(set(ref(owner,publicPath),{...pending,text:'未儲存'}));
    return '約 365 天。';
  });
  const saved=(await get(ref(visitor,publicPath))).val();
  assert.deepEqual(saved,{id:saved.id,...floor,prompt,text:'約 365 天。'});
  assert.deepEqual(await read('aiAnswerHistory/'+saved.id),saved);
  await assertFails(get(ref(visitor,path+'/aiAnswerHistory/'+saved.id)));
  await assertFails(get(ref(student,publicPath)));
  await assertFails(set(ref(owner,publicPath),{...saved,text:'竄改'}));
  await assertFails(set(ref(owner,publicPath),{...saved,name:'訪客'}));
  await assertFails(set(ref(owner,path+'/aiAnswerHistory/'+saved.id),saved));
  assert.deepEqual(await read('replies'),before);
  assert.equal(await read('teacherGrades'),null);
  assert.equal(Object.keys(await read('published')).length,1);
  assert.equal(await changeSharedAnswer(owner,room,'wrong-id',null),false);
  assert.equal(await changeSharedAnswer(owner,room,saved.id,null),true);
  await replaceRoomDisplay(owner,room,saved);
  assert.deepEqual(await read('aiAnswer'),saved);
  await replaceRoomDisplay(owner,room);
  assert.equal(await read('aiAnswer'),null);
  assert.equal(await changeSharedAnswer(owner,room,saved.id,saved),false);
  assert.equal((await get(ref(visitor,responsePath(room,floor,'visitor')))).child('text').val(),prompt);
});

test('cancelled or failed answers disappear and late answers never replace a new question',async()=>{
  const {target,path,runner}=await feedbackRoom('f9','fa');
  const request={target,prompt:'為什麼？'};
  const read=async key=>(await get(ref(owner,path+'/'+key))).val();
  await assert.rejects(runAnswer(owner,request,runner,async()=>{throw new Error('HTTP 503');}),/503/);
  assert.equal(await read('aiAnswer'),null);
  let cancelled=false;
  await runAnswer(owner,request,{...runner,cancelled:()=>cancelled},async()=>{
    cancelled=true;
    return '已取消';
  });
  assert.equal(await read('aiAnswer'),null);
  assert.equal(await read('aiAnswerHistory'),null);
  let next;
  await runAnswer(owner,request,runner,async()=>{
    next=await publishAudienceQuestion(owner,target.room,'開始下一題',1);
    return '稍後才收到的答案';
  });
  assert.equal(await read('currentActivityId'),next);
  assert.equal(await read('aiAnswer'),null);
  assert.equal(Object.values(await read('aiAnswerHistory'))[0].text,'稍後才收到的答案');
  await runAnswer(owner,{...request,prompt:'另一個提問',canPresent:()=>false},runner,async()=>{
    assert.equal(await read('aiAnswer'),null);
    return '授權期間教師切換畫面';
  });
  assert.equal(await read('aiAnswer'),null);
  assert.equal(Object.keys(await read('aiAnswerHistory')).length,2);
});

test('analysis withdraws the current result, gallery, replay and questions without changing work or closing a live round',async()=>{
  const {target,path}=await feedbackRoom('f5','f6');
  const {room,round,closedAt,question}=target;
  const read=async key=>(await get(ref(owner,path+'/'+key))).val();
  const showcase={values:['["甲的理由"]'],phones:true};
  const presentation={closedAt,question,showcase};
  const floor={round,question,closedAt};
  const saved=await read('replies');
  await presentActivityResult(owner,room,round,{presentation,revealAnswer:false});
  await setFloor(owner,room,floor,true);
  await ask(visitor,room,floor,'visitor','課堂的問題');
  const before=await read('published/'+round);
  assert.ok(before.result && (await read('answerShowcase')).phoneKey);
  await assertFails(replaceRoomDisplay(visitor,room));
  await replaceRoomDisplay(owner,room);
  assert.equal(await read('answerShowcase'),null);
  assert.equal(await read('questionFloor'),null);
  assert.equal((await get(ref(visitor,responsePath(room,floor,'visitor')))).child('text').val(),'課堂的問題');
  assert.deepEqual(await read('published/'+round),{...before,hiddenResultForClose:closedAt});
  assert.deepEqual(await read('replies'),saved);
  await presentActivityResult(owner,room,round,{presentation:floor,revealAnswer:false});
  assert.deepEqual(await read('published/'+round),before);
  const next=await publishAudienceQuestion(owner,room,'新題目',1);
  const current=await read('published/'+next);
  await presentActivityResult(owner,room,round,{presentation,replay:replaySelection(target),revealAnswer:false});
  assert.equal((await read('feedbackReplay')).round,round);
  await setFloor(owner,room,floor,true);
  await replaceRoomDisplay(owner,room);
  assert.equal(await read('feedbackReplay'),null);
  assert.equal(await read('questionFloor'),null);
  assert.equal(await read('answerShowcase'),null);
  assert.deepEqual(await read('published/'+next),current);
  assert.deepEqual(await read('published/'+round),before);
  await submitActivityResponse(visitor,room,next,'visitor','["繼續作答"]',current,null);
  await closeActivity(owner,room,next);
  await replaceRoomDisplay(owner,room);
  assert.equal(await read('published/'+next+'/result'),null);
  assert.equal(await read('published/'+next+'/hiddenResultForClose'),null);
});

test('form references and correct answers can be shown independently, only for the selected question',async()=>{
  const {target:{room},path}=await feedbackRoom('e7','e8');
  const first='3a'.repeat(16), second='3b'.repeat(16);
  const poll={kind:'poll',prompt:'不計分',seconds:0,options:{a:'甲',b:'乙'},
    notes:{reference:'各有優缺點',instructions:'教師指示'},shareReference:true};
  const quiz={kind:'quiz',prompt:'測驗',seconds:0,options:poll.options,correct:'a',points:3,
    notes:{reference:'原有教師參考',instructions:'教師指示'}};
  await saveRoomDraft(owner,room,{order:1,question:poll},first);
  await saveRoomDraft(owner,room,{order:2,question:quiz},second);
  await publishActivityForm(owner,room,[first,second],'比較',0);
  const round=(await get(ref(owner,path+'/currentActivityId'))).val();
  const base=path+'/published/'+round;
  const read=async()=>(await get(ref(visitor,base))).val();
  const result=async id=>(await read()).formResult.questions[id];
  assert.doesNotMatch(JSON.stringify(await read()),/reference|shareReference|各有優缺點|原有教師參考|教師指示/);
  await submitActivityResponse(visitor,room,round,'visitor',{[first]:'b',[second]:'a'},await read(),null);
  await closeActivity(owner,room,round);
  const {closedAt}=await read();
  const open={round,question:first,closedAt};
  await presentActivityResult(owner,room,round,{presentation:open,revealAnswer:true});
  assert.equal((await result(first)).reference,poll.notes.reference);
  assert.equal((await result(first)).points,undefined);
  assert.equal((await result(second)).correct,'a');
  assert.doesNotMatch(JSON.stringify(await read()),/原有教師參考|教師指示|shareReference/);
  const key=base+'/formResult/questions/'+second+'/reference';
  await assertFails(set(ref(visitor,key),quiz.notes.reference));
  await assertFails(set(ref(owner,key),quiz.notes.instructions));
  await setResultReference(owner,room,round,second,closedAt,true);
  await setResultAnswers(owner,room,round,closedAt,false,second);
  assert.equal((await result(second)).correct,undefined);
  assert.equal((await result(second)).reference,quiz.notes.reference);
  await setResultReference(owner,room,round,first,closedAt,false);
  assert.equal((await result(first)).reference,undefined);
  const report=roomReport(await readRoomSnapshot(owner,room));
  assert.equal(report.questions.find(q=>q.id===first).result.reference,undefined);
  assert.equal(report.questions.find(q=>q.id===second).result.reference,quiz.notes.reference);
  await setFloor(owner,room,open,true);
  await ask(visitor,room,open,'visitor','哪裡不同？');
  await assertFails(ask(visitor,room,{...open,question:second},'visitor','其他小題'));
  await assert.rejects(setResultReference(owner,room,round,first,closedAt-1,true),/變更/);
  await setResultReference(owner,room,round,second,closedAt,false);
  await setResultAnswers(owner,room,round,closedAt,true,second);
  assert.equal((await result(second)).correct,'a');
  assert.doesNotMatch(JSON.stringify(await read()),/各有優缺點|原有教師參考|教師指示/);
});

test('only a released result accepts private questions; publishing one starts a separate AI-enabled round',async()=>{
  const {target,path,other,runner,request}=await feedbackRoom('f4','fc');
  const {room,round,question,closedAt}=target;
  const open={round,question,closedAt};
  const own=responsePath(room,open,'visitor');
  const incoming=ref(owner,own);
  const read=async key=>(await get(ref(owner,path+'/'+key))).val();
  await assertFails(setFloor(owner,room,open,true));
  await assertFails(ask(visitor,room,open,'visitor','尚未公布'));
  await presentActivityResult(owner,room,round,{presentation:open,revealAnswer:false});
  const initial=await read('published/'+round);
  await assertFails(ask(visitor,room,open,'visitor','尚未開放'));
  await assertFails(setFloor(visitor,room,open,true));
  await assertFails(setFloor(owner,room,{...open,closedAt:closedAt-1},true));
  await setFloor(owner,room,open,true);
  assert.deepEqual((await get(ref(visitor,floorPath(room)))).val(),open);
  await assertFails(ask(student,room,open,'student','未加入'));
  await assertFails(ask(visitor,room,open,'other-review','冒名'));
  await assertFails(ask(visitor,room,{...open,closedAt:closedAt-1},'visitor','舊輪次'));
  await assertFails(set(ref(visitor,own),{text:'   ',receivedAt:serverTimestamp()}));
  await assertFails(set(ref(visitor,own),{text:'a'.repeat(1001),receivedAt:serverTimestamp()}));
  await assertFails(set(ref(visitor,own),{text:'疑問',none:true,receivedAt:serverTimestamp()}));
  await assertFails(set(ref(visitor,own),{text:'疑問',receivedAt:serverTimestamp(),score:9}));
  await ask(visitor,room,open,'visitor',null);
  assert.equal((await get(incoming)).child('none').val(),true);
  await ask(visitor,room,open,'visitor','公轉需要幾天？');
  await ask(other,room,open,'other-review','另一則私人問題');
  await assertFails(get(ref(other,own)));
  await assertFails(get(ref(visitor,path+'/audienceQuestions')));
  await assertFails(remove(ref(visitor,own)));
  await setFloor(owner,room,open,false);
  await assertFails(ask(visitor,room,open,'visitor','已停止'));
  assert.equal((await get(incoming)).child('text').val(),'公轉需要幾天？');
  await setFloor(owner,room,open,true);
  await assertFails(projectRoster(visitor,room,true));
  await projectRoster(owner,room,true);
  await assertFails(get(ref(visitor,path+'/projectRoster')));
  const next=await publishAudienceQuestion(owner,room,'公轉需要幾天？',1,'課程用語');
  assert.notEqual(next,round);
  assert.equal(await read('currentActivityId'),next);
  assert.equal(await read('questionFloor'),null);
  assert.deepEqual(await read('published/'+round),initial);
  assert.equal((await get(incoming)).child('text').val(),'公轉需要幾天？');
  await assertFails(ask(visitor,room,open,'visitor','已換題'));
  const published=await read('published/'+next);
  assert.deepEqual(published.question,{kind:'short',prompt:'公轉需要幾天？',spec:{version:1},seconds:0});
  assert.equal(await read('replies/'+next),null);
  await submitActivityResponse(other,room,next,'other-review','["約365天"]',published,null);
  await closeActivity(owner,room,next);
  const fresh={room,round:next,question:next,closedAt:(await read('published/'+next)).closedAt};
  const choices={classFeedback:true,individualFeedback:true,instructions:'請簡短說明'};
  const plan=await planAssessment(owner,fresh,{action:'resume',choices});
  assert.deepEqual(plan.entries.map(e=>e.input.mode),['individual','class']);
  const calls=[];
  await runFeedback(owner,{...request(plan),publish:true},{...runner,generate:async input=>{
    calls.push(input.mode);
    assert.match(JSON.stringify(input),/公轉需要幾天/);
    assert.match(JSON.stringify(input),/365天/);
    assert.match(JSON.stringify(input),/課程用語/);
    assert.doesNotMatch(JSON.stringify(input),/甲的理由|另一則私人問題/);
    return {text:input.mode==='class'?'全班回饋':'個人回饋'};
  }});
  assert.deepEqual(calls,['individual','class']);
  assert.equal((await get(ref(other,feedbackAddress(fresh,'individual','other-review',true)))).child('text').val(),'個人回饋');
  await assertFails(get(ref(visitor,feedbackAddress(fresh,'individual','other-review',true))));
  assert.equal((await get(ref(visitor,feedbackAddress(fresh,'class','all',true)))).child('text').val(),'全班回饋');
  assert.equal(await read('publishedFeedback/'+round),null);
  await setFloor(owner,room,{round:next,question:next,closedAt:fresh.closedAt},true);
  await endResultDisplay(owner,room,next,fresh.closedAt);
  assert.equal(await read('questionFloor'),null);
  await assertFails(setFloor(owner,room,{round:next,question:next,closedAt:fresh.closedAt},true));
  await changePhase(owner,room,'ended');
  assert.equal(await read('projectRoster'),null);
});

test('showcase and results switch together, changing the key preserves the displayed statistics',async()=>{
  const {target,path}=await feedbackRoom('9f','7e');
  const {room,round,question,closedAt}=target;
  const id='1b'.repeat(16);
  const quiz={kind:'quiz',prompt:'選擇題',options:{a:'甲',b:'乙'},correct:'b',points:3,seconds:0};
  await saveRoomDraft(owner,room,{order:1,question:quiz},id);
  await publishActivity(owner,room,id);
  const read=async key=>(await get(ref(owner,path+'/'+key))).val();
  const current=()=>read('published/'+id);
  await submitActivityResponse(visitor,room,id,'visitor','b',await current(),null);
  await closeActivity(owner,room,id);
  const live={closedAt:(await current()).closedAt,question:id};
  const publish=()=>presentActivityResult(owner,room,id,{presentation:live,revealAnswer:true});
  assert.equal(answerPreference(await current()),true);
  await publish();
  const saved=(await current()).result;
  assert.equal(saved.correct,'b');
  await assertFails(update(ref(visitor,path+'/published/'+id+'/result'),{correct:null,points:null}));
  await assert.rejects(setResultAnswers(owner,room,id,live.closedAt-1,false),/變更/);
  await setResultAnswers(owner,room,id,live.closedAt,false);
  const hidden=await current();
  assert.equal(answerPreference(hidden),false);
  assert.equal(hidden.result.correct,undefined);
  assert.equal(hidden.result.points,undefined);
  assert.deepEqual(hidden.result.counts,saved.counts);
  assert.equal(resultDisplayEnded(hidden),false);
  await setResultAnswers(owner,room,id,live.closedAt,true);
  assert.deepEqual((await current()).result,saved);

  const replay={round,question,closedAt,whole:true,personal:true};
  const showcase={values:['["甲的理由"]'],phones:false,scores:{0:0}};
  const present=when=>presentActivityResult(owner,room,round,{replay,revealAnswer:false,
    presentation:{question,closedAt:when,showcase}});
  await assert.rejects(present(closedAt-1),/變更/);
  assert.equal(resultDisplayEnded(await current()),false);
  await present(closedAt);
  assert.equal(resultDisplayEnded(await current()),true);
  assert.deepEqual(await read('feedbackReplay'),replay);
  const gallery=await read('answerShowcase');
  assert.equal(gallery.replay,true);
  assert.equal(gallery.scores[0],0);
  assert.equal((await read('published/'+round+'/result')).total,2);
  await assertFails(get(ref(visitor,path+'/answerShowcase')));
  await changeShowcase(owner,room,gallery.id,'stop');
  assert.deepEqual(await read('feedbackReplay'),replay);
  await present(closedAt);
  await publish();
  assert.equal(await read('feedbackReplay'),null);
  assert.equal(await read('answerShowcase'),null);
  assert.equal(resultDisplayEnded(await current()),false);
  assert.deepEqual((await current()).result,saved);
});

test('answer showcases only copy selected published comments for the matching submission and position', async () => {
  const {path,target,other,runner,request,read}=await feedbackRoom('c5','d5');
  const {room,round,question,closedAt}=target;
  const plan=await planFeedback(owner,target,'individual',true);
  await runFeedback(owner,request(plan),{...runner,generate:async input=>({
    text:input.responses.includes('甲')?'甲草稿':'乙草稿',evaluation:{score:2,basis:'教師依據',needsReview:false}
  })});
  const replies=(await get(ref(owner,path+'/replies/'+round))).val();
  const selected=['other-review','visitor'].map(id=>({id,receivedAt:replies[id].receivedAt}));
  const values=selected.map(({id})=>replies[id].value);
  assert.equal(await readShowcaseComments(owner,target,selected),undefined);
  const deliver=async (key,text)=>reviewFeedback(owner,target,'individual',[
    {key,text,record:await read('individual',key)}
  ],'deliver');
  await deliver('visitor','甲公開評語');
  const comments=await readShowcaseComments(owner,target,selected);
  assert.deepEqual(comments,{1:'甲公開評語'});
  await deliver('other-review','乙公開評語');
  assert.deepEqual(await readShowcaseComments(owner,target,selected),{0:'乙公開評語',1:'甲公開評語'});
  assert.deepEqual(await readShowcaseComments(owner,target,selected.slice(1)),{0:'甲公開評語'});
  assert.equal(await readShowcaseComments(owner,target,[{id:'visitor',receivedAt:1}]),undefined);
  assert.equal(await readShowcaseComments(owner,{...target,closedAt:closedAt-1},selected),undefined);
  const location=path+'/answerShowcase';
  const present=selection=>showAnswers(owner,room,round,closedAt,question,plan.question,selection);
  await present({values,phones:false,comments});
  const screen=(await get(ref(owner,location))).val();
  assert.doesNotMatch(JSON.stringify(screen),/visitor|other-review|教師依據|score|receivedAt|草稿|乙公開評語/);
  await assertFails(get(ref(other,location+'/comments')));
  await assertFails(set(ref(owner,location+'/comments/2'),'無對應回答'));
  await assertFails(set(ref(owner,location+'/comments/0'),''));
  await assertFails(set(ref(owner,location+'/comments/0'),'字'.repeat(4001)));
  await assertFails(set(ref(owner,location+'/comments/0'),{basis:'私有'}));
  await assertFails(set(ref(owner,location+'/comments/visitor'),'姓名'));
  await changeShowcase(owner,room,screen.id,'phones');
  assert.equal((await get(ref(other,location+'/comments/1'))).val(),'甲公開評語');
  await assertFails(get(ref(other,feedbackAddress(target,'individual','visitor',true))));
  await assertFails(set(ref(other,location+'/comments/1'),'竄改'));
  await present({values,phones:true,names:['乙','甲']});
  assert.equal((await get(ref(other,location+'/comments'))).exists(),false);
  const seven = Array(7).fill(values[0]);
  await present({values:seven,phones:true,names:[...'ABCDEFG'],comments:{6:'作品 G'}});
  const last = await get(ref(other,location));
  assert.equal(last.child('values/6').val(),seven[6]);
  assert.equal(last.child('names/6').val(),'G');
  assert.equal(last.child('comments/6').val(),'作品 G');
  await assertFails(set(ref(owner,location+'/values/7'),values[0]));
  await assertFails(set(ref(owner,location+'/comments/7'),'H'));
  await assertFails(set(ref(owner,location+'/names'),[...'ABCDEF']));
  await changePhase(owner,room,'ended');
});

test('feedback stays private until reviewed and delivery is scoped to the close, recipient and text', async () => {
  const {path,target,other,runner,request,read}=await feedbackRoom('82','83');
  const whole=await planFeedback(owner,target,'class',false);
  assert.equal(whole.entries.length,1);
  const classPath=feedbackAddress(target,'class','all',true);
  await runFeedback(owner,request(whole),{...runner,generate:async input=>{
    assert.equal(input.material.statistics.answered,2);
    assert.match(input.responses,/甲的理由/);
    assert.match(input.responses,/乙/);
    assert.doesNotMatch(JSON.stringify(input),/Participant|visitor|other-review/);
    return {text:'班級草稿'};
  }});
  await assertFails(get(ref(visitor,feedbackPath(target,false))));
  await assertFails(get(ref(visitor,feedbackAddress(target,'class','all'))));
  await assertFails(get(ref(visitor,classPath)));
  await assertFails(set(ref(owner,classPath),{text:'未經審閱'}));
  const review={key:'all',record:await read('class','all'),text:'修訂後公開內容'};
  await reviewFeedback(owner,target,'class',[review],'deliver');
  await assertFails(get(ref(visitor,classPath)));
  await publishActivityResult(owner,target.room,target.round,false);
  assert.deepEqual((await get(ref(visitor,classPath))).val(),{text:review.text});
  await assertFails(get(ref(publicDb,classPath)));
  await assertFails(get(ref(student,classPath)));
  await assertFails(set(ref(owner,classPath+'/basis'),'教師資料'));
  await assertFails(reviewFeedback(owner,target,'class',[{...review,text:'舊版'}],'save'));
  const plan=await planFeedback(owner,target,'individual',true);
  assert.equal(plan.entries.length,2);
  await runFeedback(owner,request(plan),{...runner,parallel:true,generate:async input=>{
    const a=input.responses.includes('甲');
    assert.doesNotMatch(JSON.stringify(input),a?/乙|visitor|Participant/:/甲|other-review|Participant/);
    return {text:a?'甲的評語':'乙的評語',evaluation:{score:a?3:4,basis:'僅老師可見',needsReview:false}};
  }});
  const record=await read('individual','visitor');
  const taskIndex=path+'/aiTasks/'+target.round+'/'+target.question+'/individual';
  const index=(await get(ref(owner,taskIndex))).val();
  assert.equal(index.info.state,'completed');
  assert.equal(index.info.done,2);
  assert.equal(Object.keys(index.waiting).length,2);
  assert.doesNotMatch(JSON.stringify(index),/教師補充|甲的評語|乙的評語|僅老師可見/);
  await assertFails(get(ref(visitor,taskIndex)));
  await assertFails(get(ref(other,taskIndex+'/info')));
  await assertFails(set(ref(visitor,taskIndex+'/waiting/visitor'),true));
  assert.equal(record.suggestion,3);
  assert.equal(record.text,'甲的評語');
  assert.equal((await read('individual','other-review')).suggestion,4);
  assert.equal((await get(ref(owner,path+'/teacherGrades'))).exists(),false);
  const personal=feedbackAddress(target,'individual','visitor',true);
  await assertFails(get(ref(visitor,feedbackAddress(target,'individual','visitor'))));
  await assertFails(get(ref(visitor,feedbackPath(target,true)+'/individual')));
  await assertFails(set(ref(visitor,personal),{text:'自訂'}));
  await reviewFeedback(owner,target,'individual',[{key:'visitor',record,text:'修改甲的評語'}],'deliver');
  // Editing the comment must not mark the separate score suggestion as reviewed.
  assert.deepEqual((await get(ref(owner,taskIndex+'/waiting'))).val(),{'other-review':true,visitor:true});
  assert.deepEqual((await get(ref(visitor,personal))).val(),{text:'修改甲的評語',receivedAt:record.receivedAt});
  await assertFails(get(ref(other,personal)));
  await assertFails(get(ref(visitor,feedbackAddress(target,'individual','other-review',true))));
  const {round,question,closedAt}=target;
  const replay={round,question,closedAt,whole:true,personal:true};
  await assertFails(set(ref(visitor,path+'/feedbackReplay'),replay));
  await set(ref(owner,path+'/feedbackReplay'),replay);
  assert.deepEqual((await get(ref(other,path+'/feedbackReplay'))).val(),replay);
  await reviewFeedback(owner,target,'individual',[{key:'visitor',record:await read('individual','visitor'),text:''}],'withdraw');
  assert.equal((await get(ref(visitor,personal))).exists(),false);
  await reopenActivity(owner,target.room,round);
  assert.equal((await get(ref(owner,path+'/feedbackReplay'))).exists(),false);
  assert.equal((await get(ref(owner,taskIndex))).exists(),false);
  await assertFails(get(ref(visitor,classPath)));
  await assertFails(set(ref(owner,path+'/feedbackReplay'),replay));
  await assert.rejects(planFeedback(owner,target,'class',false),/更新/);
  await changePhase(owner,target.room,'ended');
});

test('feedback preserves interrupted work, avoids resending unknown outcomes and registers combined direct grades', async () => {
  const {target,runner,request,path,read}=await feedbackRoom('84','85',true);
  const plan=await planFeedback(owner,target,'individual',true);
  editResponses(plan.entries.find(e=>e.key==='other-review'),'移除資料之後的文字內容');
  let calls=0;
  await assert.rejects(runFeedback(owner,request(plan),{...runner,generate:async()=>{
    calls++;
    await assert.rejects(planFeedback(owner,target,'class',false),/執行中/);
    throw new Error('lost connection');
  }}),/lost connection/);
  assert.equal(calls,1);
  const resumed=await planFeedback(owner,target,'individual');
  assert.ok(resumed.includeScore);
  const sent=resumed.entries.find(e=>e.prior.state==='sending');
  assert.equal(sent.key,'visitor');
  assert.equal(sent.input.direct,false);
  const pending=resumed.entries.filter(e=>e.prior.state==='pending');
  assert.equal(pending.length,1);
  assert.equal(pending[0].prior.extra,'教師補充');
  await runFeedback(owner,request({...resumed,entries:pending}),{...runner,generate:async input=>{
    calls++;
    assert.equal(input.direct,true);
    assert.equal(input.responses,'移除資料之後的文字內容');
    assert.doesNotMatch(JSON.stringify(input),/乙/);
    return {text:'獨立評語',evaluation:{score:4,needsReview:false,basis:'可見證據'}};
  }});
  assert.equal(calls,2);
  const grade=path+'/teacherGrades/'+target.round+'/'+target.question+'/other-review';
  assert.equal((await get(ref(owner,grade))).val().score,4);
  assert.equal((await read('individual','other-review')).text,'獨立評語');
  assert.equal((await read('individual','visitor')).state,'sending');
  await assert.rejects(runFeedback(owner,request(plan),{...runner,generate:async()=>assert.fail()}));
  await changePhase(owner,target.room,'ended');
});

test('feedback cancellation only pauses unstarted work and preserves the approved subset, model, and extra instructions', async () => {
  const {target,request,runner}=await feedbackRoom('86','87');
  const plan=await planFeedback(owner,target,'individual',false);
  let stop=false;
  await runFeedback(owner,request(plan),{...runner,cancelled:()=>stop,generate:async input=>{
    assert.equal(stop,false);
    assert.equal(input.maximum,undefined);
    stop=true;
    return {text:'完成的回覆'};
  }});
  const restored=await planFeedback(owner,target,'individual');
  assert.equal(restored.includeScore,false);
  assert.equal(restored.entries.filter(e=>e.prior.state==='draft').length,1);
  const pending=restored.entries.find(e=>e.prior.state==='pending');
  assert.equal(pending.prior.extra,'教師補充');
  assert.equal(pending.prior.model,'demo');
  assert.equal((await get(ref(owner,base+'/aiLock'))).exists(),false);
  await changePhase(owner,target.room,'ended');
});

test('feedback for a form uses just the selected subquestion and the moderated word distribution', async () => {
  const item={id:'8a'.repeat(16),token:'89'.repeat(16),mode:'visitor',title:'AI form'};
  const cloud=specimens.find(s=>s.question.kind==='cloud');
  const code=specimens.find(s=>s.question.kind==='code');
  await open(owner,item);
  await join(visitor,item,'visitor');
  await changePhase(owner,item.id,'active');
  await saveRoomDraft(owner,item.id,{order:0,question:{...cloud.question,ai:{classFeedback:true}}},cloud.id);
  await saveRoomDraft(owner,item.id,{order:1,question:code.question},code.id);
  await publishActivityForm(owner,item.id,[cloud.id,code.id],'評量表單',0);
  const path=roomPath(item);
  const round=(await get(ref(owner,path+'/currentActivityId'))).val();
  const activity=async()=> (await get(ref(owner,path+'/published/'+round))).val();
  await submitActivityResponse(visitor,item.id,round,'visitor',{[cloud.id]:JSON.stringify(['移除的詞','替代前']),[code.id]:code.value},await activity(),null);
  await closeActivity(owner,item.id,round);
  await publishActivityResult(owner,item.id,round,false,false,{[cloud.id]:new Map([['移除的詞',''],['替代前','公開詞']])});
  const target={room:item.id,round,question:cloud.id,closedAt:(await activity()).closedAt};
  const {entries}=await planFeedback(owner,target,'class',false);
  assert.equal(entries.length,1);
  assert.match(entries[0].input.responses,/公開詞/);
  assert.doesNotMatch(JSON.stringify(entries[0].input),/移除的詞|替代前|x <- 3/);
  editResponses(entries[0],'人工刪修');
  assert.doesNotMatch(JSON.stringify(entries[0].input),/公開詞/);
  await assert.rejects(planFeedback(owner,target,'individual',false),/不適用|不支援/);
  await changePhase(owner,item.id,'ended');
});

test('feedback score suggestions are optional, private, and cannot overwrite a competing manual grade', async () => {
  const {target,request,path,runner,read}=await feedbackRoom('8b','8c',false,false);
  const plan=await planFeedback(owner,target,'individual',true);
  await runFeedback(owner,request(plan),{...runner,generate:async input=>{
    assert.equal(input.comment,false);
    return {evaluation:{score:0,needsReview:false,basis:'未提出證據'}};
  }});
  const grades=path+'/teacherGrades/'+target.round+'/'+target.question+'/';
  const first=await read('individual','visitor');
  const second=await read('individual','other-review');
  assert.equal((await get(ref(visitor,grades+'visitor'))).exists(),false);
  await assertFails(adoptSuggestion(visitor,target,'visitor',first));
  await assertFails(adoptSuggestion(owner,target,'visitor',{...first,suggestion:4}));
  await assertFails(set(ref(owner,grades+'visitor'),{score:0,receivedAt:first.receivedAt,source:'suggestion'}));
  await adoptSuggestion(owner,target,'visitor',first);
  assert.deepEqual((await get(ref(visitor,grades+'visitor'))).val(),{score:0,receivedAt:first.receivedAt,source:'suggestion'});
  assert.equal((await read('individual','visitor')).state,'accepted');
  await assertFails(update(ref(owner,grades+'visitor'),{score:1}));
  await set(ref(owner,grades+'visitor'),{score:1,receivedAt:first.receivedAt,source:'teacher'});
  assert.equal((await get(ref(visitor,grades+'visitor/source'))).val(),'teacher');
  assert.equal((await get(ref(owner,path+'/publishedFeedback'))).exists(),false);
  await assertFails(adoptSuggestion(owner,target,'visitor',first));
  await set(ref(owner,grades+'other-review'),{score:5,receivedAt:second.receivedAt});
  await assertFails(adoptSuggestion(owner,target,'other-review',second));
  assert.equal((await get(ref(owner,grades+'other-review'))).val().score,5);
  assert.equal((await read('individual','other-review')).adopted,undefined);
  await changePhase(owner,target.room,'ended');
});

test('released scores update live as grading proceeds and auto-share only the current task progress', async () => {
  const {target,path,other}=await feedbackRoom('8d','8e',true);
  const {room,round,question,closedAt}=target;
  const result=path+'/published/'+round+'/result';
  const distribution=result+'/scoreDistribution';
  const progress=progressPath(target.room,target.round,target.closedAt);
  const plan=await planScoring(owner,target);
  await publishActivityResult(owner,room,round,false);
  assert.deepEqual((await get(ref(visitor,distribution))).val(),{maximum:5,closedAt});
  const seen=[];
  await runScoring(owner,plan,{model:'demo',current:()=>true,cancelled:()=>false,media:async()=>[],progress:()=>{},
    parallel:false,retryUnknown:false,score:async input=>{
      if (!seen.length) {
        const feed=(await get(ref(visitor,progress))).val();
        assert.equal(feed.mode,'score');
        assert.equal(feed.state,'working');
        assert.equal(feed.done,0);
        await endResultDisplay(owner,room,round,closedAt);
      } else {
        await assertFails(get(ref(other,progress)));
        await publishActivityResult(owner,room,round,false,true);
        assert.equal((await get(ref(other,progress))).val().done,1);
        assert.deepEqual((await get(ref(visitor,distribution))).val(),{maximum:5,closedAt,counts:{s0:1}});
      }
      seen.push(input.answer);
      return {score:seen.length===1?0:4,basis:'不可公開',needsReview:false};
    }
  });
  assert.equal(seen.length,2);
  assert.deepEqual((await get(ref(other,distribution))).val(),{maximum:5,closedAt,counts:{s0:1,s4:1}});
  await assertFails(set(ref(visitor,distribution+'/counts/s3'),1));
  await assertFails(set(ref(owner,distribution+'/counts/visitor'),1));
  await assertFails(set(ref(owner,distribution+'/details'),'private'));
  await assertFails(set(ref(owner,distribution+'/counts/s3'),-1));
  await assertFails(get(ref(visitor,path+'/teacherGrades/'+round+'/'+question+'/other-review')));
  const stamp=plan.entries.find(e=>e.uid==='visitor').receivedAt;
  await set(ref(owner,path+'/teacherGrades/'+round+'/'+question+'/visitor'),{score:5,receivedAt:stamp});
  await refreshPublishedScores(owner,room,round,question,closedAt);
  assert.deepEqual((await get(ref(visitor,distribution))).val().counts,{s5:1,s4:1});
  await publishActivityResult(owner,room,round,false);
  assert.deepEqual((await get(ref(visitor,distribution))).val().counts,{s5:1,s4:1});
  await reopenActivity(owner,room,round);
  await refreshPublishedScores(owner,room,round,question,closedAt);
  assert.equal((await get(ref(visitor,result))).exists(),false);
  await changePhase(owner,room,'ended');
});

test('publishing while scoring a form includes graded zeroes, isolates subquestions and follows versioned updates', async () => {
  const item={id:'8f'.repeat(16),token:'90'.repeat(16),mode:'visitor',title:'AI histogram'};
  const path=roomPath(item);
  const essay=specimens.find(s=>s.question.kind==='essay');
  const code=specimens.find(s=>s.question.kind==='code');
  await open(owner,item);
  await join(visitor,item,'visitor');
  await changePhase(owner,item.id,'active');
  await saveRoomDraft(owner,item.id,{order:0,question:{...essay.question,ai:{scoring:true,directScore:true}}},essay.id);
  await saveRoomDraft(owner,item.id,{order:1,question:code.question},code.id);
  await publishActivityForm(owner,item.id,[essay.id,code.id],'題組',0);
  const round=(await get(ref(owner,path+'/currentActivityId'))).val();
  const activity=async()=> (await get(ref(owner,path+'/published/'+round))).val();
  await submitActivityResponse(visitor,item.id,round,'visitor',{[essay.id]:essay.value,[code.id]:code.value},await activity(),null);
  await closeActivity(owner,item.id,round);
  const target={room:item.id,round,question:essay.id,closedAt:(await activity()).closedAt};
  const plan=await planScoring(owner,target);
  const dest=path+'/published/'+round+'/formResult/questions/';
  const codeStamp=(await get(ref(owner,path+'/replies/'+round+'/visitor/answers/'+code.id+'/receivedAt'))).val();
  await set(ref(owner,path+'/teacherGrades/'+round+'/'+code.id+'/visitor'),{score:0,receivedAt:codeStamp});
  await runScoring(owner,plan,{model:'demo',current:()=>true,cancelled:()=>false,media:async()=>[],progress:()=>{},
    parallel:false,retryUnknown:false,score:async()=>{
      assert.equal((await get(ref(visitor,dest))).exists(),false);
      await publishActivityResult(owner,item.id,round,false);
      assert.deepEqual((await get(ref(visitor,dest+code.id+'/scoreDistribution/counts'))).val(),{s0:1});
      return {score:4,basis:'說明',needsReview:false};
    }
  });
  assert.deepEqual((await get(ref(visitor,dest+essay.id+'/scoreDistribution/counts'))).val(),{s4:1});
  assert.deepEqual((await get(ref(visitor,dest+code.id+'/scoreDistribution/counts'))).val(),{s0:1});
  await changePhase(owner,item.id,'ended');
});

test('two workers finishing together keep every grade in the released distribution', async () => {
  const {target,path}=await feedbackRoom('91','92',true);
  await publishActivityResult(owner,target.room,target.round,false);
  const plan=await planScoring(owner,target);
  let unblock;
  const barrier=new Promise(resolve=>{unblock=resolve;});
  let calls=0;
  const completed=await runScoring(owner,plan,{model:'demo',current:()=>true,cancelled:()=>false,media:async()=>[],progress:()=>{},
    parallel:true,retryUnknown:false,score:async input=>{
      if (++calls===2) unblock();
      await barrier;
      return {score:input.answer.startsWith('甲')?1:5,basis:'證據',needsReview:false};
    }
  });
  assert.equal(completed.graded,2);
  const distribution=(await get(ref(visitor,path+'/published/'+target.round+'/result/scoreDistribution'))).val();
  assert.deepEqual(distribution.counts,{s1:1,s5:1});
  assert.equal((await get(ref(visitor,progressPath(target.room,target.round,target.closedAt)))).val().state,'completed');
  await changePhase(owner,target.room,'ended');
});

test('automatic feedback follows release, withdrawal, replay and private recipients without regenerating', async () => {
  const {target,path,other,runner,request,read}=await feedbackRoom('92','93',false,true,0.01);
  const whole=feedbackAddress(target,'class','all',true);
  const personal=feedbackAddress(target,'individual','visitor',true);
  const progress=ref(visitor,progressPath(target.room,target.round,target.closedAt));
  const {room,round,question,closedAt}=target;
  const plan=await planFeedback(owner,target,'class');
  await runFeedback(owner,{...request(plan),withResults:true},{...runner,generate:async()=>{
    await assertFails(get(progress));
    assert.equal((await get(ref(owner,progressPath(target.room,target.round,target.closedAt)))).val().mode,'class');
    await publishActivityResult(owner,room,round,false);
    assert.equal((await get(progress)).val().questionId,question);
    await endResultDisplay(owner,room,round,closedAt);
    await assertFails(get(progress));
    await assertFails(get(ref(visitor,whole)));
    return {text:'全班評語'};
  }});
  await assertFails(get(progress));
  await assertFails(get(ref(visitor,whole)));
  await publishActivityResult(owner,room,round,false,true);
  assert.deepEqual((await get(ref(visitor,whole))).val(),{text:'全班評語'});
  const individual=await planFeedback(owner,target,'individual',true);
  await runFeedback(owner,{...request(individual),withResults:true},{...runner,generate:async input=>{
    assert.equal(input.scoreStep,0.01);
    return {text:'私人回饋',evaluation:{score:2.29,needsReview:false,basis:'評分依據'}};
  }});
  assert.equal((await get(ref(visitor,personal))).val().text,'私人回饋');
  await assertFails(get(ref(other,personal)));
  const suggestion=await read('individual','visitor');
  assert.equal(suggestion.suggestion,2.29);
  await adoptSuggestion(owner,target,'visitor',suggestion);
  assert.equal((await get(ref(owner,path+'/aiTasks/'+round+'/'+question+'/individual/waiting/visitor'))).exists(),false);
  const grade=ref(owner,path+'/teacherGrades/'+round+'/'+question+'/visitor');
  assert.equal((await get(grade)).val().score,2.29);
  await assertFails(update(grade,{score:2.291}));
  const records=await readRoomSnapshot(owner,room);
  assert.equal(roomReport(records).questions[0].cells.get('visitor').score,2.29);
  assert.ok(activityTables(records).find(t=>t.title==='活動回覆').rows.slice(1).some(row=>row[4]===2.29));
  await endResultDisplay(owner,room,round,closedAt);
  await assertFails(get(ref(visitor,whole)));
  await assertFails(get(ref(visitor,personal)));
  await set(ref(owner,path+'/feedbackReplay'),{round,question,closedAt,whole:true,personal:false});
  assert.equal((await get(ref(visitor,whole))).val().text,'全班評語');
  await assertFails(get(ref(visitor,personal)));
  await set(ref(owner,path+'/feedbackReplay'),{round,question,closedAt,whole:false,personal:true});
  assert.equal((await get(ref(visitor,personal))).val().text,'私人回饋');
  await assertFails(get(ref(other,personal)));
  await assertFails(get(ref(visitor,whole)));
  await remove(ref(owner,path+'/feedbackReplay'));
  await assertFails(get(ref(visitor,personal)));
  await publishActivityResult(owner,room,round,false,true);
  assert.equal((await get(ref(visitor,personal))).val().text,'私人回饋');
  await changePhase(owner,room,'ended');
});

test('room display settings apply to all releases while personal feedback stays private',async()=>{
  const ai={classFeedback:true,individualFeedback:true};
  const {target,path,runner,request,other}=await feedbackRoom('a9','b9',false,true,1,ai);
  const {room,round,question,closedAt}=target;
  const personal=feedbackAddress(target,'individual','visitor',true);
  const whole=feedbackAddress(target,'class','all',true);
  const settings=path+'/resultDisplay';
  const replay=replaySelection(target,ai);
  assert.deepEqual((await readRoomDisplay(owner,room)).results,defaultDisplay);
  await assertFails(set(ref(visitor,settings),defaultDisplay));
  await assertFails(set(ref(owner,settings),{...defaultDisplay,phoneClass:'yes'}));
  await assertFails(set(ref(owner,settings),{...defaultDisplay,other:true}));
  await assertFails(set(ref(owner,path+'/published/'+round+'/resultDisplay/'+question),{...defaultDisplay,closedAt}));
  const results={...defaultDisplay,phoneClass:false,screenStats:false};
  const preferences={online:{projection:true,waiting:false},submissions:true,optionCounts:false,results};
  await setProgressVisibility(owner,room,preferences);
  assert.deepEqual(await readRoomDisplay(owner,room),preferences);
  assert.deepEqual((await get(ref(visitor,settings))).val(),results);
  assert.deepEqual(displayOptionsFor(results,replay),results);
  const plan=await planAssessment(owner,target);
  await runFeedback(owner,{...request(plan),publish:true},{...runner,generate:async input=>({text:input.mode==='class'?'全班':'個人'})});
  await assertFails(get(ref(visitor,whole)));
  assert.equal((await get(ref(visitor,personal))).child('text').val(),'個人');
  await assertFails(get(ref(other,personal)));
  await setProgressVisibility(owner,room,{results:{...defaultDisplay,personal:false}});
  assert.equal((await get(ref(visitor,whole))).child('text').val(),'全班');
  await assertFails(get(ref(visitor,personal)));
  const next=specimens.find(s=>s.question.kind==='code');
  await saveRoomDraft(owner,room,{order:1,question:next.question},next.id);
  await publishActivity(owner,room,next.id);
  await replayActivityResult(owner,room,replay);
  await assertFails(get(ref(visitor,personal)));
  await setProgressVisibility(owner,room,{results});
  await assertFails(get(ref(visitor,whole)));
  assert.equal((await get(ref(visitor,personal))).child('text').val(),'個人');
  await assertFails(get(ref(other,personal)));
  await endReplay(owner,room);
  await assertFails(get(ref(visitor,personal)));
  await closeActivity(owner,room,next.id);
  await publishActivityResult(owner,room,next.id,false);
  assert.deepEqual(await readRoomDisplay(owner,room),preferences);
  await replayActivityResult(owner,room,replay);
  await endReplay(owner,room);
  const current=(await get(ref(owner,path+'/published/'+next.id))).val();
  assert.ok(resultDisplayEnded(current));
  assert.ok(current.result);
  await changePhase(owner,room,'ended');
  await assertFails(set(ref(owner,settings),defaultDisplay));
});

test('starting AI for a past question publishes it before generation without changing the open question',async()=>{
  const {target,path,runner,request}=await feedbackRoom('ae','bf',false,true,1,{classFeedback:true});
  const {room,round}=target;
  const next=specimens.find(s=>s.question.kind==='code');
  await saveRoomDraft(owner,room,{order:1,question:next.question},next.id);
  await publishActivity(owner,room,next.id);
  const plan=await planAssessment(owner,target);
  await runFeedback(owner,{...request(plan),presentPast:true},{...runner,generate:async()=>{
    assert.equal((await get(ref(visitor,path+'/feedbackReplay/round'))).val(),round);
    assert.equal((await get(ref(visitor,path+'/published/'+round+'/result/total'))).val(),2);
    return {text:'全班點評'};
  }});
  assert.equal((await get(ref(visitor,feedbackAddress(target,'class','all',true)))).child('text').val(),'全班點評');
  assert.equal((await get(ref(owner,path+'/currentActivityId'))).val(),next.id);
  await changePhase(owner,room,'ended');
});

test('replaying a past question can release its results once without interrupting current answers',async()=>{
  const {target,path,runner,request}=await feedbackRoom('98','9a');
  const {room,round,question,closedAt}=target;
  const info={round,question,closedAt,whole:true,personal:false};
  const next=specimens.find(s=>s.question.kind==='code');
  const current=ref(owner,path+'/currentActivityId');
  const result=ref(owner,path+'/published/'+round+'/result');
  const text=ref(visitor,feedbackAddress(target,'class','all',true));
  await assert.rejects(replayActivityResult(owner,room,info),/公布統計結果/);
  await saveRoomDraft(owner,room,{order:1,question:next.question},next.id);
  const plan=await planFeedback(owner,target,'class');
  await runFeedback(owner,{...request(plan),withResults:true},{...runner,generate:async()=>{
    await publishActivity(owner,room,next.id);
    return {text:'前一題的點評'};
  }});
  await assertFails(get(text));
  const submission=specimens.find(s=>s.question.kind==='essay');
  const share=when=>showAnswers(owner,room,round,closedAt,question,submission.question,{values:[submission.value],phones:false},false,when);
  await assertFails(share(round));
  await assertFails(share('af'.repeat(16)));
  await share(next.id);
  const display=ref(owner,path+'/answerShowcase');
  const displayId=(await get(display)).child('id').val();
  await assertFails(get(ref(visitor,path+'/answerShowcase')));
  assert.equal((await get(result)).exists(),false);
  assert.equal((await get(ref(owner,path+'/feedbackReplay'))).exists(),false);
  await changeShowcase(owner,room,displayId,'phones');
  assert.equal((await get(ref(visitor,path+'/answerShowcase'))).child('values/0').val(),submission.value);
  await assertFails(get(text));
  await changeShowcase(owner,room,displayId,'stop');
  await assert.rejects(replayActivityResult(owner,room,{...info,closedAt:closedAt-1}),/變更/);
  assert.equal((await get(result)).exists(),false);
  await replayActivityResult(owner,room,info);
  assert.equal((await get(text)).val().text,'前一題的點評');
  const progress=ref(visitor,progressPath(room,round,closedAt));
  assert.equal((await get(progress)).val().state,'completed');
  const saved=(await get(result)).val();
  assert.equal(saved.total,2);
  assert.equal(saved.correct,undefined);
  assert.equal((await get(current)).val(),next.id);
  const activity=(await get(ref(owner,path+'/published/'+next.id))).val();
  await submitActivityResponse(visitor,room,next.id,'visitor',next.value,activity,null);
  const essay=specimens.find(s=>s.question.kind==='essay');
  const present=()=>showAnswers(owner,room,round,closedAt,question,essay.question,{values:[essay.value],phones:true},true);
  await present();
  assert.equal((await get(ref(visitor,path+'/answerShowcase'))).child('values/0').val(),essay.value);
  await endReplay(owner,room);
  assert.equal((await get(ref(owner,path+'/answerShowcase'))).exists(),false);
  await assertFails(present());
  await assertFails(get(progress));
  await assertFails(get(text));
  await replayActivityResult(owner,room,{...info,whole:false});
  await assertFails(get(text));
  assert.deepEqual((await get(result)).val(),saved);
  assert.equal((await get(ref(owner,path+'/replies/'+next.id+'/visitor/value'))).val(),next.value);
  await changePhase(owner,room,'ended');
});

test('half and tenth point grades retain precision in AI, manual overrides and published scores',async()=>{
  for (const [id,token,step,score,invalid] of [['94','95',0.5,3.5,3.25],['96','97',0.1,2.9,2.91]]) {
    const {target,path,runner}=await feedbackRoom(id,token,true,true,step);
    const {room,round,question}=target;
    await publishActivityResult(owner,room,round,false);
    const plan=await planScoring(owner,target);
    await runScoring(owner,plan,{...runner,model:'demo',retryUnknown:false,score:async input=>{
      assert.equal(input.scoreStep,step);
      return {score,needsReview:false,basis:'評量'};
    }});
    const grade=ref(owner,path+'/teacherGrades/'+round+'/'+question+'/visitor');
    assert.equal((await get(grade)).val().score,score);
    await assertFails(update(grade,{score:invalid}));
    const histogram=(await get(ref(visitor,path+'/published/'+round+'/result/scoreDistribution'))).val();
    assert.equal(histogram.scoreStep,step);
    assert.deepEqual(histogram.counts,{['s'+Math.round(score/step)]:2});
    await changePhase(owner,room,'ended');
  }
});

test('the classroom action reuses the existing grant on retry and after a temporary verification failure',async t=>{
  const {state,googleAuth,login}=classroomLogin(t);
  await login('same-token');
  const calls=state.calls.length;
  await googleAuth.ensure(true);
  await googleAuth.ensure(true);
  assert.equal(state.calls.length,calls);
  googleAuth.failed(new Error('temporary verification error'),true);
  assert.equal(googleAuth.ready(),false);
  await googleAuth.ensure(true);
  assert.ok(googleAuth.ready());
  assert.ok(state.calls.every(([,header])=>header==='Bearer same-token'));
  googleAuth.expired();
  await assert.rejects(googleAuth.ensure(false),/Google 授權/);
});

test('one classroom assessment publishes before dispatch, combines grade and feedback, and skips graded work',async()=>{
  const {target,path,runner,request,other}=await feedbackRoom('a1','b1',true,true,0.5);
  const {room,round,question,closedAt}=target;
  const grades=path+'/teacherGrades/'+round+'/'+question;
  const answers=(await get(ref(owner,path+'/replies/'+round))).val();
  await set(ref(owner,grades+'/visitor'),{score:4.5,receivedAt:answers.visitor.receivedAt});
  const plan=await planAssessment(owner,target);
  assert.equal(plan.entries.length,3);
  assert.equal(plan.entries.filter(e=>e.input.maximum).length,1);
  const ids=new Set();
  let calls=0;
  await runFeedback(owner,{...request(plan),publish:true},{...runner,parallel:true,generate:async input=>{
    calls++;
    const progress=(await get(ref(visitor,progressPath(room,round,closedAt)))).val();
    ids.add(progress.taskId);
    assert.equal(progress.total,3);
    assert.equal(progress.mode,'assessment');
    assert.equal((await get(ref(visitor,path+'/published/'+round+'/result'))).val().total,2);
    if (input.mode==='class') {
      assert.equal(calls,3);
      assert.equal(progress.done,2);
      assert.equal(input.material.scoreDistribution.graded,2);
      assert.equal(input.material.scoreDistribution.average,4);
      assert.doesNotMatch(JSON.stringify(input),/甲評語|乙評語|私人依據|other-review|visitor/);
      for (const uid of ['visitor','other-review']) {
        assert.ok((await get(ref(owner,feedbackAddress(target,'individual',uid,true)))).child('text').exists());
      }
      return {text:'課堂摘要'};
    }
    assert.equal(input.comment,true);
    if (input.responses.includes('甲')) {
      assert.doesNotMatch(input.responses,/乙/);
      assert.equal(input.maximum,undefined);
      return {text:'甲評語'};
    }
    assert.doesNotMatch(input.responses,/甲/);
    assert.equal(input.maximum,5);
    return {text:'乙評語',evaluation:{score:3.5,needsReview:false,basis:'私人依據'}};
  }});
  assert.equal(calls,3);
  assert.equal(ids.size,1);
  assert.equal((await get(ref(visitor,grades+'/visitor'))).val().score,4.5);
  assert.equal((await get(ref(other,grades+'/other-review'))).val().score,3.5);
  const personal=feedbackAddress(target,'individual','visitor',true);
  const second=feedbackAddress(target,'individual','other-review',true);
  assert.deepEqual((await get(ref(visitor,personal))).val(),{text:'甲評語',receivedAt:answers.visitor.receivedAt});
  assert.deepEqual((await get(ref(other,second))).val(),{text:'乙評語',receivedAt:answers['other-review'].receivedAt});
  assert.equal((await get(ref(other,feedbackAddress(target,'class','all',true)))).val().text,'課堂摘要');
  await assertFails(get(ref(other,personal)));
  await assertFails(get(ref(visitor,second)));
  await assertFails(get(ref(visitor,feedbackPath(target,true)+'/individual')));
  assert.deepEqual((await get(ref(visitor,path+'/published/'+round+'/result/scoreDistribution/counts'))).val(),{s7:1,s9:1});
  assert.equal((await planAssessment(owner,target)).entries.length,0);
  const rewrite=await planAssessment(owner,target,{action:'rewritePersonal'});
  assert.equal(rewrite.entries.length,2);
  assert.ok(rewrite.entries.every(e=>e.input.comment && !e.input.maximum));
  assert.equal((await planAssessment(owner,target,{action:'rewriteClass'})).entries.length,1);
  await changePhase(owner,room,'ended');
});

test('resume can recover a legacy interrupted class request without retaking a score or personal comment',async()=>{
  const {target,path,runner,request}=await feedbackRoom('af','b8',true,true,1);
  const plan=await planAssessment(owner,target);
  await assert.rejects(runFeedback(owner,{...request(plan),publish:true},{...runner,parallel:true,generate:async input=>{
    if (input.mode==='class') throw new Error('lost response');
    return {text:'已存評語',evaluation:{score:4,needsReview:false,basis:'已存依據'}};
  }}),/lost response/);
  const saved=(await get(ref(owner,path+'/teacherGrades'))).val();
  const personal=(await get(ref(owner,feedbackPath(target,true)+'/individual'))).val();
  assert.equal((await planAssessment(owner,target)).entries.length,0);
  const resume=await planAssessment(owner,target,{action:'resume'});
  assert.equal(resume.unknown,1);
  assert.deepEqual(resume.entries.map(e=>e.input.mode),['class']);
  await runFeedback(owner,request(resume),{...runner,generate:async()=>({text:'補做全班點評'})});
  assert.deepEqual((await get(ref(owner,path+'/teacherGrades'))).val(),saved);
  assert.deepEqual((await get(ref(owner,feedbackPath(target,true)+'/individual'))).val(),personal);
  assert.equal((await get(ref(visitor,feedbackAddress(target,'class','all',true)))).child('text').val(),'補做全班點評');
  assert.equal((await planAssessment(owner,target,{action:'resume'})).entries.length,0);
  await changePhase(owner,target.room,'ended');
});

test('feedback ignores legacy parallel settings, waits a second and resumes the exact 429 item',async()=>{
  const {target,runner,request,path}=await feedbackRoom('c9','d9',true,true,1);
  const choices={classFeedback:true,individualFeedback:true,instructions:''};
  const resume=()=>planAssessment(owner,target,{action:'resume',choices});
  const calls=[];
  const execute=async plan=>{
    let finished=0;
    await runFeedback(owner,{...request(plan),parallel:true},{...runner,parallel:true,generate:async input=>{
      if (finished) assert.ok(performance.now()-finished>=995);
      calls.push(input.mode==='class'?'class':input.responses);
      if (calls.length===2 || calls.length===4) throw new GeminiRateLimited();
      finished=performance.now();
      return input.mode==='class'?{text:'全班點評'}:{text:'私人評語',evaluation:{score:4,needsReview:false,basis:'依據'}};
    }});
  };
  await assert.rejects(execute(await resume()),GeminiRateLimited);
  assert.equal(calls.length,2);
  const settings=ref(owner,path+'/aiTasks/'+target.round+'/'+target.question+'/assessment/settings');
  assert.equal((await get(settings)).child('parallel').val(),false);
  const pending=await resume();
  assert.equal(pending.unknown,0);
  assert.deepEqual(pending.entries.map(e=>e.input.mode),['individual','class']);
  await assert.rejects(execute(pending),GeminiRateLimited);
  assert.equal(calls[2],calls[1]);
  assert.notEqual(calls[0],calls[1]);
  const summary=await resume();
  assert.equal(summary.unknown,0);
  assert.deepEqual(summary.entries.map(e=>e.input.mode),['class']);
  await execute(summary);
  assert.deepEqual(calls.slice(3),['class','class']);
  assert.equal((await resume()).entries.length,0);
  await changePhase(owner,target.room,'ended');
});

test('a class 503 leaves personal results published and only the summary can resume',async()=>{
  const {target,runner,request,path}=await feedbackRoom('ac','bc',true,true,1);
  const calls=[];
  const plan=await planAssessment(owner,target);
  await assert.rejects(runFeedback(owner,{...request(plan),publish:true},{...runner,parallel:true,generate:async input=>{
    calls.push(input.mode);
    if (input.mode==='class') throw new GeminiUnavailable();
    return {text:'私人評語',evaluation:{score:4,needsReview:false,basis:'教師依據'}};
  }}),GeminiUnavailable);
  assert.deepEqual(calls,['individual','individual','class']);
  assert.equal((await get(ref(visitor,feedbackAddress(target,'individual','visitor',true)))).child('text').val(),'私人評語');
  const grades=ref(owner,path+'/teacherGrades');
  const saved=(await get(grades)).val();
  const pending=await planAssessment(owner,target);
  assert.equal(pending.unknown,0);
  assert.deepEqual(pending.entries.map(e=>e.input.mode),['class']);
  assert.equal(pending.remaining,false);
  const progress=ref(visitor,progressPath(target.room,target.round,target.closedAt));
  assert.equal((await get(progress)).child('state').val(),'paused');
  await runFeedback(owner,request(pending),{...runner,generate:async input=>{
    assert.equal(input.material.scoreDistribution.graded,2);
    assert.equal(input.material.scoreDistribution.average,4);
    return {text:'全班點評'};
  }});
  assert.deepEqual((await get(grades)).val(),saved);
  assert.equal((await get(progress)).child('state').val(),'completed');
  assert.equal((await get(ref(visitor,feedbackAddress(target,'class','all',true)))).child('text').val(),'全班點評');
  assert.equal((await planAssessment(owner,target)).entries.length,0);
  await changePhase(owner,target.room,'ended');
});

test('personal 503 blocks class work until the missing score is saved, with or without a comment',async()=>{
  for (const [id,token,comments] of [['a3','b3',true],['a4','b4',false]]) {
    const {target,runner,request}=await feedbackRoom(id,token,true,comments,1);
    const plan=await planAssessment(owner,target);
    const calls=[];
    const success={...(comments?{text:'個人評語'}:{}),evaluation:{score:3,needsReview:false,basis:'評分依據'}};
    await assert.rejects(runFeedback(owner,{...request(plan),publish:true},{...runner,generate:async input=>{
      calls.push(input.mode);
      if (calls.length===2) throw new GeminiUnavailable();
      return success;
    }}),GeminiUnavailable);
    assert.deepEqual(calls,['individual','individual']);
    const pending=await planAssessment(owner,target);
    assert.equal(pending.unknown,0);
    assert.deepEqual(pending.entries.map(e=>e.input.mode),['individual','class']);
    await runFeedback(owner,request(pending),{...runner,parallel:true,generate:async input=>{
      calls.push(input.mode);
      if (input.mode==='class') {
        assert.equal(input.material.scoreDistribution.graded,2);
        return {text:'全班點評'};
      }
      assert.equal(input.comment,comments);
      assert.equal(input.direct,true);
      return success;
    }});
    assert.deepEqual(calls,['individual','individual','individual','class']);
    assert.equal((await planAssessment(owner,target)).entries.length,0);
    await changePhase(owner,target.room,'ended');
  }
});

test('a missing personal response blocks the class stage after an ambiguous interruption',async()=>{
  const {target,runner,request}=await feedbackRoom('ad','bd',true,true,1);
  const plan=await planAssessment(owner,target);
  const success={text:'個人評語',evaluation:{score:4,needsReview:false,basis:'判斷依據'}};
  await assert.rejects(runFeedback(owner,request(plan),{...runner,generate:async()=>{throw new Error('timeout');}}),/timeout/);
  const resume=await planAssessment(owner,target);
  assert.equal(resume.unknown,1);
  assert.deepEqual(resume.entries.map(e=>e.input.mode),['individual']);
  const combined=await planAssessment(owner,target,{action:'resume'});
  assert.equal(combined.unknown,1);
  assert.deepEqual(combined.entries.map(e=>e.input.mode),['individual','individual','class']);
  await runFeedback(owner,request(resume),{...runner,generate:async()=>success});
  assert.equal((await planAssessment(owner,target)).entries.length,0);
  const retry=await planAssessment(owner,target,{action:'retry'});
  assert.deepEqual(retry.entries.map(e=>e.input.mode),['individual','class']);
  await runFeedback(owner,request(retry),{...runner,generate:async input=>input.mode==='class'?{text:'全班點評'}:success});
  assert.equal((await planAssessment(owner,target)).entries.length,0);
  await changePhase(owner,target.room,'ended');
});

test('each editor setting only requests its own output, including grading alone',async()=>{
  const settings=[{classFeedback:true},{individualFeedback:true},{scoring:true,directScore:true}];
  for (const [i,ai] of settings.entries()) {
    const {target,path,request,runner}=await feedbackRoom('a'+(i+5),'b'+(i+5),true,true,1,ai);
    const plan=await planAssessment(owner,target);
    assert.equal(plan.entries.length,ai.classFeedback?1:2);
    await runFeedback(owner,{...request(plan),publish:true},{...runner,generate:async input=>{
      assert.equal(input.mode,ai.classFeedback?'class':'individual');
      assert.equal(!!input.maximum,!!ai.scoring);
      assert.equal(input.comment,!ai.scoring);
      return ai.scoring?{evaluation:{score:0,basis:'評分依據',needsReview:false}}:{text:'回饋'};
    }});
    assert.equal((await get(ref(owner,path+'/teacherGrades'))).exists(),!!ai.scoring);
    assert.equal((await get(ref(owner,path+'/publishedFeedback'))).exists(),!ai.scoring);
    const personal=await get(ref(visitor,feedbackAddress(target,'individual','visitor',true)));
    assert.equal(personal.child('text').val(),ai.individualFeedback?'回饋':null);
    assert.equal((await planAssessment(owner,target)).entries.length,0);
    await changePhase(owner,target.room,'ended');
  }
});

test('interrupted joint requests are not retried by the primary action, and explicit retry has one recipient',async()=>{
  const {target,request,runner}=await feedbackRoom('a2','b2',true,true,1,{individualFeedback:true,scoring:true,directScore:true});
  const plan=await planAssessment(owner,target);
  await assert.rejects(runFeedback(owner,{...request(plan),publish:true},{...runner,generate:async()=>{throw new Error('interrupted');}}),/interrupted/);
  const resume=await planAssessment(owner,target);
  const retry=await planAssessment(owner,target,{action:'retry'});
  assert.equal(resume.unknown,1);
  assert.equal(resume.entries.length,1);
  assert.equal(retry.entries.length,1);
  assert.notEqual(retry.entries[0].key,resume.entries[0].key);
  assert.equal(retry.entries[0].input.direct,true);
  const generate=async()=>({text:'回饋',evaluation:{score:3,basis:'依據',needsReview:false}});
  await runFeedback(owner,request(resume),{...runner,generate});
  await runFeedback(owner,request(retry),{...runner,generate});
  assert.equal((await planAssessment(owner,target)).entries.length,0);
  assert.equal((await planAssessment(owner,target,{action:'retry'})).entries.length,0);
  await changePhase(owner,target.room,'ended');
});


test('runtime feedback choices work without preset flags, are private and preserve originals and earlier results',async()=>{
  const {path,target,other,runner,request}=await feedbackRoom('9b','9c',false,false,1,{});
  const {room,round,question,closedAt}=target;
  const original=(await get(ref(owner,path+'/drafts/'+question))).val();
  const choices={classFeedback:true,individualFeedback:true,instructions:'著重可行性'};
  const plan=await planAssessment(owner,target,{action:'resume',choices});
  assert.deepEqual(plan.entries.map(e=>e.input.mode),['individual','individual','class']);
  const calls=[];
  await runFeedback(owner,{...request(plan),publish:true},{...runner,generate:async input=>{
    calls.push(input.mode);
    assert.match(JSON.stringify(input),/著重可行性/);
    assert.equal(input.maximum,undefined);
    return {text:input.mode==='class'?'全班說明':'個人評語'};
  }});
  assert.deepEqual(calls,['individual','individual','class']);
  const settings=path+'/aiTasks/'+round+'/'+question+'/assessment/settings';
  const config=(await get(ref(owner,settings))).val();
  assert.equal(config.instructions,choices.instructions);
  assert.equal(config.model,'demo');
  assert.equal(config.closedAt,closedAt);
  await assertFails(get(ref(visitor,settings)));
  await assertFails(set(ref(visitor,settings),config));
  await assertFails(set(ref(owner,settings),config));
  assert.deepEqual((await get(ref(owner,path+'/drafts/'+question))).val(),original);
  assert.equal((await planAssessment(owner,target,{action:'resume',choices})).entries.length,0);
  assert.equal((await get(ref(visitor,feedbackAddress(target,'individual','visitor',true)))).child('text').val(),'個人評語');
  await assertFails(get(ref(other,feedbackAddress(target,'individual','visitor',true))));
  const replies=(await get(ref(owner,path+'/replies/'+round))).val();
  const values=[replies.visitor.value,replies['other-review'].value];
  const display=path+'/answerShowcase';
  await showAnswers(owner,room,round,closedAt,question,plan.question,{values,phones:false,comments:{0:'個人評語'},scores:{1:0}});
  await assertFails(get(ref(visitor,display+'/scores')));
  await assertFails(set(ref(owner,display+'/scores/1'),6));
  await assertFails(set(ref(owner,display+'/scores/2'),2));
  await assertFails(set(ref(owner,display+'/scores/visitor'),2));
  await changeShowcase(owner,room,(await get(ref(owner,display+'/id'))).val(),'phones');
  assert.equal((await get(ref(visitor,display+'/scores/1'))).val(),0);
  assert.equal((await get(ref(visitor,display+'/scores/0'))).exists(),false);
  await showAnswers(owner,room,round,closedAt,question,plan.question,{values,phones:true});
  assert.equal((await get(ref(visitor,display+'/scores'))).exists(),false);
  await changePhase(owner,room,'ended');
});

test('a teacher can collect submitted questions individually or as a set without saving identities or creating duplicate questions',async()=>{
  const single=proposalQuestion(['single','第一個提問','2','解釋','甲','乙']);
  const multi=proposalQuestion(['multi','第二個提問','1,3','','甲','乙','丙']);
  const name='課堂提問收錄測試';
  await assert.rejects(collectQuestions(visitor,[single],{name}));
  assert.equal((await collectQuestions(owner,[single],{name})).added,1);
  const category=(await bankCategories(owner)).find(c=>c.name===name);
  const group={name:'學員自訂題組測試'};
  const result=await collectQuestions(owner,[multi,single,multi],{id:category.id},group);
  assert.deepEqual(result,{added:1,count:2,groups:1});
  const bank=(await get(ref(owner,bankPath))).val();
  const [id,setValue]=Object.entries(bank.sets).find(([,g])=>g.name===group.name);
  const copies=setValue.questionIds.map(key=>bank.questions[key]);
  assert.deepEqual(copies.map(q=>q.prompt),[multi.prompt,single.prompt]);
  assert.equal(copies[1].correct,'b');
  assert.deepEqual(copies[1].notes,{explanation:'解釋'});
  await assertFails(set(ref(owner,bankPath+'/sets/'+id+'/questionIds/2'),'fe'.repeat(16)));
  await collectQuestions(owner,[proposalQuestion(['essay','申論題','參考',''])],{id:category.id},{id});
  assert.equal((await get(ref(owner,bankPath+'/sets/'+id+'/questionIds'))).val().length,3);
  await assertFails(get(ref(student,bankPath+'/sets/'+id)));
});

test('adding feedback after a grading-only run retains the original grades and request isolation',async()=>{
  const {path,target,request,runner}=await feedbackRoom('9d','9e',true,false,1,{directScore:true,scoring:true});
  const choices={classFeedback:false,individualFeedback:false,instructions:''};
  const grading=await planAssessment(owner,target,{choices,action:'resume'});
  await runFeedback(owner,{...request(grading),publish:true},{...runner,generate:async input=>{
    assert.equal(input.comment,false);
    return {evaluation:{score:input.responses.includes('甲')?0:4,basis:'評分依據',needsReview:false}};
  }});
  const grades=ref(owner,path+'/teacherGrades');
  const before=(await get(grades)).val();
  const comments=await planAssessment(owner,target,{action:'resume',choices:{...choices,individualFeedback:true,classFeedback:true}});
  assert.equal(comments.entries.length,3);
  await runFeedback(owner,{...request(comments),publish:true},{...runner,generate:async input=>{
    assert.equal(input.maximum,undefined);
    if(input.mode==='individual') assert.notEqual(input.responses.includes('甲'),input.responses.includes('乙'));
    return {text:'只補評語'};
  }});
  assert.deepEqual((await get(grades)).val(),before);
  assert.equal((await get(ref(visitor,feedbackAddress(target,'individual','visitor',true)))).child('text').val(),'只補評語');
  await changePhase(owner,target.room,'ended');
});

test('moving and deleting a bank question preserves room copies and the order of other set entries', async () => {
  const item = {id:'d9b1'.repeat(8), token:'e9b1'.repeat(8), title:'Bank edits', mode:'visitor'};
  const categoryId = await saveCategory(owner,'Original'), destination = await saveCategory(owner,'Destination');
  const ids = ['a901','b901','c901'].map(id => id.repeat(8));
  const read = async () => (await get(ref(owner,bankPath))).val();
  for (const id of ids) await saveBankQuestion(owner,{categoryId,kind:'poll',prompt:id,seconds:0,options:{a:'One',b:'Two'},allowNewOptions:true},id);
  const setId = await saveQuestionSet(owner,{name:'Multiple',questionIds:ids});
  const onlyId = await saveQuestionSet(owner,{name:'One',questionIds:[ids[1]]});
  await createRoom(owner,{...item,identity:item,questionSetId:setId});
  const before = await read();
  await assertFails(moveBankQuestion(visitor,ids[1],destination));
  await assertFails(remove(ref(visitor, bankPath+'/questions/'+ids[1])));
  await moveBankQuestion(owner,ids[1],destination);
  const moved = await read();
  assert.deepEqual(moved.questions[ids[1]],{...before.questions[ids[1]],categoryId:destination});
  assert.deepEqual(moved.sets[setId].questionIds,ids);
  await assert.rejects(deleteBankQuestion(owner,ids[1],before), /已變更/);
  await deleteBankQuestion(owner,ids[1],moved);
  const after = await read();
  assert.deepEqual(after.sets[setId].questionIds,[ids[0],ids[2]]);
  assert.equal(after.sets[onlyId],undefined);
  assert.equal(after.questions[ids[1]],undefined);
  assert.equal((await get(ref(owner,roomPath(item)+'/drafts'))).size,3);
});

test('only members may append shared options to enabled open questions, also within a form', async () => {
  const item = {id:'d9b2'.repeat(8), token:'e9b2'.repeat(8), title:'Shared choices', mode:'visitor'};
  const path = roomPath(item);
  const ids = ['a902','b902','c902','d902','e902'].map(id => id.repeat(8));
  const [single,multi,disabled,first,second]=ids;
  const poll = {kind:'poll',prompt:'Choose',seconds:0,options:{a:'One',b:'Two'},allowNewOptions:true};
  const many = {kind:'multi',prompt:'Choose several',seconds:0,spec:{version:1,items:['One','Two']},allowNewOptions:true};
  await open(owner,item);
  await join(visitor,item,'visitor');
  for (const [order,question] of [poll,many,{...poll,allowNewOptions:false},poll,many].entries()) {
    await saveRoomDraft(owner,item.id,{order,question},ids[order]);
  }
  await update(ref(owner,path+'/state'),{phase:'active',startedAt:serverTimestamp()});
  const txt = path+'/published/'+single+'/question/options/';
  const read = async key => (await get(ref(visitor,path+'/published/'+key))).val();
  await publishActivity(owner,item.id,single);
  await assertFails(set(ref(student,txt+'c'),'Outsider'));
  await assertFails(set(ref(visitor,txt+'d'),'Skipped'));
  await assertFails(set(ref(visitor,txt+'c'),'One'));
  await assertFails(set(ref(visitor,txt+'c'),'   '));
  await assertFails(set(ref(visitor,txt+'c'),'a'.repeat(181)));
  assert.equal(await addSharedOption(visitor,item.id,single,single,' Three '),'c');
  assert.equal(await addSharedOption(visitor,item.id,single,single,'Three'),'c');
  await assertFails(set(ref(visitor,txt+'c'),'Changed'));
  await assertFails(remove(ref(visitor,txt+'a')));
  const peer = env.authenticatedContext('secondVoter', provider('anonymous')).database();
  await join(peer,item,'secondVoter');
  const keys = await Promise.all([addSharedOption(visitor,item.id,single,single,'Four'), addSharedOption(peer,item.id,single,single,'Five')]);
  assert.deepEqual(keys.sort(),['d','e']);
  const published = await read(single);
  assert.equal(published.question.options.c,'Three');
  assert.deepEqual([published.question.options.d,published.question.options.e].sort(),['Five','Four']);
  assert.equal((await get(ref(owner,path+'/drafts/'+single+'/question/options/c'))).exists(),false);
  await submitActivityResponse(visitor,item.id,single,'visitor','c',published,null);
  await closeActivity(owner,item.id,single);
  await assertFails(set(ref(visitor,txt+'f'),'Too late'));
  await publishActivityResult(owner,item.id,single,false);
  assert.equal((await read(single)).result.counts.c,1);
  await publishActivity(owner,item.id,multi);
  assert.equal(await addSharedOption(visitor,item.id,multi,multi,'Three'),'3');
  await submitActivityResponse(visitor,item.id,multi,'visitor','["1,2,3"]',await read(multi),null);
  await closeActivity(owner,item.id,multi);
  await publishActivityResult(owner,item.id,multi,false);
  assert.match((await read(multi)).result.summary,/Three/);
  await publishActivity(owner,item.id,disabled);
  await assertFails(set(ref(visitor,path+'/published/'+disabled+'/question/options/c'),'Disabled'));
  await closeActivity(owner,item.id,disabled);
  await publishActivityForm(owner,item.id,[first,second],'Multiple questions',0);
  const form = (await get(ref(owner,path+'/currentActivityId'))).val();
  await addSharedOption(visitor,item.id,form,first,'Form choice');
  await addSharedOption(visitor,item.id,form,second,'Other choice');
  const current = await read(form);
  assert.equal(current.form.questions[first].question.options.c,'Form choice');
  assert.equal(current.form.questions[second].question.spec.items[2],'Other choice');
  await submitActivityResponse(visitor,item.id,form,'visitor',{[first]:'c',[second]:'["3"]'},current,null);
});
