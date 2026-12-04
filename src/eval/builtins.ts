import { registerBuiltins } from "./providers";
import { list as listEvalProviders } from "./registry";

let builtinsRegistered = false;

export function ensureEvalBuiltins(): void {
  if (builtinsRegistered) return;
  registerBuiltins();
  builtinsRegistered = true;
}

export function getEvalProviders() {
  ensureEvalBuiltins();
  return listEvalProviders();
}
