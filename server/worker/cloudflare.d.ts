/** The part of the Workers runtime the family's object uses. */
declare module 'cloudflare:workers' {
  export abstract class DurableObject<Env = unknown> {
    protected ctx: { storage: import('./family.ts').FamilyStorage & import('./family-object.ts').Alarms };
    protected env: Env;
    constructor(ctx: { storage: import('./family.ts').FamilyStorage & import('./family-object.ts').Alarms }, env: Env);
    alarm?(): Promise<void>;
  }
}
