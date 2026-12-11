import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deleteApp} from 'firebase/app';
import {loadSettings, loadWorkspaceTab, makeRoomKey, parseFirebase, readRoomKey, saveWorkspaceTab} from '../src/app/config';
import {DriveSession} from '../src/app/drive';
import {connectProject} from '../src/app/firebase';
import {displayRoomMembers} from '../src/app/rooms';

const firebase = {
  apiKey: 'example_api_key',
  projectId: 'demo-classpulse',
  databaseURL: 'https://demo-classpulse.firebaseio.com',
  authDomain: 'demo-classpulse.firebaseapp.com',
  appId: '1:123:web:abcd'
};
const invite = '1'.repeat(32);
const client = '123-example.apps.googleusercontent.com';

test('reads both Firebase Console snippets and JSON, retaining only public connection fields', () => {
  const snippet = "const firebaseConfig = { apiKey: 'example_api_key', projectId: 'demo-classpulse', databaseURL: 'https://demo-classpulse.firebaseio.com/', authDomain: 'demo-classpulse.firebaseapp.com', appId: '1:123:web:abcd', storageBucket: 'unused' };";
  assert.deepEqual(parseFirebase(snippet), firebase);
  assert.deepEqual(parseFirebase(JSON.stringify({...firebase, clientSecret: 'excluded'})), firebase);
  assert.throws(() => parseFirebase(JSON.stringify({...firebase, databaseURL: 'https://firebaseio.com.example.org/'})));
  assert.throws(() => parseFirebase(JSON.stringify({...firebase, databaseURL: 'classpulse'})), /Firebase Console.*HTTPS/);
});

test('existing teacher profiles retain their Firebase settings after the login is unified', context => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {getItem: () => JSON.stringify({clientId: client, firebase})}
  });
  context.after(() => {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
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

test('a room key round trips without teacher OAuth credentials and rejects unsafe config', () => {
  const key = makeRoomKey({...firebase, clientId: client} as typeof firebase, invite);
  assert.match(key, /^TCP1\.[A-Za-z0-9_-]+$/);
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
