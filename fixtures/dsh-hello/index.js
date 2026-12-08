export const name = "dsh-hello";
export const inject = ["tools"];
export function apply(ctx) {
  ctx.logger.info("plugin loaded");
  ctx.on("onTick", () => ({ from: "dsh" }));
  return () => { globalThis.__dshCleaned = true; };
}
