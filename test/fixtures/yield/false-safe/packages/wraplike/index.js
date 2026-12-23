import { useCurrent } from "hooklike";
export function throughPackage(name) { return useCurrent(name).name; }
