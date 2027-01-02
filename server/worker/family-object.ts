import { DurableObject } from 'cloudflare:workers';
import { Family, type FamilyStorage } from './family.ts';

/** The family's methods another part of the server may call. */
const METHODS = [
  'people', 'overview', 'join', 'sync', 'request', 'answer', 'invited', 'mayEmail', 'hasRoom', 'addChild', 'edit',
  'setCard', 'removeChild', 'removeAdult', 'removeComputer', 'askToOpen', 'checkOpening', 'opening', 'takeVisits', 'takeBlocked', 'askForPage', 'star', 'readVisits', 'readBlocked',
  'childSites', 'childHours', 'childVisits', 'childBlocked', 'childFavorites', 'answerAsk', 'startPlayroom', 'setTimeZone',
  'rules', 'saveActivity', 'removeActivity', 'saveBlock', 'removeBlock',
  'limits', 'saveLimit', 'saveBedtime', 'setWeekend', 'giveTime', 'askForTime', 'answerTimeAsk',
] as const satisfies (keyof Family)[];
const DAY = 24 * 60 * 60_000;

type Method = (typeof METHODS)[number];

/** A Durable Object's one timer, which wakes it. */
export interface Alarms {
  getAlarm(): Promise<number | null>;
  setAlarm(ms: number): Promise<void>;
}

/** A family, called from outside its Durable Object. */
export type RemoteFamily = {
  [M in Method]: (...args: Parameters<Family[M]>) => Promise<ReturnType<Family[M]>>;
};

/** One family's Durable Object, named by its number in Postgres. */
export class FamilyObject extends DurableObject<{ HISTORY_SECRET?: string }> {
  private readonly family: Family;
  constructor(ctx: { storage: FamilyStorage & Alarms }, env: { HISTORY_SECRET?: string }) {
    super(ctx, env);
    this.family = new Family(ctx.storage, Date.now, env.HISTORY_SECRET);
  }
  async call(method: Method, args: unknown[]): Promise<unknown> {
    if (!METHODS.includes(method)) throw new Error('No such method');
    const answer = (this.family[method] as (...args: unknown[]) => unknown).apply(this.family, args);
    if (method === 'takeVisits' || method === 'takeBlocked' || method === 'askForPage' || method === 'askForTime') await this.planForgetting();
    return answer;
  }
  /** Deletes what is old though no computer of the family syncs any more. */
  override async alarm(): Promise<void> {
    this.family.forget();
    await this.planForgetting();
  }
  private async planForgetting() {
    const due = this.family.forgetAt();
    if (due === null) return;
    // At most daily: one after another grows old.
    const at = Math.max(due, Date.now() + DAY);
    const planned = await this.ctx.storage.getAlarm();
    if (planned === null || at < planned) await this.ctx.storage.setAlarm(at);
  }
}

export interface FamilyNamespace {
  getByName(name: string): { call(method: string, args: unknown[]): Promise<unknown> };
}

export function remoteFamily(families: FamilyNamespace, id: number): RemoteFamily {
  const object = families.getByName(String(id));
  return Object.fromEntries(METHODS.map((method) => [method, (...args: unknown[]) => object.call(method, args)])) as RemoteFamily;
}
