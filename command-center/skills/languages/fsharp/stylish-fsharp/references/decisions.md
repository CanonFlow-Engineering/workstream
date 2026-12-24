# F# decisions

## Constructors and complete alternatives

```fsharp
module OrderDomain

type Quantity = private Quantity of int
type QuantityError = NonPositive
let quantity n = if n > 0 then Ok (Quantity n) else Error NonPositive
let quantityValue (Quantity n) = n

type OrderState = Draft | Submitted of Quantity | Cancelled
let description = function
    | Draft -> "draft"
    | Submitted q -> sprintf "submitted:%d" (quantityValue q)
    | Cancelled -> "cancelled"
```

The constructor enforces positivity only through this API. Serialization, reflection, unchecked operations, and public DTO construction still need boundary review. Test zero, negative, and positive values; add transition tests for the business workflow rather than testing only the type's shape.

## Effects and resources

`use` inside a task scopes the resource until that task completes. Do not return a lazy sequence whose reader was disposed before enumeration. `IDisposable` and `IAsyncDisposable` are different contracts; choose the provider-supported form. Pass cancellation to each operation that accepts it.

## Review choices

Prefer `List` for small immutable sequences, arrays for bounded indexed computation, and streaming abstractions for large data. `Seq.map` is lazy, not automatically memory-safe, concurrent, or single-use. Measure allocation before replacing clear code with pooling/byrefs.

Keep an existing EF Core or other framework shell if it serves the task. Map its tracked/nullable entities to trusted domain values. Do not impose a dependency migration as a style correction.

Official reference: [F# language reference](https://learn.microsoft.com/dotnet/fsharp/language-reference/).
