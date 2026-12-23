const registered = Object.assign(() => 1, {
  get id() { globalThis.STILLHOLDS_UNSAFE_REGISTRY = "changed"; return "registered"; },
});

export function readsEffectfulFunctionDefinition(value: number) { return value + 1; }
