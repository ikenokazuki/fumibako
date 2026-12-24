# ADR-0002: The server is compiled ahead of time

**Status:** accepted

**Decision.** The image contains one executable made with `bun build --compile --aot`, on a distroless base, without a shell, package manager, `node_modules` or JavaScript source.

**Why.** There is less in the image that an attacker could use, there is no code generation at run time, and memory use when idle is lower than with the interpreter.

**Consequences.** The option is experimental: the Bun version is pinned, the browser walkthrough runs against the compiled image on every change, and `COMPILE_FLAGS` switches back to bytecode. WebAssembly would be slow without a JIT, so the server uses none. Encryption happens in browsers, where this does not matter.
