import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deleteApp} from 'firebase/app';
import {cleanQuestion, copySetDrafts, publicQuestion, ratingOptions, type QuestionBank} from '../src/app/activity-content';
import {loadSettings, loadWorkspaceTab, makeRoomKey, parseFirebase, readRoomKey, saveSettings, saveWorkspaceTab} from '../src/app/config';
import {DriveSession} from '../src/app/drive';
import {connectProject} from '../src/app/firebase';
import {displayRoomMembers} from '../src/app/rooms';
import {activityTables} from '../src/app/sheets-archive';

const firebase = {
  apiKey: 'example_api_key',
  projectId: 'demo-classpulse',
  databaseURL: 'https://demo-classpulse.firebaseio.com',
  authDomain: 'demo-classpulse.firebaseapp.com',
  appId: '1:123:web:abcd'
};
const invite = '1'.repeat(32);

test('reads both Firebase Console snippets and JSON, retaining only public connection fields', () => {
  const snippet = "const firebaseConfig = { apiKey: 'example_api_key', projectId: 'demo-classpulse', databaseURL: 'https://demo-classpulse.firebaseio.com/', authDomain: 'demo-classpulse.firebaseapp.com', appId: '1:123:web:abcd', storageBucket: 'unused' };";
  assert.deepEqual(parseFirebase(snippet), firebase);
  assert.deepEqual(parseFirebase("import { initializeApp } from 'firebase/app';\n" + snippet), firebase);
  assert.deepEqual(parseFirebase(JSON.stringify({...firebase, clientSecret: 'excluded'})), firebase);
  assert.throws(() => parseFirebase(JSON.stringify({...firebase, databaseURL: 'https://firebaseio.com.example.org/'})));
  assert.throws(() => parseFirebase(JSON.stringify({...firebase, databaseURL: 'classpulse'})), /Firebase Console.*HTTPS/);
});

test('the workspace stores and reloads the pasted Firebase settings', context => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {getItem: (key: string) => data.get(key), setItem: (key: string, value: string) => data.set(key, value)}
  });
  context.after(() => {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  assert.equal(loadSettings(), null);
  assert.equal(saveSettings({firebase}), true);
  assert.deepEqual(loadSettings(), {firebase});
});

test('room selection and unconfirmed creation survive reload in the same teacher workspace', context => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {getItem: (key: string) => data.get(key), setItem: (key: string, value: string) => data.set(key, value)}
  });
  context.after(() => {
    if (before) Object.defineProperty(globalThis, 'sessionStorage', before);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  });
  const pendingRoom = {identity: {id: 'a'.repeat(32), token: invite}, title: 'Lab', mode: 'visitor' as const};
  const roomId = 'b'.repeat(32);
  saveWorkspaceTab('project-one/teacher-one', {roomId, pendingRoom});
  assert.deepEqual(loadWorkspaceTab('project-one/teacher-one'), {roomId, pendingRoom});
  assert.deepEqual(loadWorkspaceTab('project-one/teacher-two'), {});
  assert.deepEqual(loadWorkspaceTab('project-two/teacher-one'), {});
  saveWorkspaceTab('project-one/teacher-one', {roomId: pendingRoom.identity.id});
  assert.deepEqual(loadWorkspaceTab('project-one/teacher-one'), {roomId: pendingRoom.identity.id});
});

test('a room key contains only public Firebase settings and rejects unsafe config', () => {
  const configWithExtraFields = {...firebase, accessToken: 'excluded'};
  const key = makeRoomKey(configWithExtraFields, invite);
  assert.match(key, /^TCP1\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(JSON.parse(Buffer.from(key.slice(5), 'base64url').toString()), {firebase, invite});
  assert.deepEqual(readRoomKey(' ' + key + '\n'), {firebase, invite});
  assert.throws(() => readRoomKey('TCP1.' + 'a'.repeat(2500)));
  const payload = {firebase: {...firebase, authDomain: 'unrelated.firebaseapp.com'}, invite};
  assert.throws(() => readRoomKey('TCP1.' + Buffer.from(JSON.stringify(payload)).toString('base64url')));
});

test('duplicate room names get distinct stable codes, including when the short suffix collides', () => {
  const first = {label: '第一組 Ａ', joinedAt: 10};
  const second = {label: '第一組 a', joinedAt: 20};
  const other = {label: '第二組', joinedAt: 30};
  assert.deepEqual(displayRoomMembers({'11abcdef': first, '22abcdef': second, other}), [
    {...first, uid: '11abcdef', displayCode: '1abcdef'},
    {...second, uid: '22abcdef', displayCode: '2abcdef'},
    {...other, uid: 'other'}
  ]);
  assert.equal(displayRoomMembers({'22abcdef': second, '11abcdef': first})[0].displayCode, '2abcdef');
});

test('Firebase popup relay can find each named app when its configuration contains colons', async () => {
  const teacher = connectProject(firebase, 'teacher');
  const student = connectProject(firebase, 'student-google');
  try {
    assert.equal(connectProject({...firebase}, 'teacher').auth.app, teacher.auth.app);
    assert.notEqual(student.auth.app.name, teacher.auth.app.name);
    for (const app of [teacher.auth.app, student.auth.app]) {
      const relayKey = firebase.apiKey + ':' + app.name;
      assert.deepEqual(relayKey.split(':'), [firebase.apiKey, app.name]);
    }
  } finally {
    await Promise.all([deleteApp(teacher.auth.app), deleteApp(student.auth.app)]);
  }
});

test('Drive rejects a grant for an account other than the signed-in teacher', async context => {
  context.mock.method(globalThis, 'fetch', async () => Response.json({user: {emailAddress: 'other@example.com'}}));
  const drive = new DriveSession();
  await assert.rejects(drive.connect('unit-test-token', 'teacher@example.com'), /不符/);
  assert.equal(drive.account, undefined);
});

test('Drive drops an expired browser token and does not restore a grant after logout', async context => {
  const email = 'teacher@example.com';
  let resolveProfile!: (response: Response) => void;
  const profile = new Promise<Response>(resolve => { resolveProfile = resolve; });
  context.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/about?')) return Response.json({user: {emailAddress: email}});
    return new Response(null, {status: 401});
  });
  const drive = new DriveSession();
  await drive.connect('unit-test-token', email);
  await assert.rejects(drive.generateId(), /已失效/);
  assert.equal(drive.account, undefined);
  context.mock.method(globalThis, 'fetch', () => profile);
  const pending = drive.connect('next-unit-test-token', email);
  drive.clear();
  resolveProfile(Response.json({user: {emailAddress: email}}));
  assert.equal(await pending, undefined);
  assert.equal(drive.account, undefined);
});

test('Sheets folder creation reuses the reserved folder after a lost response', async context => {
  const email = 'teacher@example.com';
  const mimeType = 'application/vnd.google-apps.folder';
  const appProperties = {classPulseProject: firebase.projectId, classPulseFolder: 'course1'};
  const stored = {id: 'folder-1', mimeType, appProperties, parents: ['root-1']};
  let creates = 0;
  context.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer unit-test-token');
    if (url.includes('/about?')) return Response.json({user: {emailAddress: email}});
    if (url.includes('/generateIds?')) return Response.json({ids: [stored.id]});
    if (options?.method === 'POST') {
      creates++;
      assert.match(url, /\/files\?fields=/);
      assert.deepEqual(JSON.parse(String(options.body)), {...stored, name: '資料科學'});
      return new Response(null, {status: 409});
    }
    assert.match(url, /\/files\/folder-1\?/);
    return creates ? Response.json(stored) : new Response(null, {status: 404});
  });
  const drive = new DriveSession();
  assert.equal(await drive.connect('unit-test-token', email), email);
  const id = await drive.generateId();
  await drive.ensureFolder(id, '資料科學', firebase.projectId, 'course1', 'root-1');
  await drive.ensureFolder(id, '資料科學', firebase.projectId, 'course1', 'root-1');
  assert.equal(creates, 1);
});

test('Sheets creation uses the course folder and writes literal values in one recoverable batch', async context => {
  const email = 'teacher@example.com';
  const projectId = firebase.projectId;
  const roomId = 'a'.repeat(32);
  let created = false;
  let saved = false;
  let batches = 0;
  context.mock.method(globalThis, 'fetch', async (requestUrl: string, options?: RequestInit) => {
    const url = new URL(requestUrl);
    if (url.pathname.endsWith('/about')) return Response.json({user: {emailAddress: email}});
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer unit-test-token');
    if (url.pathname.endsWith('/files') && options?.method === 'POST') {
      assert.equal(created, false);
      assert.deepEqual(JSON.parse(String(options.body)), {
        name: '第一週 · aaaaaaaa',
        mimeType: 'application/vnd.google-apps.spreadsheet',
        parents: ['course-folder'],
        appProperties: {classPulseRoom: roomId, classPulseProject: projectId}
      });
      created = true;
      return Response.json({id: 'native-sheet'});
    }
    if (url.pathname.endsWith('/files')) {
      assert.match(url.searchParams.get('q') ?? '', /classPulseProject.*demo-classpulse.*classPulseRoom.*aaaa/);
      return Response.json({files: created ? [{id: 'native-sheet'}] : []});
    }
    if (url.pathname.endsWith(':batchUpdate')) {
      batches++;
      const {requests} = JSON.parse(String(options?.body));
      assert.equal(requests[0].updateSheetProperties.properties.title, '場次');
      assert.equal(requests[1].addSheet.properties.title, '參與紀錄');
      assert.deepEqual(requests[3].updateCells.rows[1].values[0].userEnteredValue, {stringValue: '=暱稱'});
      assert.equal(requests.at(-1).createDeveloperMetadata.developerMetadata.metadataValue, roomId);
      saved = true;
      return Response.json({spreadsheetId: 'native-sheet'});
    }
    assert.equal(url.hostname, 'sheets.googleapis.com');
    return Response.json({
      sheets: [{properties: {sheetId: 0, title: 'Sheet1'}}],
      developerMetadata: saved ? [{metadataKey: 'classPulseRoom', metadataValue: roomId}] : []
    });
  });
  const drive = new DriveSession();
  await drive.connect('unit-test-token', email);
  assert.equal(await drive.findRoomSheet(projectId, roomId), undefined);
  const id = await drive.createRoomSheet('course-folder', projectId, roomId, '第一週');
  assert.equal(await drive.findRoomSheet(projectId, roomId), id);
  await drive.writeRoomSheet(id, roomId, [['欄位', '內容']], [['顯示名稱'], ['=暱稱']]);
  await drive.writeRoomSheet(id, roomId, [['欄位', '內容']], [['顯示名稱'], ['=暱稱']]);
  assert.equal(batches, 1);
});

test('phase two topic set copies current questions in order and never publishes grading fields', () => {
  const quiz = {kind: 'quiz' as const, prompt: 'Quiz', correct: 'b', points: 7, seconds: 45, options: {a: 'A', b: 'B'}};
  const bank: QuestionBank = {
    questions: {
      one: {...quiz, categoryId: 'first'},
      two: {categoryId: 'second', kind: 'poll', prompt: 'Poll', seconds: 0, options: {a: 'Yes', b: 'No'}}
    },
    sets: {lesson: {name: 'Lesson', questionIds: ['two', 'one']}}
  };
  const first = copySetDrafts(bank, 'lesson');
  assert.equal(first.two.order, 0);
  assert.equal(first.one.order, 1);
  assert.deepEqual(first.one.question, quiz);
  first.one.question.options!['a'] = 'Room-only edit';
  bank.questions!['one'].prompt = 'Updated in bank';
  const second = copySetDrafts(bank, 'lesson');
  assert.equal(first.one.question.prompt, 'Quiz');
  assert.equal(second.one.question.options?.['a'], 'A');
  assert.equal(second.one.question.prompt, 'Updated in bank');
  const published = publicQuestion(second.one.question);
  assert.equal('correct' in published || 'points' in published, false);
  assert.deepEqual(Object.keys(published.options ?? {}), ['a', 'b']);
});

test('phase two Sheet includes published activities and scores as literal cells', async t => {
  const quiz = {kind: 'quiz' as const, prompt: '=quiz text', correct: 'b', points: 7, seconds: 30, options: {a: 'A', b: 'B'}};
  const member = {uid: 'participant', label: 'Guest', email: 'participant@example.com', displayCode: 'abc123', joinedAt: 3};
  const tables = activityTables({
    room: {title: 'Demo', mode: 'google', createdAt: 1},
    state: {phase: 'ended', startedAt: 2, endedAt: 10},
    members: [member],
    participants: [member],
    drafts: {quiz: {order: 0, question: quiz}},
    published: {quiz: {question: publicQuestion(quiz), openedAt: 4}},
    replies: {quiz: {participant: {value: 'b', receivedAt: 5}}}
  });
  assert.equal(tables[0].rows[1][2], '=quiz text');
  assert.deepEqual(tables[1].rows[1].slice(1, 5), ['Guest', 'abc123', 'B', 7]);
  assert.equal(tables[1].rows[1].at(-1), 'participant@example.com');

  let batch: Array<Record<string, any>> = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/about?')) return Response.json({user: {emailAddress: 'host@example.com'}});
    if (url.endsWith(':batchUpdate')) {
      batch = JSON.parse(String(init?.body)).requests;
      return Response.json({});
    }
    return Response.json({sheets: [{properties: {sheetId: 0, title: 'Sheet1'}}]});
  });
  const drive = new DriveSession();
  await drive.connect('mock-token', 'host@example.com');
  await drive.writeRoomSheet('test-file', 'test-room', [['場次']], [['參與者']], tables);
  assert.deepEqual(batch.filter(request => request['addSheet']).map(request => request['addSheet'].properties.title), [
    '參與紀錄', '活動題目', '活動回覆'
  ]);
  const agenda = batch.find(request => request['updateCells']?.start.sheetId === 2);
  assert.deepEqual(agenda?.['updateCells'].rows[1].values[2].userEnteredValue, {stringValue: '=quiz text'});
});

test('rating questions default to five points and archive ratings as numbers', () => {
  const shortScale = cleanQuestion({kind: 'rating', prompt: ' Rate the session ', seconds: 0});
  assert.deepEqual(Object.values(shortScale.options ?? {}), ['1', '2', '3', '4', '5']);
  assert.equal(shortScale.ratingDisplay, 'numbers');
  const question = cleanQuestion({...shortScale, options: ratingOptions(10), ratingDisplay: 'stars'});
  const tables = activityTables({
    room: {title: 'Feedback', mode: 'visitor', createdAt: 1},
    state: {phase: 'ended', endedAt: 10},
    members: [], participants: [],
    drafts: {rating: {order: 0, question}},
    published: {rating: {question: publicQuestion(question), openedAt: 4}},
    replies: {rating: {participant: {value: 'r10', receivedAt: 5}}}
  });
  assert.deepEqual(tables[0].rows[1].slice(1, 6), ['評分', 'Rate the session', '1–10 星', '', '']);
  assert.deepEqual(tables[1].rows[1].slice(3, 5), [10, '']);
});

test('form-round archive counts skipped answers and retains each supplemented response time', () => {
  const poll = {kind: 'poll' as const, prompt: 'Vote', seconds: 0, options: {a: 'A', b: 'B'}};
  const quiz = {kind: 'quiz' as const, prompt: 'Quiz', seconds: 20, options: {a: 'X', b: 'Y'}, correct: 'b', points: 7};
  const member = {uid: 'attendee', label: 'Participant', joinedAt: 1};
  const late = {uid: 'late', label: 'Late participant', joinedAt: 2};
  const tables = activityTables({
    room: {title: 'Class', mode: 'visitor', createdAt: 1},
    state: {phase: 'ended', startedAt: 2, endedAt: 11_000},
    members: [member, late],
    participants: [member, late],
    drafts: {p: {order: 0, question: poll}, q: {order: 1, question: quiz}},
    published: {form: {openedAt: 3_000, resumedAt: 6_000, closedAt: 10_000, form: {title: 'Together', seconds: 60, questions: {
      p: {order: 0, question: publicQuestion(poll)}, q: {order: 1, question: publicQuestion(quiz)}
    }}}},
    replies: {form: {
      attendee: {receivedAt: 4_000, answers: {p: {value: 'a', receivedAt: 4_000}, q: {value: 'b', receivedAt: 7_000}}},
      late: {receivedAt: 8_000, answers: {p: {value: 'b', receivedAt: 8_000}}}
    }}
  });
  assert.deepEqual(tables[0].rows.slice(1).map(row => [row[2], row[6], row[9], row[10]]), [
    ['Vote', 60, 2, 'Together'], ['Quiz', 60, 1, 'Together']
  ]);
  assert.deepEqual(tables[1].rows.at(-1)?.slice(0, 5), [2, 'Participant', '', 'Y', 7]);
  assert.equal(tables[1].rows.at(-1)?.at(-1), '');
  assert.notEqual(tables[1].rows[1][5], tables[1].rows[3][5]);
});

test('reopened room updates existing Sheets tabs and an interrupted acknowledgement is safe to retry', async t => {
  const roomId = 'reopened-room';
  const fileId = 'original_sheet';
  const marker = {metadataKey: 'classPulseRoom', metadataValue: roomId};
  const revisionKey = 'classPulseArchiveEndedAt';
  let archivedEnd: string | undefined;
  let attempts = 0;
  let leaseChecks = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/about')) return Response.json({user: {emailAddress: 'host@example.com'}});
    if (url.pathname.endsWith(':batchUpdate')) {
      assert.equal(url.pathname, '/v4/spreadsheets/' + fileId + ':batchUpdate');
      attempts++;
      const requests: Array<Record<string, any>> = JSON.parse(String(init?.body)).requests;
      assert.equal(requests.filter(request => request['addSheet']).length, 0);
      assert.equal(requests.some(request => request['updateCells']?.start.sheetId === 9), false);
      const replies = requests.find(request => request['updateCells']?.start.sheetId === 5);
      assert.equal(replies?.['updateCells'].fields, 'userEnteredValue');
      const replySheet = requests.find(request => request['updateSheetProperties']?.properties.sheetId === 5);
      assert.equal(replySheet?.['updateSheetProperties'].properties.gridProperties.frozenRowCount, 2);
      assert.deepEqual(replies?.['updateCells'].rows[2].values[0].userEnteredValue, {stringValue:'續場回覆'});
      const stamp = requests.at(-1);
      if (attempts === 1) {
        assert.equal(stamp?.['createDeveloperMetadata'].developerMetadata.metadataKey, revisionKey);
        archivedEnd = stamp?.['createDeveloperMetadata'].developerMetadata.metadataValue;
        throw new Error('Connection lost after Google applied the batch');
      }
      assert.deepEqual(stamp?.['updateDeveloperMetadata'].dataFilters, [{developerMetadataLookup: {metadataKey: revisionKey, visibility: 'DOCUMENT'}}]);
      archivedEnd = stamp?.['updateDeveloperMetadata'].developerMetadata.metadataValue;
      return Response.json({});
    }
    assert.equal(url.pathname, '/v4/spreadsheets/' + fileId);
    return Response.json({
      sheets: [
        {properties: {sheetId: 9, title: '手動筆記'}}, {properties: {sheetId: 0, title: '場次'}},
        {properties: {sheetId: 3, title: '參與紀錄'}}, {properties: {sheetId: 5, title: '活動回覆', gridProperties: {frozenRowCount: 2}}}
      ],
      developerMetadata: archivedEnd ? [marker, {metadataKey: revisionKey, metadataValue: archivedEnd}] : [marker]
    });
  });

  const drive = new DriveSession();
  await drive.connect('mock-token', 'host@example.com');
  const write = (endedAt: number) => drive.writeRoomSheet(
    fileId, roomId, [['欄位', '內容']], [['顯示名稱']],
    [{title: '活動回覆', rows: [['回覆'], ['原有回覆'], ['續場回覆']]}],
    {endedAt, verifyLease: async () => { leaseChecks++; }}
  );
  await assert.rejects(write(20), /無法連線/);
  await write(20);
  await write(30);
  await write(20);
  assert.equal(attempts, 2);
  assert.equal(leaseChecks, 2);
  assert.equal(archivedEnd, '30');
});
