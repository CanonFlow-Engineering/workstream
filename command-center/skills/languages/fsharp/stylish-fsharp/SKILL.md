---
name: stylish-fsharp
description: "Write or review F# domain and application code using discriminated unions, explicit outcomes, and clear effect boundaries."
---

# Idiomatic F#

Model alternatives with discriminated unions and products with records. Give constrained values a private representation and a constructor returning `Result`; a type alias is not validation. Keep external DTOs separate when their nullability or serialization shape cannot express domain invariants.

Write transformations as functions and expressions. Use exhaustive matches for a closed domain; reserve wildcard cases for intentionally open input and explain that choice. Prefer a small named function to a pipeline whose intermediate meaning is unclear.

Represent ordinary rejection with a domain error DU. `Option` means absence, not a lost diagnostic. At an I/O boundary map known failures precisely, preserve unexpected failures for diagnosis, and propagate cancellation. Do not catch every exception and return a misleading domain rejection.

Keep clocks, files, database sessions, logging, and HTTP in adapters. Local mutation, loops, framework classes, and interop attributes can be appropriate in those adapters or a measured hot path; they do not justify mutable shared domain state.

Choose `task` for Task-based .NET integration and `async` where its composition and cancellation model fit the existing application. Scope disposal across awaited work. A lazy `seq` can repeat effects or outlive its connection; materialize deliberately or expose a resource-owned stream.

Use FsAssay only with its actual supported configuration and rule catalogue. Zero admitted blocking rules is not a purity certificate. Compilation and executed application tests remain separate evidence.

Read [the worked decisions](references/decisions.md) when implementing or reviewing these boundaries. Start with the project's pinned compiler/runtime, dependencies, tests, and framework conventions. Preserve the user's language and product choices. Upgrade a toolchain or add a library only when the task needs it.

Validate changed behavior with the project's formatter, compiler/type checker, and relevant tests. State what ran and what remains unobserved. Static style checks do not prove domain correctness or replace security/runtime testing.
