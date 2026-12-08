export const name = "dsh-async";
export async function apply(ctx) {
  ctx.effect(() => { globalThis.__effectRan = true; });
  return async () => { globalThis.__asyncCleaned = true; };
}
