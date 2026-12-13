import {provideZonelessChangeDetection} from '@angular/core';
import {bootstrapApplication} from '@angular/platform-browser';
import {provideRouter, withHashLocation} from '@angular/router';
import {AppComponent} from './app/app';
import {HomeComponent} from './app/home';

void bootstrapApplication(AppComponent, {
  providers: [
    provideZonelessChangeDetection(),
    provideRouter([
      {path: '', component: HomeComponent},
      {path: 'teacher', loadComponent: () => import('./app/teacher').then(module => module.TeacherComponent)},
      {path: 'join', loadComponent: () => import('./app/student').then(module => module.StudentComponent)},
      {path: 'analytics/:id', loadComponent: () => import('./app/room-report-view').then(module => module.RoomReportComponent)},
      {path: 'present', loadComponent: () => import('./app/projection').then(module => module.ProjectionComponent)},
      {path: '**', redirectTo: ''}
    ], withHashLocation())
  ]
}).catch(console.error);
