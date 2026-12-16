import assert from 'node:assert/strict';
import {test} from 'node:test';
import '@angular/compiler';
import {
  createEnvironmentInjector, DOCUMENT, enableProdMode, provideZonelessChangeDetection, runInInjectionContext, signal
} from '@angular/core';
import {createApplication} from '@angular/platform-browser';
import {deleteApp, initializeApp} from 'firebase/app';
import {getDatabase, goOffline, ref, set} from 'firebase/database';
import {roomPath} from '../src/app/rooms';

test('opening a preview on the teacher’s cached room settles and follows question changes', async t => {
  // Run the real Angular effects without rendering templates or contacting a Firebase server.
  enableProdMode();
  const app = await createApplication({providers: [provideZonelessChangeDetection(), {provide: DOCUMENT, useValue: {}}]});
  const {AudienceActivityComponent} = await import('../src/app/audience-activity');
  const project = initializeApp({databaseURL: 'https://demo-projection.firebaseio.com'}, 'preview-test');
  const db = getDatabase(project);
  goOffline(db);
  t.after(async () => { app.destroy(); await deleteApp(project); });

  const room = 'a'.repeat(32);
  const current = ref(db, roomPath(room) + '/currentActivityId');
  for (const initial of [null, 'q1']) {
    // Offline writes update the local cache immediately. Server acknowledgement never arrives.
    void set(current, initial);
    const injector = createEnvironmentInjector([], app.injector);
    try {
      const preview = runInInjectionContext(injector, () => new AudienceActivityComponent());
      Object.assign(preview, {
        roomId: signal(room), database: signal(db), projection: signal(true), active: signal(!!initial)
      });
      // Stop a regression inside the synchronous loop, before it can starve the test runner.
      const write = preview.id.set;
      let resets = 0;
      preview.id.set = id => {
        if (id === undefined && ++resets > 1) assert.fail('Preview repeatedly subscribed to the same room');
        write(id);
      };
      app.tick();
      assert.equal(preview.id(), initial);
      void set(current, 'q2');
      app.tick();
      assert.equal(preview.id(), 'q2');
    } finally {
      injector.destroy();
    }
  }
});
