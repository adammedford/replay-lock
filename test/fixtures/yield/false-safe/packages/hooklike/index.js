// A framework package whose reads depend on state outside the application.
const registered = globalThis.setTimeout(() => {}, 0);
clearTimeout(registered);
let reads = 0;
export function useCurrent(name) { reads++; return { name: name ?? "root", state: reads % 2 ? "busy" : "idle" }; }
export const client = { user: { find(query) { reads++; return Promise.resolve({ id: query.id, visits: reads }); } } };
export const limit = 3;
