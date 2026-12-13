import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {DriveSession} from '../src/app/drive';
import {cleanQuestion, publicQuestion} from '../src/app/activity-content';
import {imageLink, imageSources, isQuestionImage, maxImageBytes, normalizeImageLink, validateImageFile} from '../src/app/question-image';
import {boardHeight, boardWidth, drawingRect, inkBounds} from '../src/app/drawing-layer';
import {answerProblem} from '../src/app/question-formats';
import {specimens} from './formats';

const png = new Uint8Array([137,80,78,71,13,10,26,10]);
const image = (size = 256) => new Blob([png, new Uint8Array(size - png.length)], {type: 'image/png'});
const email = 'example@alias.edu.tw';
const org = 'campus.edu.tw';
const inline = JSON.parse(specimens.find(s => s.question.kind === 'drawing')!.value)[0];
const url = 'https://drive.google.com/file/d/thumb_123/view';

test('only canonical Drive URLs persist on stems, choices and picture questions', () => {
  const key = '?resourcekey=0-abc_Z';
  assert.equal(normalizeImageLink(url + '?usp=sharing&resourcekey=0-abc_Z'), url + key);
  assert.equal(normalizeImageLink('https://drive.google.com/open?id=thumb_123&usp=share_link'),url);
  assert.equal(normalizeImageLink(url.replace('/file/d/', '/file/u/1/d/')),url);
  assert.ok(imageSources(url + key).every(s => s.includes('resourcekey=0-abc_Z')));
  const q = {kind:'poll' as const, prompt:'Image', seconds:0, options: {a:'A',b:'B'}, image:url, optionImages:{a:url + key}};
  assert.deepEqual(publicQuestion(cleanQuestion(q)),q);
  const pic = specimens.find(s => s.question.kind === 'picture')!.question;
  for (const invalid of [inline,'blob:abc',url.replace('.com/', '.com.evil/'),url.replace('https:', 'http:'),
    url.replace('drive.', 'attacker@drive.'),'https://drive.google.com/drive/folders/1234','javascript:alert(0)']) {
    assert.ok(!isQuestionImage(invalid));
    assert.throws(() => normalizeImageLink(invalid));
    assert.throws(() => cleanQuestion({...q,image:invalid}));
    assert.throws(() => cleanQuestion({...q,optionImages:{a:invalid}}));
    assert.throws(() => publicQuestion({...q,image:invalid}));
    assert.throws(() => cleanQuestion({...pic,spec:{...pic.spec!,media:[url,invalid,url]}}));
  }
  assert.deepEqual(imageSources(inline),[inline]);
  assert.ok(!isQuestionImage(url + '?access_token=secret'));
  assert.ok(!isQuestionImage(url + '?resourcekey=' + 'x'.repeat(257)));
});

test('image upload validates bytes, declared type and the inclusive 50 MB boundary', async () => {
  assert.equal(maxImageBytes, 50 * 1024 * 1024);
  const limit = image(maxImageBytes);
  await validateImageFile(limit);
  await assert.rejects(validateImageFile(new Blob([limit, 'x'], {type:'image/png'})),/50 MB/);
  await assert.rejects(validateImageFile(new Blob(['<svg/>'], {type:'image/png'})));
  await assert.rejects(validateImageFile(new Blob([png], {type:'image/jpeg'})));
  await assert.rejects(validateImageFile(new Blob([], {type:'image/png'})));
});

test('transparent edges are cropped without losing edge pixels, original placement or legacy boards', () => {
  const pixels = new Uint8ClampedArray(4*5*6);
  pixels[0] = 255;
  assert.equal(inkBounds(pixels,5,6),null);
  pixels[4*(2*5+1)+3] = 1;
  assert.deepEqual(inkBounds(pixels,5,6), {x:1,y:2,width:1,height:1});
  pixels[pixels.length-1] = 255;
  assert.deepEqual(inkBounds(pixels,5,6), {x:1,y:2,width:4,height:4});
  assert.deepEqual(drawingRect([inline]), {x:0,y:0,width:boardWidth,height:boardHeight});
  const q = specimens.find(s => s.question.kind === 'drawing')!.question;
  assert.equal(answerProblem(q,[inline,'1199,809,1,1']),'');
  for (const invalid of [[url], [inline,'1,-2,2,2'],[inline,'1,0,1200,810'],[inline,'2,2,0,1'],[inline,'1,0,1,1','1']]) {
    assert.ok(answerProblem(q,invalid));
  }
});

interface Options {
  info?: object;
  refused?: boolean;
  interrupted?: boolean;
  location?: string;
  sharedFolder?: boolean;
  disconnect?: boolean;
}

async function mockDrive(t: TestContext, opts: Options = {}) {
  const drive = new DriveSession();
  const permissions: object[] = [];
  const parts: string[] = [];
  const progress: number[] = [];
  let size = 0;
  const info = opts.info ?? {email, email_verified:true, hd:org};
  const json = (value: unknown) => Response.json(value);
  t.mock.method(globalThis, 'fetch', async (link: string, init: RequestInit) => {
    const url = new URL(link);
    assert.ok(['www.googleapis.com','openidconnect.googleapis.com'].includes(url.hostname));
    assert.equal(new Headers(init.headers).get('Authorization'),'Bearer test-token');
    if (url.pathname.endsWith('/about')) return json({user:{emailAddress:email}});
    if (url.pathname.endsWith('/userinfo')) return json(info);
    if (url.pathname.endsWith('/generateIds')) return json({ids:['file_123']});
    if (url.pathname.endsWith('/folder_123')) return json({
      id:'folder_123', ownedByMe:true, shared:!!opts.sharedFolder, mimeType:'application/vnd.google-apps.folder',
      appProperties:{oOoInterActProject:'demo',oOoInterActFolder:'images'}
    });
    if (url.pathname.startsWith('/upload/') && init.method === 'POST') {
      assert.equal(url.searchParams.get('ignoreDefaultVisibility'),'true');
      const body = JSON.parse(String(init.body));
      assert.equal(body.id,'file_123');
      assert.deepEqual(body.parents,['folder_123']);
      size = Number(new Headers(init.headers).get('X-Upload-Content-Length'));
      return new Response(null,{headers:{Location:opts.location ?? 'https://www.googleapis.com/upload/drive/v3/files?upload_id=session'}});
    }
    if (init.method === 'PUT') {
      const range = new Headers(init.headers).get('Content-Range')!;
      parts.push(range);
      if (opts.interrupted && parts.length === 1) return new Response(null,{status:503});
      if (range.includes('*')) return new Response(null,{status:308, headers:{Range:'bytes=0-262143'}});
      const [start,end] = range.slice(6).split('/')[0].split('-').map(Number);
      assert.equal((init.body as Blob).size,end-start+1);
      if (end !== size-1) return new Response(null,{status:308, headers:{Range:'bytes=0-'+end}});
      if (opts.disconnect) drive.clear();
      return json({id:'file_123',size:String(size),mimeType:'image/png'});
    }
    if (url.pathname.endsWith('/file_123/permissions')) {
      const permission = JSON.parse(String(init.body));
      permissions.push(permission);
      return opts.refused ? new Response(null,{status:403}) : json(permission);
    }
    if (url.pathname.endsWith('/file_123')) return json({id:'file_123',resourceKey:'s-key'});
    throw new Error('unexpected Google request ' + url.pathname);
  });
  await drive.connect('test-token',email);
  const account = await drive.imageAccount();
  const send = (sharing: string, file = image()) => drive.shareImage(file,'folder_123',email,sharing,
    n => progress.push(n),new AbortController().signal);
  return {drive,account,permissions,parts,progress,send};
}

test('verified hosted domain takes precedence over email suffix and upload resumes at confirmed byte', async t => {
  const m = await mockDrive(t,{interrupted:true});
  assert.equal(m.account.domain,org);
  await assert.rejects(m.send('alias.edu.tw'));
  const size = 5*1024*1024;
  assert.equal(await m.send(org,image(size)), imageLink('file_123','s-key'));
  assert.deepEqual(m.parts, ['bytes 0-4194303/5242880','bytes */5242880','bytes 262144-4456447/5242880','bytes 4456448-5242879/5242880']);
  assert.deepEqual(m.permissions,[{type:'domain',role:'reader',domain:org,allowFileDiscovery:false}]);
  assert.equal(m.progress.at(-1),100);
});

test('a refused domain permission never triggers a public permission', async t => {
  const m = await mockDrive(t,{refused:true});
  await assert.rejects(m.send(org),/分享範圍/);
  assert.deepEqual(m.permissions,[{type:'domain',domain:org,role:'reader',allowFileDiscovery:false}]);
});

test('non-Workspace accounts have no implicit sharing choice', async t => {
  const m = await mockDrive(t,{info:{email,email_verified:true}});
  assert.equal(m.account.domain,null);
  await assert.rejects(m.send(''));
  await assert.rejects(m.send('alias.edu.tw'));
  assert.equal(m.parts.length,0);
  await m.send('anyone');
  assert.deepEqual(m.permissions,[{type:'anyone',role:'reader',allowFileDiscovery:false}]);
});

test('userinfo for a different account is ignored and shared folders are refused', async t => {
  const m = await mockDrive(t,{info:{email:'other@campus.edu.tw',email_verified:true,hd:org},sharedFolder:true});
  assert.equal(m.account.domain,undefined);
  await assert.rejects(m.send(org));
  await assert.rejects(m.drive.ensureFolder('folder_123','Images','demo','images','app-folder'),/自己/);
});

test('only the app folder is created at the top level and private files always have a parent', async t => {
  const folders = new Map<string, {name: string; parents?: string[]}>();
  const backup = JSON.stringify({courses: {demo: {name: '課程'}}});
  let saved = false;
  t.mock.method(globalThis, 'fetch', async (link: string, init: RequestInit) => {
    const url = new URL(link);
    if (url.pathname.endsWith('/about')) return Response.json({user: {emailAddress: email}});
    if (init.method === 'POST') {
      assert.equal(url.searchParams.get('ignoreDefaultVisibility'), 'true');
      const metadata = JSON.parse(String(init.body));
      if (url.pathname.startsWith('/upload/')) {
        assert.deepEqual(metadata.parents, ['backup-folder']);
        assert.equal(metadata.mimeType, 'application/json');
        return new Response(null, {headers: {Location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=backup'}});
      }
      folders.set(metadata.id, metadata);
      return Response.json({...metadata, ownedByMe: true, shared: false});
    }
    if (init.method === 'PUT') {
      assert.equal(url.searchParams.get('upload_id'), 'backup');
      const body = init.body as Blob;
      assert.equal(await body.text(), backup);
      saved = true;
      return Response.json({id: 'file', size: String(body.size), parents: ['backup-folder']});
    }
    const folder = folders.get(url.pathname.split('/').at(-1)!);
    return folder ? Response.json({...folder, ownedByMe: true, shared: false}) : new Response(null, {status: 404});
  });
  const drive = new DriveSession();
  await drive.connect('test-token', email);
  await assert.rejects(drive.ensureFolder('bad', '題目圖片', 'demo', 'images'), /位置/);
  await drive.ensureFolder('app-folder', 'oOo InterAct', 'demo', 'home');
  for (const [key, id, name] of [['images', 'images-folder', '題目圖片'], ['backups', 'backup-folder', '教學資料備份'],
    ['archives', 'archives-folder', '活動互動紀錄']]) {
    await drive.ensureFolder(id, name, 'demo', key, 'app-folder');
    assert.deepEqual(folders.get(id)?.parents, ['app-folder']);
  }
  assert.deepEqual([...folders.values()].filter(f => !f.parents).map(f => f.name), ['oOo InterAct']);
  await drive.createTeachingBackup('backup-folder', 'demo', '備份.json', backup);
  assert.ok(saved);
  await assert.rejects(drive.ensureFolder('backup-folder', '教學資料備份', 'demo', 'backups', 'other-folder'), /原本的位置/);
});

test('upload session with unexpected origin is rejected before any bytes are sent', async t => {
  const m = await mockDrive(t,{location:'https://untrusted.invalid/upload/drive/v3/files?upload_id=secret'});
  await assert.rejects(m.send(org),/上傳位置/);
  assert.equal(m.parts.length,0);
  assert.equal(m.permissions.length,0);
});

test('leaving the teacher session prevents granting access after an upload', async t => {
  const m = await mockDrive(t,{disconnect:true});
  await assert.rejects(m.send(org),/授權已變更/);
  assert.equal(m.permissions.length,0);
});

test('the complete 50 MB upload takes 13 parts and grants one file permission at completion', async t => {
  const m = await mockDrive(t);
  await m.send(org,image(maxImageBytes));
  assert.equal(m.parts.length,13);
  assert.equal(m.parts.at(-1),'bytes 50331648-52428799/52428800');
  assert.equal(m.permissions.length,1);
  assert.equal(m.progress.at(-1),100);
});
