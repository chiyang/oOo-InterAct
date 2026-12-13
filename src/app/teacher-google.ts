import {signal} from '@angular/core';
import type {User} from 'firebase/auth';
import {DriveError, type DriveSession} from './drive';
import {errorText, signInTeacherGoogle, type ProjectSession} from './firebase';
import {teacherGeminiIdentity} from './gemini-access';
import {GeminiFeedback} from './ai-feedback';
import {GoogleAccountMismatch, GoogleGrantExpired, GoogleScopeMissing, GeminiError, type GeminiAccess} from './gemini-connection';

interface TeacherGrant {
  session: ProjectSession;
  user: User;
  uid: string;
  subject: string;
  project: string;
  token: string;
}

// One page, one signed-in teacher, one combined grant. No browser storage or cross-tab token transfer.
export class TeacherGoogle {
  readonly checking = signal(false);
  readonly ready = signal(false);
  readonly issue = signal('');
  readonly driveIssue = signal('');
  readonly authorizing = signal(false);
  private readonly granted = signal(false);
  private grant?: TeacherGrant;
  private probe?: GeminiFeedback;
  private verification?: Promise<void>;
  private generation = 0;

  constructor(private readonly context:()=>ProjectSession|undefined, private readonly drive:DriveSession,
    private readonly driveChanged:(account?:string)=>void) {}

  clear() {
    this.generation++;
    this.probe?.close();
    this.probe = undefined;
    this.verification = undefined;
    this.grant = undefined;
    this.granted.set(false);
    this.ready.set(false);
    this.checking.set(false);
    this.issue.set('');
    this.driveIssue.set('');
    this.drive.clear();
    this.driveChanged();
  }

  async login(session: ProjectSession) {
    const existing = session.auth.currentUser;
    if (!existing || this.context()!==session) throw new GeminiError('請先以房主帳號登入。');
    const version = this.generation;
    const {user,accessToken} = await signInTeacherGoogle(session.auth);
    if (version!==this.generation || session.auth.currentUser!==existing || this.context()!==session) return;
    return this.accept(session,user,accessToken);
  }

  canReuse(): boolean {
    const grant=this.grant;
    return this.granted() && !!grant && this.context()===grant.session &&
      grant.session.auth.currentUser===grant.user && grant.user.uid===grant.uid &&
      grant.session.auth.app.options.projectId===grant.project &&
      grant.user.providerData.some(p=>p.providerId==='google.com' && p.uid===grant.subject);
  }

  // Call synchronously from the authorization button, before fetching the queue.
  // Firebase may restore a signed-in teacher without a Google API access token.
  async authorizeForAssessment() {
    if (this.canReuse()) return;
    const session=this.context();
    if (!session?.auth.currentUser) throw new GeminiError('請先以房主帳號登入。');
    if (this.authorizing()) throw new GeminiError('正在等待 Google 授權。');
    this.authorizing.set(true);
    try {
      await this.login(session);
      if (!this.canReuse() || !this.ready()) throw new GeminiError(this.issue() || '未取得 Gemini 授權，請再試一次。');
    } finally {
      this.authorizing.set(false);
    }
  }

  async accept(session:ProjectSession, user:User, token:string|undefined) {
    if (session.auth.currentUser!==user || session.auth.app!==session.db.app || user.isAnonymous) return;
    const subject = user.providerData.find(item=>item.providerId==='google.com')?.uid;
    const project = session.auth.app.options.projectId;
    this.clear();
    if (!token || !subject || !project) {
      this.issue.set('尚未取得 Google 授權，請重新授權。');
      return;
    }
    const grant = this.grant = {session,user,uid:user.uid,subject,project,token};
    this.granted.set(true);
    // A partial grant must not disable the other service.
    const connectDrive = async () => {
      try {
        if (!user.email) throw new Error('請確認 Drive 帳號的電子郵件。');
        const account = await this.drive.connect(token,user.email);
        if (this.grant===grant) this.driveChanged(account);
      } catch (e) {
        if (this.grant!==grant) return;
        if (e instanceof DriveError && e.status===401) this.expired();
        else this.driveIssue.set(errorText(e));
      }
    };
    await Promise.all([connectDrive(),this.prepare()]);
  }

  // Newly signed-in teachers may still be setting up ownerUid. Run the check once ownership is known.
  prepare(): Promise<void> | undefined {
    const grant = this.grant;
    if (!grant || this.context()!==grant.session || this.ready()) return;
    if (this.verification) return this.verification;
    const probe:GeminiFeedback = this.probe = new GeminiFeedback(this.access(()=>this.probe===probe));
    this.checking.set(true);
    this.issue.set('');
    this.verification = probe.connect().then(()=>{
      if (this.probe===probe) this.ready.set(true);
    }).catch(e=>{
      if (this.probe===probe) this.failed(e,true);
    }).finally(()=>{
      probe.close();
      if (this.probe!==probe) return;
      this.probe = undefined;
      this.verification = undefined;
      this.checking.set(false);
    });
    return this.verification;
  }

  // Verification and background work never open a popup.
  async ensure(needsDrive:boolean) {
    const grant=this.grant;
    if (!grant || !this.canReuse()) {
      throw new GeminiError('Google 授權已失效，請在原題重新授權。');
    }
    if (!this.ready()) await this.prepare();
    if (grant!==this.grant || !this.ready()) throw new GeminiError(this.issue() || '請檢查 Google 授權。');
    if (needsDrive && !this.drive.account && grant.user.email) {
      try {
        const account=await this.drive.connect(grant.token,grant.user.email);
        if (this.grant===grant) {
          this.driveChanged(account);
          this.driveIssue.set('');
        }
      } catch (e) {
        if (this.grant===grant && e instanceof DriveError && e.status===401) this.expired();
        throw e;
      }
    }
    if (needsDrive && (!grant.user.email || grant.user.email!==this.drive.account)) {
      throw new GeminiError('需要讀取題目圖片，請先在工作台確認 Drive 授權。');
    }
  }

  access(active:()=>boolean):GeminiAccess {
    const grant = this.grant;
    if (!grant) throw new GeminiError('請先授權 Drive 與 Gemini。');
    const {session,user,uid,project,subject}=grant;
    const access=teacherGeminiIdentity(session,user,()=>this.grant===grant && this.context()===session && active() &&
      user.uid===uid && session.auth.app.options.projectId===project &&
      user.providerData.some(item=>item.providerId==='google.com' && item.uid===subject));
    // The classroom flow never opens a second OAuth popup. A new connection still validates
    // the owner, the actual Google subject and project usage permission before dispatch.
    return {...access,authorize:async()=>{
      if (!access.current()) throw new GeminiError('帳號或專案已變更，請重新登入。');
      return grant.token;
    }};
  }

  expired() {
    this.clear();
    this.issue.set('Google 授權已失效，請重新授權 Drive 與 Gemini。');
  }

  failed(e:unknown,checking=false) {
    if (e instanceof GoogleGrantExpired) this.expired();
    else if (e instanceof GoogleAccountMismatch) {
      this.clear();
      this.issue.set(e.message);
    } else if (checking || e instanceof GoogleScopeMissing) {
      if (e instanceof GoogleScopeMissing) this.granted.set(false);
      this.ready.set(false);
      this.issue.set(errorText(e));
    }
  }
}
