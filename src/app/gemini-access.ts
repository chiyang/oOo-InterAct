import type {User} from 'firebase/auth';
import type {ProjectSession} from './firebase';
import {checkOwner} from './rooms';

export function teacherGeminiIdentity(session: ProjectSession, user: User, active: () => boolean) {
  const {auth, db} = session;
  const uid = user.uid;
  const projectId = auth.app.options.projectId ?? '';
  const googleId = user.providerData.find(item => item.providerId === 'google.com')?.uid ?? '';
  const current = () => active() && auth.app === db.app && auth.currentUser === user && user.uid === uid &&
    !user.isAnonymous && !!googleId && user.providerData.some(item => item.providerId === 'google.com' && item.uid === googleId);
  return {
    projectId, googleId, current,
    async verifyOwner() {
      if (!current()) return false;
      const identity = await user.getIdTokenResult(true);
      if (!current() || identity.signInProvider !== 'google.com' || identity.claims.aud !== projectId ||
          identity.claims.iss !== 'https://securetoken.google.com/' + projectId || identity.claims.sub !== uid) return false;
      return (await checkOwner(db, uid)) && current();
    }
  };
}
