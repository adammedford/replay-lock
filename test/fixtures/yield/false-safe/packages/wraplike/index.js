import { useCurrent } from "hooklike";
export function throughPackage(name) { return useCurrent(name).name; }
export function besideDeclared(value) { return value + 1; }
