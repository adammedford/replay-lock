// Reads of a request that a case does not record.
interface Loader { request: Request }
export function cookieRead({ request }: Loader) { return request.headers.get("cookie"); }
export function headerRead(args: Loader) { return args.request.headers.get("x-forwarded-host"); }
export function annotatedMember(incoming: Request) { return incoming.signal.aborted; }
export function annotatedPattern({ headers }: Request) { return headers ? 1 : 0; }
export async function bodyRead({ request }: Loader) { return (await request.formData()).get("name"); }
export function headerThroughHelper(args: Loader) { return headerRead(args); }
