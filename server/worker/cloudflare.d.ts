/** The part of the Workers runtime the family's object uses. */
declare module 'cloudflare:workers' {
  export abstract class DurableObject<Env = unknown> {
    protected ctx: { storage: import('./family.ts').FamilyStorage };
    protected env: Env;
    constructor(ctx: { storage: import('./family.ts').FamilyStorage }, env: Env);
  }
}
