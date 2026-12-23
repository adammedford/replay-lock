import { shared } from "./external-barrel.ts";

export function rerouted(route: string) { return shared(route).name; }
