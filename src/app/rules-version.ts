import {get, ref, type Database} from 'firebase/database';
import databaseRules from '../../database.rules.json';
import {databaseRoot} from './config';
import {isPermissionDenied} from './firebase';
import {checkOwner} from './rooms';

const version = Object.keys(databaseRules.rules.oOoInterAct.rulesVersions).sort().at(-1)!;
export const versionPath = databaseRoot + '/rulesVersions/' + version;
export type RulesStatus = 'current' | 'outdated' | 'unavailable' | 'notOwner';

// Markers are empty. A successful read, even of null, means the rule is deployed.
async function supports(db: Database, path: string): Promise<boolean> {
  try {
    await get(ref(db, path));
    return true;
  } catch (reason) {
    if (!isPermissionDenied(reason)) throw reason;
    return false;
  }
}

export async function checkWorkspaceRules(db: Database, uid: string): Promise<{status: RulesStatus; assessment: boolean}> {
  try {
    const [current, assessment] = await Promise.all([
      supports(db, versionPath), supports(db, databaseRoot + '/capabilities/assessment')
    ]);
    if (current && assessment) return {status: 'current', assessment};
    if (!await checkOwner(db, uid)) return {status: 'notOwner', assessment: false};
    return {status: 'outdated', assessment};
  } catch {
    return {status: 'unavailable', assessment: false};
  }
}
