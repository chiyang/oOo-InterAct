import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import type {User} from 'firebase/auth';
import {studentGoogleProvider, teacherGoogleProvider, type ProjectSession} from '../src/app/firebase';
import {teacherGeminiIdentity} from '../src/app/gemini-access';
import {GeminiFeedback, personalInput} from '../src/app/ai-feedback';
import {GeminiScorer, scoreInput, InvalidScore} from '../src/app/ai-score';
import {GeminiRateLimited, GeminiUnavailable, geminiModels, type GeminiAccess} from '../src/app/gemini-connection';

const model = 'models/gemini-3.5-flash-lite';
const scoreSample = scoreInput({
  kind: 'qa', prompt: '問題', seconds: 0, manualPoints: 5, ai: {scoring: true, directScore: true}
}, {value: '模擬答案', receivedAt: 1234})!;
const generated = {
  candidates: [{finishReason: 'STOP', content: {parts: [
    {text: 'internal', thought: true}, {text: JSON.stringify({score: 4, basis: '符合要求', needsReview: false})}
  ]}}]
};
const headers = (init?: RequestInit) => new Headers(init?.headers);

function mockScorer(t: TestContext, project = 'demo-one') {
  const access: GeminiAccess = {
    projectId: project, googleId: 'google-' + project,
    current: () => true, verifyOwner: async () => true, authorize: async () => 'test-only-' + project
  };
  const state = {
    subject: access.googleId, permissions: ['serviceusage.services.use'],
    reply: async () => Response.json(generated), calls: [] as URL[], generations: 0
  };
  const client = new GeminiScorer(access);
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    state.calls.push(url);
    assert.equal(url.protocol, 'https:');
    assert(!url.searchParams.has('key'));
    assert(!url.href.includes('test-only-'));
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.equal(headers(init).get('Authorization'), 'Bearer test-only-' + project);
    if (url.hostname === 'openidconnect.googleapis.com') return Response.json({sub: state.subject});
    if (url.hostname === 'cloudresourcemanager.googleapis.com') {
      assert.equal(url.pathname, '/v1/projects/' + project + ':testIamPermissions');
      assert.deepEqual(JSON.parse(String(init.body)), {permissions: ['serviceusage.services.use']});
      return Response.json({permissions: state.permissions});
    }
    assert.equal(url.hostname, 'generativelanguage.googleapis.com');
    assert.equal(headers(init).get('x-goog-user-project'), project);
    assert.equal(init.method, 'POST');
    const selected = geminiModels.find(item => url.pathname === '/v1beta/' + item.name + ':generateContent');
    assert(selected);
    const config = JSON.parse(String(init.body)).generationConfig;
    assert.equal(config.responseMimeType, 'application/json');
    assert.equal(config.thinkingConfig.thinkingLevel, selected.thinkingLevel);
    state.generations++;
    return state.reply();
  });
  return {access, state, client};
}

test('project verification never contacts Gemini and only the three fixed models can be sent', async t => {
  assert.deepEqual(geminiModels.map(item => [item.name, item.label]), [
    ['models/gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
    ['models/gemini-3.8-flash', 'Gemini 3.8 Flash'],
    ['models/gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite']
  ]);
  for (const {name} of geminiModels) {
    const {client, state} = mockScorer(t);
    await assert.rejects(client.score(name, scoreSample, []));
    await client.connect();
    for (const invalid of ['', 'models/invented', name + '-preview', 'models/../other']) {
      await assert.rejects(client.score(invalid, scoreSample, []), /模型選擇/);
    }
    assert.deepEqual(state.calls.map(url => url.hostname), [
      'openidconnect.googleapis.com', 'cloudresourcemanager.googleapis.com'
    ]);
    await client.score(name, scoreSample, []);
    assert.deepEqual(state.calls.slice(2).map(url => url.href), [
      'https://generativelanguage.googleapis.com/v1beta/' + name + ':generateContent'
    ]);
    t.mock.restoreAll();
  }
});

for (const project of ['demo-wang', 'demo-li']) {
  test('only explicit scoring uses the selected quota project ' + project, async t => {
    const {client, state} = mockScorer(t, project);
    await client.connect();
    assert.equal(state.generations, 0);
    const result = await client.score(model, scoreSample, []);
    assert.equal(result.score, 4);
    assert.equal(result.basis, '符合要求');
    client.close();
    await assert.rejects(client.score(model, scoreSample, []));
    assert.equal(state.generations, 1);
  });
}

test('invalid session, provider or project cannot use the teacher grant', async () => {
  for (const access of [{current: () => false}, {googleId: ''}, {projectId: 'wrong/path'}]) {
    let requested = false;
    const check = new GeminiScorer({
      projectId: 'demo-one', googleId: '123', authorize: async () => { requested = true; return 'unused'; },
      verifyOwner: async () => true, current: () => true, ...access
    });
    await assert.rejects(check.connect());
    assert.equal(requested, false);
  }
});

test('Firebase session rejects anonymous, mismatched project, UID and provider before database use', async () => {
  const app = {options: {projectId: 'demo-one'}};
  const valid = {aud: 'demo-one', sub: 'teacher', iss: 'https://securetoken.google.com/demo-one'};
  for (const claims of [{...valid, aud: 'demo-two'}, {...valid, iss: 'other'}, {...valid, sub: 'someone-else'}, valid]) {
    const user = {
      uid: 'teacher', providerData: [{providerId: 'google.com', uid: 'different-google-id'}],
      getIdTokenResult: async () => ({claims, signInProvider: claims === valid ? 'anonymous' : 'google.com'})
    } as unknown as User;
    const session = {auth: {app, currentUser: user}, db: {app}} as unknown as ProjectSession;
    const access = teacherGeminiIdentity(session, user, () => true);
    assert.equal(access.googleId, 'different-google-id');
    assert.equal(await access.verifyOwner(), false);
    assert.equal(teacherGeminiIdentity(session, user, () => false).current(), false);
    Object.assign(user, {isAnonymous: true});
    assert.equal(access.current(), false);
  }
});

test('teacher login and renewal request Drive and Gemini together, student login has no teacher scopes', () => {
  const scopes = [
    'profile', 'openid', 'email', 'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/cloud-platform.read-only',
    'https://www.googleapis.com/auth/generative-language.retriever'
  ];
  assert.deepEqual(teacherGoogleProvider().getScopes(), scopes);
  assert.deepEqual(teacherGoogleProvider('teacher@example.com').getScopes(), scopes);
  assert.deepEqual(studentGoogleProvider().getScopes(), ['profile']);
});

test('non-owner Firebase UID cannot read account information or reach any Google REST method', async t => {
  const {client, access, state} = mockScorer(t);
  access.verifyOwner = async () => false;
  await assert.rejects(client.connect(), /房主/);
  assert.equal(state.calls.length, 0);
});

test('a different Google subject cannot use the owner session', async t => {
  const {client, state} = mockScorer(t);
  state.subject = 'another-user';
  await assert.rejects(client.connect(), /帳號與房主不符/);
  assert.equal(state.calls.length, 1);
});

test('project usage permission is required even for a Firebase owner', async t => {
  const {client, state} = mockScorer(t);
  state.permissions = [];
  await assert.rejects(client.connect(), /無權/);
  assert.equal(state.calls.length, 2);
});

test('a new task rechecks the owner and project even after a successful login', async t => {
  for (const change of ['owner', 'usage', 'account']) {
    const {client, state, access} = mockScorer(t);
    await client.connect();
    client.close();
    if (change === 'owner') access.verifyOwner = async () => false;
    if (change === 'usage') state.permissions = [];
    if (change === 'account') access.current = () => false;
    const task = new GeminiScorer(access);
    await assert.rejects(task.connect());
    await assert.rejects(task.score(model, scoreSample, []));
    assert.equal(state.generations, 0);
    t.mock.restoreAll();
  }
});

test('late OAuth and generated content are discarded after closing the session', async t => {
  const {client, state} = mockScorer(t);
  await client.connect();
  state.reply = async () => { client.close(); return Response.json(generated); };
  await assert.rejects(client.score(model, scoreSample, []), /已變更/);
  assert.equal(state.generations, 1);
  const next = mockScorer(t);
  next.access.authorize = async () => { next.client.close(); return 'late'; };
  await assert.rejects(next.client.connect());
  assert.equal(next.state.calls.length, 0);
});

test('denial, expired authorization, unavailable model, quota, network and empty results are never retried or echoed', async t => {
  for (const failure of [401, 403, 404, 429, 503, 0, 200]) {
    const {client, state} = mockScorer(t);
    await client.connect();
    state.reply = async () => {
      if (!failure) throw Error('test-only-sensitive-value');
      return Response.json({error: {message: 'test-only-sensitive-value'}}, {status: failure});
    };
    await assert.rejects(client.score(model, scoreSample, []), (error: Error) => {
      assert(!error.message.includes('test-only-sensitive-value'));
      if (failure === 404) assert.match(error.message, /找不到所選模型/);
      assert.equal(error instanceof GeminiRateLimited, failure === 429);
      if (failure === 429) assert.match(error.message, /HTTP 429/);
      assert.equal(error instanceof GeminiUnavailable, failure === 503);
      if (failure === 503) assert.match(error.message, /Gemini 暫時無法回應/);
      return true;
    });
    assert.equal(state.generations, 1);
    client.close();
    t.mock.restoreAll();
  }
});

test('direct scoring isolates each answer, accepts only finished structured results and discards the grant', async t => {
  const access: GeminiAccess = {
    projectId:'demo-one', googleId:'teacher-google-id', current:()=>true,
    authorize:async()=>'test-grant',verifyOwner:async()=>true
  };
  const scorer = new GeminiScorer(access);
  const payloads: string[] = [];
  let finishReason = 'STOP';
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    if (url.startsWith('https://openidconnect.googleapis.com/')) return Response.json({sub:access.googleId});
    if (url.startsWith('https://cloudresourcemanager.googleapis.com/')) return Response.json({permissions:['serviceusage.services.use']});
    assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/'+model+':generateContent');
    assert.equal(headers(init).get('x-goog-user-project'),access.projectId);
    const body = String(init.body);
    const request = JSON.parse(body);
    payloads.push(body);
    assert.equal(request.contents.length,1);
    assert.equal(request.generationConfig.responseMimeType,'application/json');
    assert.match(request.systemInstruction.parts[0].text,/教師規準/);
    assert.doesNotMatch(body,/teacher-google-id|test-grant|receivedAt|confidence/);
    const text = JSON.stringify({score:3,basis:'部分正確',needsReview:false});
    return Response.json({candidates:[{finishReason,content:{parts:[{thought:true,text:'hidden'}, {text}]}}]});
  });
  const input = (answer:string) => scoreInput({
    kind:'qa', prompt:'問題', seconds:0, manualPoints:5, ai:{scoring:true,directScore:true}, notes:{instructions:'教師規準'}
  },{value:answer,receivedAt:1234,confidence:70})!;
  await scorer.connect();
  assert.equal((await scorer.score(model,input('第一份'),[])).score,3);
  assert.equal((await scorer.score(model,input('第二份'),[])).score,3);
  assert.doesNotMatch(payloads[0],/第二份/);
  assert.doesNotMatch(payloads[1],/第一份/);
  finishReason = 'MAX_TOKENS';
  await assert.rejects(scorer.score(model,input('中斷'),[]),InvalidScore);
  await assert.rejects(scorer.score('other',input('錯誤模型'),[]));
  scorer.close();
  await assert.rejects(scorer.score(model,input('不可送出'),[]));
  assert.equal(payloads.length,3);
});

test('AI answers use only one selected question and public context, rejecting malformed responses',async t=>{
  const access:GeminiAccess={projectId:'demo-answer',googleId:'private-google-id',current:()=>true,
    authorize:async()=>'private-oauth-test',verifyOwner:async()=>true};
  const client=new GeminiFeedback(access);
  const source={kind:'qa' as const,prompt:'請提問',seconds:0,material:'太陽系',notes:{instructions:'老師的指示'},
    correct:'未公布的答案',uid:'private-uid',name:'學生名字',replies:['其他人的提問']};
  const bodies:string[]=[];
  let reply:unknown={answer:' 約 365 天。 '};
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    if (url.startsWith('https://openidconnect.googleapis.com/')) return Response.json({sub:access.googleId});
    if (url.startsWith('https://cloudresourcemanager.googleapis.com/')) return Response.json({permissions:['serviceusage.services.use']});
    assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/'+model+':generateContent');
    const raw=String(init.body);
    bodies.push(raw);
    const body=JSON.parse(raw);
    assert.equal(body.contents.length,1);
    assert.deepEqual(body.generationConfig.responseJsonSchema.required,['answer']);
    assert.doesNotMatch(raw,/private-|老師的指示|未公布的答案|其他人的提問|學生名字/);
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(reply)}]}}]});
  });
  await client.connect();
  assert.equal(await client.answer(model,'公轉需要幾天？',source),'約 365 天。');
  assert.match(bodies[0],/公轉需要幾天/);
  assert.match(bodies[0],/太陽系/);
  for (reply of [{answer:' '},{answer:'過'.repeat(2001)},{answer:'不應顯示',score:4},{}]) {
    await assert.rejects(client.answer(model,'另一個問題',source),/未公布答案/);
  }
  assert.equal(bodies.length,5);
  assert.doesNotMatch(bodies[1],/公轉需要幾天/);
  client.close();
});

test('feedback sends one structured, history-free request per student and never retries incomplete content', async t => {
  const access:GeminiAccess={projectId:'demo-feedback',googleId:'private-google-id',current:()=>true,
    authorize:async()=>'private-oauth-test',verifyOwner:async()=>true};
  const client=new GeminiFeedback(access);
  const bodies:string[]=[];
  let finishReason='STOP';
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    if (url.startsWith('https://openidconnect.googleapis.com/')) return Response.json({sub:access.googleId});
    if (url.startsWith('https://cloudresourcemanager.googleapis.com/')) return Response.json({permissions:['serviceusage.services.use']});
    assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/'+model+':generateContent');
    assert.equal(headers(init).get('x-goog-user-project'),access.projectId);
    const raw=String(init.body);
    bodies.push(raw);
    assert.doesNotMatch(raw,/private-google-id|private-oauth-test|receivedAt|confidence/);
    const body=JSON.parse(raw);
    assert.equal(body.contents.length,1);
    assert.equal(body.contents[0].role,'user');
    assert.match(body.systemInstruction.parts[0].text,/本次提醒/);
    assert.deepEqual(body.generationConfig.responseJsonSchema.required.sort(),['evaluation','nextStep','observation']);
    const text=JSON.stringify({observation:'本次觀察',nextStep:'下一步',evaluation:{score:null,needsReview:true,basis:'尚無足夠證據'}});
    return Response.json({candidates:[{finishReason,content:{parts:[{thought:true,text:'hidden'},{text}]}}]});
  });
  const send=(value:string)=>client.feedback(model,personalInput({
    kind:'qa',prompt:'說明',seconds:0,manualPoints:5,ai:{individualFeedback:true,scoring:true}
  },{value,receivedAt:444,confidence:5},false,true),[],'本次提醒');
  await client.connect();
  const result=await Promise.all([send('個別甲'),send('個別乙')]);
  assert.equal(result[0].evaluation?.score,null);
  assert.equal(result[1].text,'本次觀察\n\n下一步');
  assert.match(bodies[0],/個別甲/);
  assert.doesNotMatch(bodies[0],/個別乙/);
  assert.match(bodies[1],/個別乙/);
  assert.doesNotMatch(bodies[1],/個別甲/);
  finishReason='MAX_TOKENS';
  await assert.rejects(send('不完整'),/未完整/);
  client.close();
  await assert.rejects(send('已關閉'));
  assert.equal(bodies.length,3);
});
