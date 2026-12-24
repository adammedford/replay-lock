# Record requests as URL and method, and pass them by reference

A `Request` carries the session cookie, so a case file must never contain a whole one. A recorded `Request` argument is only its URL and method, and a `Request` passed on to a declared external call is recorded as an argument reference such as `$0.request`, never by value. Encoding the full request and relying on the privacy heuristics was rejected, because one unrecognized header would put a credential in the repository.

## Consequences

- Case files depend on this format, so widening it later means re-recording.
- Code that reads anything else from a `Request` is refused during analysis, or fails with a named error at replay. A missing header in a case is deliberate.
- Reading headers by literal name and reading bodies are deferred, not rejected: no reachable target needed them on 2026-12-24.
- A function that builds a `Request` and passes it to a declared call cannot be recorded, because no argument names it.
