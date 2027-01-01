import { DurableObject } from 'cloudflare:workers';
import { Family, type FamilyStorage } from './family.ts';

/** The family's methods another part of the server may call. */
const METHODS = [
  'people', 'overview', 'join', 'sync', 'request', 'answer', 'invited', 'mayEmail', 'hasRoom', 'addChild', 'edit',
  'setCard', 'removeChild', 'removeAdult', 'removeComputer', 'askToOpen', 'checkOpening', 'opening',
] as const satisfies (keyof Family)[];
type Method = (typeof METHODS)[number];

/** A family, called from outside its Durable Object. */
export type RemoteFamily = {
  [M in Method]: (...args: Parameters<Family[M]>) => Promise<ReturnType<Family[M]>>;
};

/** One family's Durable Object, named by its number in Postgres. */
export class FamilyObject extends DurableObject {
  private readonly family: Family;
  constructor(ctx: { storage: FamilyStorage }, env: unknown) {
    super(ctx, env);
    this.family = new Family(ctx.storage);
  }
  call(method: Method, args: unknown[]): unknown {
    if (!METHODS.includes(method)) throw new Error('No such method');
    return (this.family[method] as (...args: unknown[]) => unknown).apply(this.family, args);
  }
}

export interface FamilyNamespace {
  getByName(name: string): { call(method: string, args: unknown[]): Promise<unknown> };
}

export function remoteFamily(families: FamilyNamespace, id: number): RemoteFamily {
  const object = families.getByName(String(id));
  return Object.fromEntries(METHODS.map((method) => [method, (...args: unknown[]) => object.call(method, args)])) as RemoteFamily;
}
