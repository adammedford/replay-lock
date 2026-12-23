import * as hooks from "hooklike";
import { client, limit, useCurrent } from "hooklike";
import { throughPackage } from "wraplike";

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
