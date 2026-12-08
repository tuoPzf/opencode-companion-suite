export const name = "dsh-throws";
export function apply(ctx) {
  ctx.effect(() => { globalThis.__effectAfterThrow = true; return () => { globalThis.__effectDisposed = true; }; });
  throw new Error("apply failed");
}
