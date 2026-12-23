import { useCurrent } from "hooklike";

// Importing this module at replay would call the stub.
const booted = useCurrent("boot");
export function besideBootCall(value: number) { return value + 1; }
