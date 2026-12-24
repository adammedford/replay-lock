# ReplayLock

ReplayLock records what real application functions do during development and replays accepted recordings to detect changed behavior.

## Language

**Declared external call**:
A call the project has listed as reaching state outside its own code. Its result is an input to the case, its arguments are asserted, and replay never runs it.
_Avoid_: Mock, seam, stubbed call

**Argument reference**:
The record that a declared external call received a `Request` belonging to the callable's own arguments, naming its position instead of its contents.
_Avoid_: Opaque value, handle, placeholder

**Result reference**:
The record that a declared external call received the result of another declared call written directly as its argument, naming that call instead of the value.
_Avoid_: Opaque value, handle

**Pass-through case**:
A case whose completion equals one recorded declared result, so it protects the arguments of its calls and little else.
_Avoid_: Trivial case, echo case
