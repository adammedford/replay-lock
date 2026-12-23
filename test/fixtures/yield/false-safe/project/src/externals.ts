import * as hooks from "hooklike";
import { client, limit, useCurrent } from "hooklike";
import { besideDeclared, throughPackage } from "wraplike";
import * as barrel from "./external-barrel.ts";
import { all } from "./external-barrel.ts";

export function withCallback(name: string) { return useCurrent(name, () => name); }
export function nestedCallback(id: string) { return client.user.find({ id, select: (user) => user.id }); }
export function bindingAsValue(names: string[]) { return names.map(useCurrent); }
export function bindingAlias(name: string) { const read = useCurrent; return read(name); }
export function bindingReturned() { return client; }
export function memberRead() { return client.user; }
export function scalarBinding(count: number) { return count > limit; }
export function namespaceValue(name: string) { return [hooks.useCurrent, name]; }
export function computedMember(kind: string) { return client[kind].find({ id: "a" }); }
export function optionalCall(name: string) { return useCurrent?.(name); }
export function spreadArguments(names: string[]) { return useCurrent(...names); }
export function insidePackage(name: string) { return throughPackage(name); }
// Replay does not rewrite packages, so this one still loads hooklike.
export function besidePackageCall(value: number) { return besideDeclared(value); }
export function destructuredNamespace(count: number) { const { limit: most } = hooks; return most ? count : 0; }
export function computedNamespace(name: string) { return hooks[name] ? 1 : 0; }
export function namespaceAlias(name: string) { const every = hooks; return every.useCurrent(name); }
export function barrelNamespace(count: number) { const { ceiling } = barrel; return ceiling ? count : 0; }
export function nestedNamespace(count: number) { return all.limit ? count : 0; }
